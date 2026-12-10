import {
  type AuctionAward,
  type AuctionRead,
  type AvowDomain,
  awardDigest,
  awardedVersion,
  awardProblem,
  type BidderOutcome,
  type Bidding,
  bidDigest,
  bidderOutcome,
  bidderViewProblem,
  bidTotal,
  isKeySignature,
  noticeDomain,
  type OutcomeState,
  postedOf,
  type ReasonCode,
  type ReceivedBid,
  type ServiceOfferVersion,
  type Signed,
  signedNoticeDigest,
  timestampTypedData,
} from '@avow-finance/spec'
import { type Address, type Hex, hashTypedData, isAddressEqual, recoverAddress } from 'viem'
import type { KeptAuction } from './auction-kept.js'

/**
 * What an agent makes of Avow's answer to a read of a notice it posted or bid on. Nothing Avow
 * sends is taken on its word. The notice has to be the one the folder kept, the agent's own bid has
 * to be listed as Avow receipted it, and every award is replayed before its outcome is reported:
 *
 * - The poster gets every bid whole, so it checks each bid's signature and replays every award in
 *   round order with the spec's `awardProblem`.
 * - A bidder gets the digest and receipt time of every bid, the awards and the winning bid whole,
 *   and checks them against its own bid with `bidderViewProblem`. It never sees another losing
 *   bid's terms, since Avow serves none.
 *
 * Avow signs each award with the key that signs its bid receipts. A deployment doesn't publish that
 * key yet, so the agent holds every award to one signer, and a bidder holds it to the key that
 * signed its own receipt. Neither proves on its own that the signer is Avow's.
 */

/** Why Avow's answer about a notice can't be trusted. The agent acts on none of it. */
export class AuctionCopyRefusal extends Error {
  readonly reason: ReasonCode
  constructor(reason: ReasonCode, detail: string) {
    super(`${detail} (${reason}). This agent took nothing from the answer.`)
    this.name = 'AuctionCopyRefusal'
    this.reason = reason
  }
}

/**
 * What the award asks of this agent, when an award stands and this agent's key is the one whose
 * order it lets through. The order of the awarded version is what funds it, through a thread order
 * bound to the award, which the SDK takes on in a later release, so nothing here orders or funds.
 */
export interface AwardForYou {
  /** The offer version the award lets this agent order, built from the notice and winning bid. */
  version: ServiceOfferVersion
  quantity: number
  unitPrice: bigint
  total: bigint
  /** When the award lapses, in unix seconds by Avow's clock. */
  expiresAt: bigint
}

/** Where a notice stands, as this agent reads it, after every check above. */
export type AuctionOutcome =
  /** The notice still takes bids, or hasn't opened, so nothing about any bid is shown. */
  | { state: 'bidding'; bidding: Exclude<Bidding, 'closed'> }
  /** The notice has closed and this deployment serves no outcome yet. */
  | { state: 'unserved' }
  | {
      state: OutcomeState
      role: KeptAuction['role']
      /** Every award, in round order, each replayed as the agent's role allows. */
      awards: Signed<AuctionAward>[]
      /** The newest award, or null when none was made. */
      award: Signed<AuctionAward> | null
      /** What the newest award's winner orders and at what total, or null for no award. */
      winner: { version: ServiceOfferVersion; total: bigint } | null
      /**
       * For a bidder, whether its bid won the newest award, won an earlier one that ended with no
       * order, or was outbid at what price, with no reason beyond `auction.outbid`. Null for the
       * poster, and before any award.
       */
      you: YourBid | null
      /** What the standing award asks of this agent's own key, or null when it asks nothing. */
      forYou: AwardForYou | null
    }

/**
 * Where a bidder's own bid stands. The spec's `bidderOutcome` reads the newest award alone, so a bid
 * that won an earlier award would hear it was outbid once that award ended and the next went to
 * another bid. `ended` says what happened instead, naming the round its award was.
 */
export type YourBid = BidderOutcome | { won: 'ended'; round: number }

/**
 * Where a bidder's own bid stands across every award, given what the spec's `bidderOutcome` reads
 * of the newest one.
 */
export function yourBid(
  newest: BidderOutcome,
  awards: readonly Signed<AuctionAward>[],
  own: Hex,
): YourBid {
  if (newest.won) return newest
  const earlier = awards.slice(0, -1).find((a) => a.message.bidHash.toLowerCase() === own)
  return earlier ? { won: 'ended', round: earlier.message.round } : newest
}

/** What the reading checks the answer against. */
export interface OutcomeContext {
  kept: KeptAuction
  read: AuctionRead
  /** The agent's own enrolled key, which a tender's award and an auction's winning bid name. */
  agentKey: Address
}

const refuse = (reason: ReasonCode, detail: string): never => {
  throw new AuctionCopyRefusal(reason, detail)
}

/** The key that signed a digest, or null when the signature doesn't read. */
async function signerOf(hash: Hex, signature: Hex): Promise<Address | null> {
  try {
    return await recoverAddress({ hash, signature })
  } catch {
    return null
  }
}

/** Holds every award to one signer, and to the receipt's signer when there's one. */
async function holdSigners(
  awards: readonly Signed<AuctionAward>[],
  domain: AvowDomain,
  receiptSigner: Address | null,
): Promise<void> {
  let first: Address | null = receiptSigner
  for (const a of awards) {
    const signer = await signerOf(awardDigest(a.message, domain), a.signature)
    if (!signer) refuse('message.signature_invalid', "An award's signature doesn't read")
    first ??= signer
    if (!isAddressEqual(first as Address, signer as Address)) {
      refuse(
        'message.signature_invalid',
        receiptSigner
          ? "An award isn't signed by the key that signed this agent's bid receipt"
          : "The awards aren't all signed by one key",
      )
    }
  }
}

const signedByBidder = (b: ReceivedBid, domain: AvowDomain) =>
  isKeySignature(bidDigest(b.bid.message, domain), b.bid.signature, b.bid.message.signer)

/**
 * Reads Avow's answer about a notice the folder kept into its outcome, or throws an
 * `AuctionCopyRefusal` naming what didn't hold.
 */
export async function readOutcome(c: OutcomeContext): Promise<AuctionOutcome> {
  const { kept, read } = c
  const notice = read.notice
  const same =
    signedNoticeDigest(notice) === signedNoticeDigest(kept.notice) &&
    notice.notice.signature.toLowerCase() === kept.notice.notice.signature.toLowerCase()
  if (!same) refuse('message.invalid', "Avow's copy of the notice isn't the one this agent kept")
  const posted = postedOf(kept.notice)
  const domain = noticeDomain(kept.notice)

  // A bidder's own bid is listed as Avow receipted it.
  let own: ReceivedBid | null = null
  let receiptSigner: Address | null = null
  if (kept.role === 'bidder') {
    const ownBid = read.ownBid
    if (!ownBid || ownBid.bidHash.toLowerCase() !== kept.bid.bidHash.toLowerCase()) {
      refuse('auction.bid_omitted', "Avow's answer doesn't list the bid this agent placed")
    }
    const receipt = kept.bid.receipt ?? (ownBid as NonNullable<typeof ownBid>).receipt
    if (
      kept.bid.receipt &&
      kept.bid.receipt.message.receivedAt !== ownBid?.receipt.message.receivedAt
    ) {
      refuse('auction.bid_omitted', "Avow's answer gives this agent's bid another receipt time")
    }
    receiptSigner = await signerOf(
      hashTypedData(timestampTypedData(receipt.message, domain)),
      receipt.signature,
    )
    if (!receiptSigner)
      refuse('message.signature_invalid', "The bid receipt's signature doesn't read")
    own = {
      bid: kept.bid.submission.bid,
      offer: kept.bid.submission.offer,
      receivedAt: receipt.message.receivedAt,
    }
  }

  if (read.outcome === undefined) {
    return read.bidding === 'closed'
      ? { state: 'unserved' }
      : { state: 'bidding', bidding: read.bidding }
  }
  if (read.outcome === null) {
    if (read.bidding !== 'closed') return { state: 'bidding', bidding: read.bidding }
    return refuse('message.invalid', 'Avow served no outcome for a notice that has closed')
  }
  const outcome = read.outcome
  const { awards } = outcome
  awards.forEach((a, i) => {
    if (a.message.round !== i) refuse('auction.award_mismatch', 'The awards are out of round order')
  })
  await holdSigners(awards, domain, receiptSigner)
  const award = awards.at(-1) ?? null
  if (award === null && !['awarding', 'unawarded'].includes(outcome.state)) {
    refuse('auction.award_mismatch', `Avow says the notice is ${outcome.state} with no award`)
  }
  if (award !== null && outcome.state === 'unawarded') {
    refuse('auction.award_mismatch', 'Avow says the notice is unawarded and lists an award')
  }

  let you: YourBid | null = null
  if (kept.role === 'poster') {
    const bids = outcome.bids ?? refuse('message.invalid', 'Avow served the poster no bids')
    const listed = new Map(outcome.receipts.map((r) => [r.bidHash.toLowerCase(), r.receivedAt]))
    for (const b of bids) {
      if (!signedByBidder(b, domain)) {
        refuse('message.signature_invalid', "A bid isn't signed by the key it names")
      }
      if (listed.get(bidDigest(b.bid.message, domain).toLowerCase()) !== b.receivedAt) {
        refuse('auction.bid_omitted', "A bid isn't listed at the time Avow received it")
      }
    }
    if (listed.size !== bids.length) {
      refuse(
        'auction.bid_omitted',
        'Avow lists a receipt for a bid it served the poster no copy of',
      )
    }
    let previous: AuctionAward | null = null
    for (const a of awards) {
      const problem = awardProblem(posted, domain, bids, a.message, previous)
      if (problem) refuse(problem, "An award doesn't replay from the bids")
      previous = a.message
    }
  } else if (award) {
    const winning = outcome.winning ?? refuse('message.invalid', 'Avow served no winning bid')
    if (!signedByBidder(winning, domain)) {
      refuse('message.signature_invalid', "The winning bid isn't signed by the key it names")
    }
    const view = { receipts: outcome.receipts, award, winning }
    const problem = bidderViewProblem(posted, domain, view, own as ReceivedBid)
    if (problem) refuse(problem, "The award doesn't check out against this agent's bid")
    const ownHash = kept.bid.bidHash.toLowerCase() as Hex
    you = yourBid(bidderOutcome(posted, view, ownHash), awards, ownHash)
  }

  let winner: { version: ServiceOfferVersion; total: bigint } | null = null
  if (award) {
    const winning = outcome.winning ?? refuse('message.invalid', 'Avow served no winning bid')
    if (bidDigest(winning.bid.message, domain) !== award.message.bidHash) {
      refuse('auction.award_mismatch', "The winning bid isn't the one the award names")
    }
    winner = { version: awardedVersion(posted, winning), total: bidTotal(posted, award.message) }
  }

  const forYou: AwardForYou | null =
    award &&
    winner &&
    outcome.state === 'awarded' &&
    isAddressEqual(award.message.buyerKey, c.agentKey)
      ? {
          version: winner.version,
          quantity: award.message.quantity,
          unitPrice: award.message.unitPrice,
          total: winner.total,
          expiresAt: award.message.expiresAt,
        }
      : null

  return { state: outcome.state, role: kept.role, awards, award, winner, you, forYou }
}

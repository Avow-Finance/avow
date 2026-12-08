import { type Address, type Hex, hashTypedData } from 'viem'
import { z } from 'zod'
import {
  AUCTION_FALLBACKS_MAX,
  biddingProblem,
  clearingVersion,
  noticeDigest,
  type PostedNotice,
} from './auction-notice.js'
import { type AvowDomain, domain, type Signed } from './eip712.js'
import {
  BUSINESS_ID,
  holdsOnly,
  isCount,
  isObject,
  isUint,
  LOWER_ADDRESS,
  LOWER_BYTES32,
} from './fields.js'
import { address, bytes32, u64, u256 } from './json-fields.js'
import type { ReasonCode } from './reasons.js'
import { bidDigest, bidProblem, type SealedBid } from './sealed-bid.js'
import { offerVersionId, SERVICE_QUANTITY_MAX, type ServiceOfferVersion } from './service.js'
import { MESSAGE_VERSIONS } from './version.js'
import { type Parsed, parseSigned } from './wire.js'

/**
 * The award ends an auction's bidding with one winner. Avow opens the sealed bids at the notice's
 * close, ranks them first-price, passes over any that fail a mandate as it stands then, and signs
 * an `AuctionAward` under the notice's domain. No agent or person picks the winner, and the award
 * approves nothing. The winner's order still goes through the thread order path, and its reserve
 * still needs Avow's approval, the lock and the keychain.
 *
 * Ranking is first-price. A tender takes the lowest total and an auction the highest. Ties go to
 * the bid received first, then to the lower bid digest, so every reader ranks the same bids one way.
 *
 * When the winner doesn't go ahead within its award window, or its reserve is refused, the auction
 * passes to the next-best bid, up to `AUCTION_FALLBACKS_MAX` times, each award with a window of its
 * own and none past the notice's horizon. Each award lists, in rank order, every bid ranked above
 * its winner, so a later award passes over the earlier winners and whatever an earlier award passed
 * over.
 *
 * This module holds the award, the ranking, `awardProblem`, which replays an award from the bids,
 * and the check of an order made under an award. `auction-outcome.ts` holds what each bidder sees.
 */

/** The most bids one notice takes. */
export const AUCTION_BIDS_MAX = 100

/** Avow's award of an auction to one bid, signed by Avow under the notice's domain. */
export interface AuctionAward {
  /** The digest of the notice awarded. */
  noticeHash: Hex
  /** Which award this is: 0 for the first, then one more for each fallback. */
  round: number
  /** The digest of the winning bid. */
  bidHash: Hex
  /** The buyer's business: the tender's poster, or the auction's winning bidder. */
  buyer: string
  /** The buyer's agent key, the one key whose thread order the award lets through. */
  buyerKey: Address
  /** The supplier's business: the tender's winning bidder, or the auction's poster. */
  supplier: string
  /** The id of the offer version the buyer orders, as `awardedVersion` builds it. */
  clearingOffer: Hex
  /** The units ordered: the tender's quantity, or every unit of the auction. */
  quantity: number
  /** The winning unit price, in micros. */
  unitPrice: bigint
  /** The digest of every bid ranked above the winner, in rank order. */
  passedOver: readonly Hex[]
  /** When Avow made the award, in unix seconds, at or after the notice's close. */
  awardedAt: bigint
  /** When the award lapses: one award window after `awardedAt`, and never past the horizon. */
  expiresAt: bigint
}

export const AUCTION_AWARD_TYPES = {
  AuctionAward: [
    { name: 'noticeHash', type: 'bytes32' },
    { name: 'round', type: 'uint8' },
    { name: 'bidHash', type: 'bytes32' },
    { name: 'buyer', type: 'string' },
    { name: 'buyerKey', type: 'address' },
    { name: 'supplier', type: 'string' },
    { name: 'clearingOffer', type: 'bytes32' },
    { name: 'quantity', type: 'uint32' },
    { name: 'unitPrice', type: 'uint256' },
    { name: 'passedOver', type: 'bytes32[]' },
    { name: 'awardedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
} as const

/** An award's EIP-712 typed data, under the notice's domain. */
export function auctionAwardTypedData(a: AuctionAward, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.AuctionAward),
    types: AUCTION_AWARD_TYPES,
    primaryType: 'AuctionAward' as const,
    message: { ...a, passedOver: [...a.passedOver] },
  }
}

/** An award's digest, which names it wherever it's used, and which it may be used under once. */
export function awardDigest(a: AuctionAward, d: AvowDomain): Hex {
  return hashTypedData(auctionAwardTypedData(a, d))
}

/** A bid as Avow received it: signed, with the offer beside it and Avow's time of receipt. */
export interface ReceivedBid {
  bid: Signed<SealedBid>
  /** The offer version a tender's bid names, whole, or null on an auction. */
  offer: ServiceOfferVersion | null
  /** When Avow received the bid, by its own clock, as its receipt states. */
  receivedAt: bigint
}

/** The units a notice sells in its one order. */
const unitsOf = (posted: PostedNotice): number =>
  posted.kind === 'tender' ? posted.notice.quantity : posted.notice.units

/** A bid's whole price: its unit price times the notice's units. */
export const bidTotal = (posted: PostedNotice, bid: Pick<SealedBid, 'unitPrice'>): bigint =>
  bid.unitPrice * BigInt(unitsOf(posted))

/**
 * Whether bid `a` ranks above bid `b` on a notice: the lower total on a tender and the higher on an
 * auction, then the one received first, then the lower digest.
 */
export function ranksAbove(
  posted: PostedNotice,
  domain: AvowDomain,
  a: ReceivedBid,
  b: ReceivedBid,
): boolean {
  const ta = bidTotal(posted, a.bid.message)
  const tb = bidTotal(posted, b.bid.message)
  if (ta !== tb) return posted.kind === 'tender' ? ta < tb : ta > tb
  if (a.receivedAt !== b.receivedAt) return a.receivedAt < b.receivedAt
  return BigInt(bidDigest(a.bid.message, domain)) < BigInt(bidDigest(b.bid.message, domain))
}

/** Bids in rank order, best first, each with its digest. */
export type RankedBids = readonly (ReceivedBid & { digest: Hex })[]

/**
 * A notice's bids in rank order, or why they aren't bids it could have taken. Every bid fits the
 * notice by `bidProblem` and was received while it took bids by `biddingProblem`, no business bid
 * twice, and there are at most `AUCTION_BIDS_MAX`. A list that holds two bids from one business, or
 * one bid twice, is `auction.bid_duplicate`, and one with too many is `auction.full`. It checks no
 * signature. It never throws.
 */
export function rankBids(
  posted: PostedNotice,
  domain: AvowDomain,
  bids: readonly ReceivedBid[],
): Parsed<RankedBids> {
  try {
    if (bids.length > AUCTION_BIDS_MAX) return { ok: false, reason: 'auction.full' }
    const bidders = new Set<string>()
    const digests = new Set<string>()
    const ranked: (ReceivedBid & { digest: Hex })[] = []
    for (const received of bids) {
      const { message } = received.bid
      const unfit =
        bidProblem(posted, domain, message, received.offer) ??
        biddingProblem(posted.notice, received.receivedAt)
      if (unfit) return { ok: false, reason: unfit }
      const digest = bidDigest(message, domain)
      if (bidders.has(message.bidder) || digests.has(digest)) {
        return { ok: false, reason: 'auction.bid_duplicate' }
      }
      bidders.add(message.bidder)
      digests.add(digest)
      ranked.push({ ...received, digest })
    }
    ranked.sort((a, b) => (ranksAbove(posted, domain, a, b) ? -1 : 1))
    return { ok: true, value: ranked }
  } catch {
    return { ok: false, reason: 'message.invalid' }
  }
}

/**
 * The offer version a bid's winner orders: the bid's own on a tender, and the base at the bid's
 * unit price on an auction, as `clearingVersion` builds it. Throws for a bid `bidProblem` refuses.
 */
export function awardedVersion(posted: PostedNotice, won: ReceivedBid): ServiceOfferVersion {
  if (posted.kind === 'auction') return clearingVersion(posted.base, won.bid.message.unitPrice)
  if (!won.offer) throw new RangeError("A tender's bid names an offer version")
  return won.offer
}

/** What an award says of its winner, all of it read from the notice and the winning bid. */
export type AwardedBid = Pick<
  AuctionAward,
  'bidHash' | 'buyer' | 'buyerKey' | 'supplier' | 'clearingOffer' | 'quantity' | 'unitPrice'
>

/**
 * What an award to this bid says of it: who buys with which key, who supplies, the version ordered,
 * the units and the price. Throws for a bid `bidProblem` refuses.
 */
export function awardedBid(posted: PostedNotice, domain: AvowDomain, won: ReceivedBid): AwardedBid {
  const { message } = won.bid
  const parties =
    posted.kind === 'tender'
      ? { buyer: posted.notice.buyer, buyerKey: posted.notice.agentKey, supplier: message.bidder }
      : { buyer: message.bidder, buyerKey: message.signer, supplier: posted.notice.seller }
  return {
    bidHash: bidDigest(message, domain),
    ...parties,
    clearingOffer: offerVersionId(awardedVersion(posted, won)),
    quantity: unitsOf(posted),
    unitPrice: message.unitPrice,
  }
}

/**
 * The award Avow makes at `awardedAt` in round `round`: to the best-ranked bid not in `passOver`,
 * listing every bid ranked above it. `passOver` holds the bids that failed a mandate check at the
 * award and, in a fallback, the earlier awards' winners and what they passed over. Refuses with
 * `auction.no_valid_bids` when every bid is passed over, as `rankBids` refuses the bids, and with
 * `message.invalid` for a round past the last fallback or a time outside the award's span from the
 * notice's close to its horizon. It never throws.
 */
export function makeAward(
  posted: PostedNotice,
  domain: AvowDomain,
  bids: readonly ReceivedBid[],
  passOver: ReadonlySet<Hex>,
  round: number,
  awardedAt: bigint,
): Parsed<AuctionAward> {
  try {
    const { closesAt, horizon, awardWindowSeconds } = posted.notice
    if (!isRound(round) || awardedAt < closesAt || awardedAt >= horizon) {
      return { ok: false, reason: 'message.invalid' }
    }
    const ranked = rankBids(posted, domain, bids)
    if (!ranked.ok) return ranked
    const at = ranked.value.findIndex((b) => !passOver.has(b.digest))
    const won = ranked.value[at]
    if (!won) return { ok: false, reason: 'auction.no_valid_bids' }
    const end = awardedAt + awardWindowSeconds
    return {
      ok: true,
      value: {
        noticeHash: noticeDigest(posted, domain),
        round,
        ...awardedBid(posted, domain, won),
        passedOver: ranked.value.slice(0, at).map((b) => b.digest),
        awardedAt,
        expiresAt: end < horizon ? end : horizon,
      },
    }
  } catch {
    return { ok: false, reason: 'message.invalid' }
  }
}

const isRound = (n: unknown): n is number =>
  Number.isSafeInteger(n) &&
  (n as number) >= 0 &&
  (n as number) <= AUCTION_FALLBACKS_MAX &&
  !Object.is(n, -0)

const AWARD_KEYS = AUCTION_AWARD_TYPES.AuctionAward.map((f) => f.name)
const isHash = (v: unknown) => typeof v === 'string' && LOWER_BYTES32.test(v)

/**
 * Checks an award on its own, and gives `message.invalid` for one that isn't well formed. It never
 * throws, and an award that passes hashes in one way only. It holds exactly the fields its signed
 * form names, with hashes and the key in lower case, a round up to the last fallback, a count and a
 * price an order takes, at most `AUCTION_BIDS_MAX` bids passed over with none twice, and an expiry
 * after the award.
 */
export function auctionAwardProblem(a: AuctionAward): ReasonCode | null {
  try {
    const v: unknown = a
    if (!isObject(v) || !holdsOnly(v, AWARD_KEYS)) return 'message.invalid'
    if (!isHash(v.noticeHash) || !isHash(v.bidHash) || !isHash(v.clearingOffer)) {
      return 'message.invalid'
    }
    if (typeof v.buyerKey !== 'string' || !LOWER_ADDRESS.test(v.buyerKey)) return 'message.invalid'
    const ids = [v.buyer, v.supplier]
    if (!ids.every((id) => typeof id === 'string' && BUSINESS_ID.test(id))) return 'message.invalid'
    if (!isRound(v.round) || !isCount(v.quantity, SERVICE_QUANTITY_MAX)) return 'message.invalid'
    if (!isUint(v.unitPrice, 256, 1n)) return 'message.invalid'
    const { passedOver, awardedAt, expiresAt } = v
    if (!Array.isArray(passedOver) || passedOver.length > AUCTION_BIDS_MAX) return 'message.invalid'
    const listed = Array.from(passedOver)
    if (!listed.every(isHash) || new Set(listed).size !== listed.length) return 'message.invalid'
    if (!isUint(awardedAt, 64, 1n) || !isUint(expiresAt, 64)) return 'message.invalid'
    return expiresAt > awardedAt ? null : 'message.invalid'
  } catch {
    return 'message.invalid'
  }
}

/**
 * Why an award isn't the one its notice and bids make, or null when it is. The poster replays an
 * award with this from every bid, and anyone holding the bids can too.
 *
 * The award is well formed and names the notice. `makeAward` run on the same bids, round and time,
 * passing over exactly the bids the award lists, makes this award field for field, so its winner is
 * the best-ranked bid not listed, it lists only bids ranked above that winner, and every term it
 * states comes from the notice and the winning bid. The first award follows none. A fallback
 * follows `previous`, the award before it, by one round, at or after it, and passes over that
 * award's winner and everything it passed over. A list that fails `rankBids` gives that reason, and
 * an award that doesn't match gives `auction.award_mismatch`. It checks no signature, and it can't
 * say why a bid was passed over, since the mandates it failed are its bidder's and its poster's.
 * It never throws.
 */
export function awardProblem(
  posted: PostedNotice,
  domain: AvowDomain,
  bids: readonly ReceivedBid[],
  award: AuctionAward,
  previous: AuctionAward | null,
): ReasonCode | null {
  try {
    const malformed = auctionAwardProblem(award)
    if (malformed) return malformed
    if (award.noticeHash !== noticeDigest(posted, domain)) return 'auction.award_mismatch'
    const ranked = rankBids(posted, domain, bids)
    if (!ranked.ok) return ranked.reason
    if (previous === null) {
      if (award.round !== 0) return 'auction.award_mismatch'
    } else {
      if (auctionAwardProblem(previous) || previous.noticeHash !== award.noticeHash) {
        return 'auction.award_mismatch'
      }
      if (award.round !== previous.round + 1 || award.awardedAt < previous.awardedAt) {
        return 'auction.award_mismatch'
      }
      const passed = new Set(award.passedOver)
      if (![previous.bidHash, ...previous.passedOver].every((d) => passed.has(d))) {
        return 'auction.award_mismatch'
      }
    }
    const made = makeAward(
      posted,
      domain,
      bids,
      new Set(award.passedOver),
      award.round,
      award.awardedAt,
    )
    if (!made.ok) return made.reason === 'message.invalid' ? 'auction.award_mismatch' : made.reason
    return awardDigest(made.value, domain) === awardDigest(award, domain)
      ? null
      : 'auction.award_mismatch'
  } catch {
    return 'auction.award_mismatch'
  }
}

/** An award as JSON, and nothing else in it. `auctionAwardProblem` holds its rules. */
export const auctionAwardJson = z.strictObject({
  noticeHash: bytes32,
  round: z.number(),
  bidHash: bytes32,
  buyer: z.string(),
  buyerKey: address,
  supplier: z.string(),
  clearingOffer: bytes32,
  quantity: z.number(),
  unitPrice: u256,
  passedOver: z.array(bytes32).max(AUCTION_BIDS_MAX).readonly(),
  awardedAt: u64,
  expiresAt: u64,
})

/**
 * Reads a signed award from JSON, checking its envelope against the chain and, when given, the
 * notice's lock, and the award against `auctionAwardProblem`. The signature is the caller's to
 * check, against Avow's award key.
 */
export function parseAuctionAward(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<Signed<AuctionAward>> {
  const signed = parseSigned(json, 'AuctionAward', auctionAwardJson, expected)
  if (!signed.ok) return signed
  const problem = auctionAwardProblem(signed.value.message)
  return problem ? { ok: false, reason: problem } : signed
}

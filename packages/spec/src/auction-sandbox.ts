import type { Address, Hex } from 'viem'
import { z } from 'zod'
import {
  AUCTION_BIDS_MAX,
  type AuctionAward,
  parseAuctionAward,
  type ReceivedBid,
} from './auction-award.js'
import {
  type AuctionNotice,
  noticeDigest,
  type PostedNotice,
  parseAuctionNotice,
  parseTenderNotice,
  postedNoticeProblem,
  type TenderNotice,
} from './auction-notice.js'
import { type BidReceiptLine, bidReceiptLineJson } from './auction-outcome.js'
import type { AvowDomain, Signed, Timestamp } from './eip712.js'
import { isCount } from './fields.js'
import { bytes32, objectJson, u64 } from './json-fields.js'
import { isKeySignature } from './keychain.js'
import { type OfferSpec, offerSpecJson } from './offer-spec.js'
import { parseSealedBid } from './sealed-bid.js'
import {
  SERVICE_NAME_MAX,
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  serviceOfferVersionJson,
  soundOfferVersion,
} from './service.js'
import { isPlainText } from './text.js'
import { type Parsed, parseSigned, timestampJson } from './wire.js'

/**
 * Notices, bids and outcomes as Avow's sandbox carries them. `auction-notice.ts`,
 * `sealed-bid.ts`, `auction-award.ts` and `auction-outcome.ts` hold the messages and the rules,
 * and this module holds the shapes they travel in between an agent and Avow: a notice signed with
 * what travels beside it, Avow's receipt for a bid, and Avow's answer to a read of a notice, with
 * the outcome once it has closed. Each answer is read here into typed values, and the caller still
 * checks every signature and replays every award before it trusts one.
 */

/**
 * A notice as it's posted and kept: signed by its poster under the poster's lock, with a tender's
 * spec, or null for one that asks for none, and an auction's base offer version whole beside it.
 * The spec's `PostedNotice` is the same without the signature, and `postedOf` gives it.
 */
export type SignedNotice =
  | { kind: 'tender'; notice: Signed<TenderNotice>; spec: OfferSpec | null }
  | { kind: 'auction'; notice: Signed<AuctionNotice>; base: ServiceOfferVersion }

/** The notice the spec's checks read, without the poster's signature. */
export const postedOf = (s: SignedNotice): PostedNotice =>
  s.kind === 'tender'
    ? { kind: 'tender', notice: s.notice.message, spec: s.spec }
    : { kind: 'auction', notice: s.notice.message, base: s.base }

/** The domain a notice signs under, which every bid on it and its award sign under too. */
export const noticeDomain = (s: SignedNotice): AvowDomain => ({
  chainId: s.notice.chainId,
  verifyingContract: s.notice.lock,
})

/** The key that signed a notice: a tender's buyer's agent key, or an auction's signing key. */
export const posterKey = (s: SignedNotice): Address =>
  s.kind === 'tender' ? s.notice.message.agentKey : s.notice.message.signingKey

/** The digest a notice is signed over, which names it in Avow's records and in every bid. */
export const signedNoticeDigest = (s: SignedNotice): Hex =>
  noticeDigest(postedOf(s), noticeDomain(s))

/** Whether the key the notice names signed it, under its own domain. */
export const signedByPoster = (s: SignedNotice): boolean =>
  isKeySignature(signedNoticeDigest(s), s.notice.signature, posterKey(s))

const signedNoticeJson = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tender'), notice: objectJson, spec: offerSpecJson.nullable() }),
  z.strictObject({ kind: z.literal('auction'), notice: objectJson, base: serviceOfferVersionJson }),
])

/**
 * Reads a posted notice from JSON, checking its envelope against the chain and, when given, the
 * poster's lock, and the notice with what travels beside it by `postedNoticeProblem`. The
 * signature is the caller's to check, with `signedByPoster`.
 */
export function parseSignedNotice(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<SignedNotice> {
  const read = signedNoticeJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  let signed: SignedNotice
  if (read.data.kind === 'tender') {
    const notice = parseTenderNotice(read.data.notice, expected)
    if (!notice.ok) return notice
    signed = { kind: 'tender', notice: notice.value, spec: read.data.spec }
  } else {
    const notice = parseAuctionNotice(read.data.notice, expected)
    if (!notice.ok) return notice
    const base = soundOfferVersion(read.data.base)
    if (!base) return { ok: false, reason: 'message.invalid' }
    signed = { kind: 'auction', notice: notice.value, base }
  }
  const problem = postedNoticeProblem(postedOf(signed))
  return problem ? { ok: false, reason: problem } : { ok: true, value: signed }
}

/** Avow's answer to a posted notice: the notice it holds, under its digest. */
export interface PostedNoticeAnswer {
  noticeHash: Hex
  notice: SignedNotice
}

/**
 * Reads Avow's answer to a posted notice, which has to hold exactly the notice the poster sent,
 * under the digest it signed.
 */
export function parsePostedNoticeAnswer(
  json: unknown,
  sent: SignedNotice,
): Parsed<PostedNoticeAnswer> {
  const read = z.strictObject({ noticeHash: bytes32, notice: z.unknown() }).safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const notice = parseSignedNotice(read.data.notice, {
    chainId: sent.notice.chainId,
    lock: sent.notice.lock,
  })
  if (!notice.ok) return notice
  const digest = signedNoticeDigest(sent)
  const same =
    read.data.noticeHash === digest.toLowerCase() &&
    signedNoticeDigest(notice.value) === digest &&
    notice.value.notice.signature.toLowerCase() === sent.notice.signature.toLowerCase()
  return same
    ? { ok: true, value: { noticeHash: read.data.noticeHash, notice: notice.value } }
    : { ok: false, reason: 'message.invalid' }
}

/** A bid as Avow shows it to its bidder: its digest and Avow's receipt, never another's terms. */
export interface BidReceipt {
  bidHash: Hex
  /** Avow's `Timestamp` over the bid's digest, at the time Avow received it, under the notice's domain. */
  receipt: Signed<Timestamp>
}

const bidReceiptJson = z.strictObject({ bidHash: bytes32, receipt: objectJson })

/**
 * Reads Avow's receipt for a bid, which has to name the bid's digest under the notice's domain.
 * Avow's signature on it is the caller's to check.
 */
export function parseBidReceipt(
  json: unknown,
  expected: { domain: AvowDomain; bidHash: Hex },
): Parsed<BidReceipt> {
  const read = bidReceiptJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const { domain } = expected
  const receipt = parseSigned(read.data.receipt, 'Timestamp', timestampJson, {
    chainId: domain.chainId,
    lock: domain.verifyingContract,
  })
  if (!receipt.ok) return receipt
  const hash = expected.bidHash.toLowerCase()
  if (read.data.bidHash !== hash || receipt.value.message.requestHash !== hash) {
    return { ok: false, reason: 'message.invalid' }
  }
  return { ok: true, value: { bidHash: read.data.bidHash, receipt: receipt.value } }
}

/** Where bidding on a notice stands at Avow's clock: not yet taking bids, taking them, or closed. */
export const BIDDING_STATES = ['not_open', 'open', 'closed'] as const
export type Bidding = (typeof BIDDING_STATES)[number]

/**
 * Where a closed notice stands, as its poster and its bidders read it.
 *
 * - `awarding`: an award is due, and the next read makes it.
 * - `awarded`: the newest award stands, inside its window.
 * - `went_ahead`: the newest award's reserve went ahead, which ends the auction.
 * - `unawarded`: no award was made, since no bid could be awarded or the horizon came first.
 * - `lapsed`: the newest award ended or its window passed, and no fallback can follow it.
 */
export const OUTCOME_STATES = ['awarding', 'awarded', 'went_ahead', 'unawarded', 'lapsed'] as const
export type OutcomeState = (typeof OUTCOME_STATES)[number]

/** What the poster and each bidder read of a closed notice. */
export interface AuctionOutcomeRead {
  state: OutcomeState
  /** Every award made on the notice, in round order. The newest is the one that stands, if any. */
  awards: Signed<AuctionAward>[]
  /** Every bid Avow receipted on the notice, in the order it received them. */
  receipts: BidReceiptLine[]
  /** The newest award's winning bid whole, or null before any award. */
  winning: ReceivedBid | null
  /**
   * Every bid whole, for the poster alone, to replay each award with `awardProblem`. A bidder gets
   * null, since no bidder sees another bid's terms beyond the winning one.
   */
  bids: ReceivedBid[] | null
}

/** Avow's answer to a read of a notice. */
export interface AuctionRead {
  noticeHash: Hex
  notice: SignedNotice
  bidding: Bidding
  /** The reader's own business's bid on the notice, as its receipt, or null for none. */
  ownBid: BidReceipt | null
  /**
   * The outcome, once the notice has closed and the reader posted it or bid on it, and null
   * otherwise. `undefined` when the deployment serves no outcome yet, so the reader can say so.
   */
  outcome: AuctionOutcomeRead | null | undefined
}

const receivedBidJson = z.strictObject({
  bid: objectJson,
  offer: serviceOfferVersionJson.nullable(),
  receivedAt: u64,
})

function parseReceivedBid(json: unknown, expected: { chainId: number; lock: Address }) {
  const read = receivedBidJson.safeParse(json)
  if (!read.success) return null
  const bid = parseSealedBid(read.data.bid, expected)
  if (!bid.ok) return null
  const offer = read.data.offer === null ? null : soundOfferVersion(read.data.offer)
  if (read.data.offer !== null && offer === null) return null
  return { bid: bid.value, offer, receivedAt: read.data.receivedAt } satisfies ReceivedBid
}

const outcomeJson = z.strictObject({
  state: z.enum(OUTCOME_STATES),
  awards: z.array(objectJson).max(3),
  receipts: z.array(bidReceiptLineJson).max(AUCTION_BIDS_MAX),
  winning: z.unknown(),
  bids: z.array(z.unknown()).max(AUCTION_BIDS_MAX).nullable(),
})

/** Reads an outcome, every award and bid by its own parser, under the notice's domain. */
function parseOutcome(json: unknown, domain: AvowDomain): AuctionOutcomeRead | null {
  const read = outcomeJson.safeParse(json)
  if (!read.success) return null
  const expected = { chainId: domain.chainId, lock: domain.verifyingContract }
  const awards: Signed<AuctionAward>[] = []
  for (const a of read.data.awards) {
    const award = parseAuctionAward(a, expected)
    if (!award.ok) return null
    awards.push(award.value)
  }
  const winning = read.data.winning === null ? null : parseReceivedBid(read.data.winning, expected)
  if (read.data.winning !== null && winning === null) return null
  let bids: ReceivedBid[] | null = null
  if (read.data.bids !== null) {
    bids = []
    for (const b of read.data.bids) {
      const bid = parseReceivedBid(b, expected)
      if (!bid) return null
      bids.push(bid)
    }
  }
  return { state: read.data.state, awards, receipts: [...read.data.receipts], winning, bids }
}

const readJson = z.strictObject({
  noticeHash: bytes32,
  notice: z.unknown(),
  bidding: z.enum(BIDDING_STATES),
  ownBid: z.unknown(),
  outcome: z.unknown().optional(),
})

/**
 * Reads Avow's answer to a read of a notice on this chain. The notice has to be the one asked for,
 * by its digest, and the reader's own bid's receipt has to name a digest under the notice's domain.
 * An answer from a deployment that serves no outcome yet leaves `outcome` undefined. Signatures,
 * the receipt's bid and every award are the caller's to check.
 */
export function parseAuctionRead(
  json: unknown,
  expected: { chainId: number; noticeHash: Hex },
): Parsed<AuctionRead> {
  const read = readJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const notice = parseSignedNotice(read.data.notice, { chainId: expected.chainId })
  if (!notice.ok) return notice
  const hash = expected.noticeHash.toLowerCase()
  if (read.data.noticeHash !== hash || signedNoticeDigest(notice.value).toLowerCase() !== hash) {
    return { ok: false, reason: 'message.invalid' }
  }
  const domain = noticeDomain(notice.value)
  let ownBid: BidReceipt | null = null
  if (read.data.ownBid !== null) {
    const shape = bidReceiptJson.safeParse(read.data.ownBid)
    if (!shape.success) return { ok: false, reason: 'message.invalid' }
    const receipt = parseBidReceipt(read.data.ownBid, { domain, bidHash: shape.data.bidHash })
    if (!receipt.ok) return receipt
    ownBid = receipt.value
  }
  let outcome: AuctionOutcomeRead | null | undefined
  if (read.data.outcome === undefined || read.data.outcome === null) {
    outcome = read.data.outcome as null | undefined
  } else {
    const parsed = parseOutcome(read.data.outcome, domain)
    if (!parsed) return { ok: false, reason: 'message.invalid' }
    outcome = parsed
  }
  return {
    ok: true,
    value: {
      noticeHash: read.data.noticeHash,
      notice: notice.value,
      bidding: read.data.bidding,
      ownBid,
      outcome,
    },
  }
}

/**
 * When a key cooling down takes bids again, from a refusal with `auction.bidder_cooldown`, in
 * unix seconds by Avow's clock, or null for any other body.
 */
export function parseBidderCooldown(json: unknown): bigint | null {
  const read = z
    .object({ error: z.object({ reason: z.literal('auction.bidder_cooldown'), retryAt: u64 }) })
    .safeParse(json)
  return read.success ? read.data.error.retryAt : null
}

/** Avow's answer to an award's winner declining it, which ends the award as declined. */
export interface AwardDeclined {
  awardHash: Hex
  end: 'declined'
}

/**
 * Reads Avow's answer to a decline of an award, which has to name the award declined, in lower
 * case, and say it ended as declined.
 */
export function parseAwardDeclined(json: unknown, awardHash: Hex): Parsed<AwardDeclined> {
  const read = z.strictObject({ awardHash: bytes32, end: z.literal('declined') }).safeParse(json)
  if (!read.success || read.data.awardHash !== awardHash.toLowerCase()) {
    return { ok: false, reason: 'message.invalid' }
  }
  return { ok: true, value: { awardHash: read.data.awardHash, end: 'declined' } }
}

/** The most open tenders one read of a business's invitations lists, the soonest to close first. */
export const TENDER_INVITES_LISTED_MAX = 50

/**
 * An open tender that invites the reader's business, as Avow lists it: only what a supplier needs to
 * decide whether to bid. The tender's buyer, its ceiling, its spec and every other business it
 * invites stay out, and so does every bid. A bid reads the whole notice by its digest, held to its
 * poster's signature, before it's signed, so nothing here is trusted beyond choosing what to read.
 */
export interface TenderInvite {
  /** The tender's digest, which `SANDBOX_PATHS.auctionNotice` reads and a bid names. */
  noticeHash: Hex
  /** The item, in the buyer's words, which is another business's plain text on one line. */
  item: string
  quantity: number
  /** The latest delivery the tender takes, in unix seconds. */
  deliverBy: bigint
  /** When bidding closes, in unix seconds by Avow's clock. */
  closesAt: bigint
}

const tenderInviteJson = z.strictObject({
  noticeHash: bytes32,
  item: z.string().refine((s) => isPlainText(s, SERVICE_NAME_MAX)),
  quantity: z.number().refine((q) => isCount(q, SERVICE_QUANTITY_MAX)),
  deliverBy: u64,
  closesAt: u64,
})

const tenderInvitesJson = z.strictObject({
  tenders: z.array(tenderInviteJson).max(TENDER_INVITES_LISTED_MAX),
})

/**
 * Reads Avow's list of the open tenders that invite the reader's business, each held to the rules
 * a tender's own fields keep, with no digest listed twice. The list grants nothing, and each tender
 * is read whole, and its signature checked, before anyone bids on it.
 */
export function parseTenderInvites(json: unknown): Parsed<TenderInvite[]> {
  const read = tenderInvitesJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const tenders = read.data.tenders.map((t) => ({ ...t }))
  const digests = new Set(tenders.map((t) => t.noticeHash))
  if (digests.size !== tenders.length) return { ok: false, reason: 'message.invalid' }
  return { ok: true, value: tenders }
}

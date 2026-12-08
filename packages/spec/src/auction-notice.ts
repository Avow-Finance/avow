import { type Address, type Hex, hashTypedData, zeroHash } from 'viem'
import { z } from 'zod'
import { type AvowDomain, domain, type Signed } from './eip712.js'
import {
  ascendingList,
  BUSINESS_ID,
  holdsOnly,
  isCount,
  isObject,
  isUint,
  LOWER_ADDRESS,
  LOWER_BYTES32,
} from './fields.js'
import { address, bytes32, u64, u256 } from './json-fields.js'
import { type OfferSpec, offerSpecHash, offerSpecJson, offerSpecProblem } from './offer-spec.js'
import type { ReasonCode } from './reasons.js'
import {
  agreedVersion,
  offerVersionId,
  SERVICE_ACCEPT_WITHIN,
  SERVICE_NAME_MAX,
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  serviceOfferQuote,
} from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import { isPlainText } from './text.js'
import { CURRENCIES, type Currency } from './types.js'
import { MESSAGE_VERSIONS } from './version.js'
import { type Parsed, parseSigned } from './wire.js'

/**
 * A notice opens a sealed contest for one lot, which ends in one ordinary fixed-price order. There
 * are two kinds.
 *
 * - A buyer's `TenderNotice` asks the suppliers it invites for a quantity of one item, delivered by
 *   a deadline. Each supplier bids a whole fixed-price offer version, and the lowest total wins.
 * - A seller's `AuctionNotice` offers units of one of its offer versions to any buyer above a
 *   floor. Each buyer bids a unit price, and the highest total wins.
 *
 * The poster signs a notice under its own business's lock: the buyer's agent key for a tender, and
 * the seller's signing key for an auction. Every bid on a notice and its award sign under the same
 * domain, so one auction's messages share one lock and chain.
 *
 * Every notice states its times whole. Bids are taken from `postedAt` until `closesAt`, then
 * ranked. The award gives the winner `awardWindowSeconds` to go ahead, and up to two fallbacks may
 * follow, each with a window of its own, all of it by `horizon`. A bid signs up to that horizon
 * exactly, so no bidder works it out for itself and every bidder signs to the same hold.
 *
 * This module holds the two notices, what makes each well formed, their signed form and their
 * JSON. `sealed-bid.ts` holds a bid and what makes it fit its notice. Nothing here says a notice
 * is within its poster's authority, which is the mandates' part.
 */

/** The shortest a notice takes bids for, in seconds. */
export const AUCTION_OPEN_MIN = 5n * 60n

/** The longest a notice takes bids for, in seconds, which leaves room for a person to bid. */
export const AUCTION_OPEN_MAX = 24n * 60n * 60n

/** How long a notice takes bids for when its poster names no other time, in seconds. */
export const AUCTION_OPEN_DEFAULT = 30n * 60n

/** How long an award gives its winner to go ahead, in seconds. Version 1 takes no other. */
export const AUCTION_AWARD_WINDOW = 10n * 60n

/** How many times an auction passes to the next-best bid after its first award falls through. */
export const AUCTION_FALLBACKS_MAX = 2

/** The most awards one auction makes: the first and each fallback. */
export const AUCTION_AWARDS_MAX = AUCTION_FALLBACKS_MAX + 1

/** The most suppliers one tender invites. */
export const AUCTION_INVITES_MAX = 20

/** The times every notice states, from the moment it's posted to the last moment it holds a bid. */
export interface AuctionTimes {
  /** When the poster posted the notice, in unix seconds, by its own clock. */
  postedAt: bigint
  /** When bidding ends, from `AUCTION_OPEN_MIN` to `AUCTION_OPEN_MAX` after `postedAt`. */
  closesAt: bigint
  /** How long each award gives its winner, which is `AUCTION_AWARD_WINDOW`. */
  awardWindowSeconds: bigint
  /** The last moment any award can stand, `AUCTION_AWARDS_MAX` award windows after `closesAt`. */
  horizon: bigint
}

/** The horizon a notice that closes at `closesAt` states. */
export const auctionHorizon = (closesAt: bigint): bigint =>
  closesAt + BigInt(AUCTION_AWARDS_MAX) * AUCTION_AWARD_WINDOW

/** The times of a notice posted at `postedAt` that takes bids for `openFor` seconds. */
export function auctionTimes(postedAt: bigint, openFor = AUCTION_OPEN_DEFAULT): AuctionTimes {
  const closesAt = postedAt + openFor
  return {
    postedAt,
    closesAt,
    awardWindowSeconds: AUCTION_AWARD_WINDOW,
    horizon: auctionHorizon(closesAt),
  }
}

/** A buyer's call for bids on a quantity of one item, signed by the buyer's agent key. */
export interface TenderNotice extends AuctionTimes {
  /** 32 random bytes that name this notice. */
  notice: Hex
  /** The buyer's business. */
  buyer: string
  /** The buyer's agent key, which signs the notice and later orders the winning offer. */
  agentKey: Address
  /**
   * The item, in the buyer's words, which a winning offer version names exactly. It's plain text
   * on one line, and a card shows it in quotes after a label of its own.
   */
  item: string
  quantity: number
  currency: Currency
  /**
   * The latest delivery, in unix seconds. A bid's offer delivers in time when ordered at the
   * horizon, so it delivers in time whenever within the horizon it's ordered.
   */
  deliverBy: bigint
  /** The suppliers invited to bid, by business id, in ascending order. */
  suppliers: readonly string[]
  /** The most the buyer will pay for the whole quantity, in micros, shown to every bidder, or null. */
  ceiling: bigint | null
  /**
   * The hash of the spec every bid's offer version carries exactly, as `offerSpecHash` gives it,
   * or null for a tender that asks for none. The spec itself travels beside the notice, and
   * `tenderSpecProblem` holds it to this hash.
   */
  specHash: Hex | null
}

/** A seller's call for bids on units of one of its offer versions, signed by its signing key. */
export interface AuctionNotice extends AuctionTimes {
  /** 32 random bytes that name this notice. */
  notice: Hex
  /** The seller's business. */
  seller: string
  /** The seller's signing key, which signs the notice and later accepts the order. */
  signingKey: Address
  /** The id of the offer version auctioned, which travels whole beside the notice. */
  base: Hex
  /** The units sold, all to one buyer. */
  units: number
  /** The lowest unit price a bid may name, in micros, shown to every bidder. */
  floor: bigint
}

/**
 * A notice as a bid reads it: a tender with the spec it asks for, or null for one that asks for
 * none, or an auction with its base offer version whole.
 */
export type PostedNotice =
  | { kind: 'tender'; notice: TenderNotice; spec: OfferSpec | null }
  | { kind: 'auction'; notice: AuctionNotice; base: ServiceOfferVersion }

const TIMES = [
  { name: 'postedAt', type: 'uint64' },
  { name: 'closesAt', type: 'uint64' },
  { name: 'awardWindowSeconds', type: 'uint64' },
  { name: 'horizon', type: 'uint64' },
] as const

export const TENDER_NOTICE_TYPES = {
  TenderNotice: [
    { name: 'notice', type: 'bytes32' },
    { name: 'buyer', type: 'string' },
    { name: 'agentKey', type: 'address' },
    { name: 'item', type: 'string' },
    { name: 'quantity', type: 'uint32' },
    { name: 'currency', type: 'string' },
    { name: 'deliverBy', type: 'uint64' },
    { name: 'suppliers', type: 'string[]' },
    { name: 'ceiling', type: 'uint256' },
    { name: 'specHash', type: 'bytes32' },
    ...TIMES,
  ],
} as const

export const AUCTION_NOTICE_TYPES = {
  AuctionNotice: [
    { name: 'notice', type: 'bytes32' },
    { name: 'seller', type: 'string' },
    { name: 'signingKey', type: 'address' },
    { name: 'base', type: 'bytes32' },
    { name: 'units', type: 'uint32' },
    { name: 'floor', type: 'uint256' },
    ...TIMES,
  ],
} as const

/**
 * A tender's EIP-712 typed data, under the buyer's lock. A tender with no ceiling signs a ceiling
 * of zero, and one that asks for no spec signs a zero spec hash, each of which
 * `tenderNoticeProblem` refuses as a value of its own.
 */
export function tenderNoticeTypedData(n: TenderNotice, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.TenderNotice),
    types: TENDER_NOTICE_TYPES,
    primaryType: 'TenderNotice' as const,
    message: {
      ...n,
      suppliers: [...n.suppliers],
      ceiling: n.ceiling ?? 0n,
      specHash: n.specHash ?? zeroHash,
    },
  }
}

/** An auction's EIP-712 typed data, under the seller's lock. */
export function auctionNoticeTypedData(n: AuctionNotice, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.AuctionNotice),
    types: AUCTION_NOTICE_TYPES,
    primaryType: 'AuctionNotice' as const,
    message: { ...n },
  }
}

/** The digest a notice is signed over, which every bid on it names. */
export function noticeDigest(posted: PostedNotice, d: AvowDomain): Hex {
  return posted.kind === 'tender'
    ? hashTypedData(tenderNoticeTypedData(posted.notice, d))
    : hashTypedData(auctionNoticeTypedData(posted.notice, d))
}

/** The business that posted a notice. */
export const noticePoster = (posted: PostedNotice): string =>
  posted.kind === 'tender' ? posted.notice.buyer : posted.notice.seller

/** The units a notice sells in its one order: a tender's quantity, or every unit of an auction. */
export const noticeUnits = (posted: PostedNotice): number =>
  posted.kind === 'tender' ? posted.notice.quantity : posted.notice.units

/**
 * The offer version an auction's winner orders: the base at the winning unit price, fixed, with
 * the base's own lead time and every rule the seller set. The seller's agent and the winner each
 * build it with this one function, so both name the same version by the same id. Throws for a base
 * its rules refuse.
 */
export function clearingVersion(base: ServiceOfferVersion, unitPrice: bigint): ServiceOfferVersion {
  return agreedVersion(base, { unitPrice, leadTime: base.rules.leadTime })
}

const TENDER_KEYS = TENDER_NOTICE_TYPES.TenderNotice.map((f) => f.name)
const AUCTION_KEYS = AUCTION_NOTICE_TYPES.AuctionNotice.map((f) => f.name)

const isBusinessId = (v: unknown): v is string => typeof v === 'string' && BUSINESS_ID.test(v)
const isLower = (pattern: RegExp, v: unknown) => typeof v === 'string' && pattern.test(v)

/**
 * Why a notice's times don't hold together, or null when they do. Bidding lasts from
 * `AUCTION_OPEN_MIN` to `AUCTION_OPEN_MAX`, as `auction.window_out_of_range`. The award window is
 * `AUCTION_AWARD_WINDOW` and the horizon is the one `auctionHorizon` gives, or the notice is
 * `message.invalid`, since a notice states them so no bidder has to work them out.
 */
function timesProblem(v: Record<string, unknown>): ReasonCode | null {
  const { postedAt, closesAt, awardWindowSeconds, horizon } = v
  if (!isUint(postedAt, 64, 1n) || !isUint(closesAt, 64) || !isUint(horizon, 64)) {
    return 'message.invalid'
  }
  if (awardWindowSeconds !== AUCTION_AWARD_WINDOW) return 'message.invalid'
  const openFor = closesAt - postedAt
  if (openFor < AUCTION_OPEN_MIN || openFor > AUCTION_OPEN_MAX) {
    return 'auction.window_out_of_range'
  }
  return horizon === auctionHorizon(closesAt) ? null : 'message.invalid'
}

/**
 * Checks a tender on its own, and never throws, whatever it's given. A tender that passes hashes
 * in one way only. It holds exactly the fields its signed form names, with its id and key in lower
 * case. The item is plain text on one line, the quantity is one a service order takes, and the
 * currency is one Avow settles in. Delivery is due late enough that an offer with the shortest lead
 * time a service takes, ordered at the horizon, delivers in time. It invites 1 to
 * `AUCTION_INVITES_MAX` suppliers in ascending order, never the buyer itself. A ceiling is at least
 * one micro, or null, and a spec hash is a lower-case 32-byte hash other than zero, or null. Its
 * times hold together as `timesProblem` reads them. `tenderSpecProblem` reads the spec beside it.
 */
export function tenderNoticeProblem(n: TenderNotice): ReasonCode | null {
  try {
    const v: unknown = n
    if (!isObject(v) || !holdsOnly(v, TENDER_KEYS)) return 'message.invalid'
    if (!isLower(LOWER_BYTES32, v.notice) || !isLower(LOWER_ADDRESS, v.agentKey)) {
      return 'message.invalid'
    }
    if (!isBusinessId(v.buyer) || !isPlainText(v.item, SERVICE_NAME_MAX)) return 'message.invalid'
    if (!isCount(v.quantity, SERVICE_QUANTITY_MAX)) return 'message.invalid'
    if (!(CURRENCIES as readonly unknown[]).includes(v.currency)) return 'message.invalid'
    const { suppliers, ceiling } = v
    if (!ascendingList(suppliers, AUCTION_INVITES_MAX, isBusinessId)) return 'message.invalid'
    if ((suppliers as string[]).length === 0) return 'message.invalid'
    if ((suppliers as string[]).includes(v.buyer)) return 'auction.own_notice'
    if (ceiling !== null && !isUint(ceiling, 256, 1n)) return 'message.invalid'
    const { specHash } = v
    if (specHash !== null && (!isLower(LOWER_BYTES32, specHash) || specHash === zeroHash)) {
      return 'message.invalid'
    }
    const times = timesProblem(v)
    if (times) return times
    const { deliverBy } = v
    if (!isUint(deliverBy, 64)) return 'message.invalid'
    return deliverBy >= (v.horizon as bigint) + SERVICE_ACCEPT_WITHIN ? null : 'message.invalid'
  } catch {
    // A value that throws when read is no notice.
    return 'message.invalid'
  }
}

/**
 * Checks an auction on its own, and never throws, whatever it's given. An auction that passes
 * hashes in one way only. It holds exactly the fields its signed form names, with its id, key and
 * base in lower case. The units are a count a service order takes, the floor is at least one micro,
 * and its times hold together as `timesProblem` reads them. `auctionBaseProblem` reads the base.
 */
export function auctionNoticeProblem(n: AuctionNotice): ReasonCode | null {
  try {
    const v: unknown = n
    if (!isObject(v) || !holdsOnly(v, AUCTION_KEYS)) return 'message.invalid'
    if (!isLower(LOWER_BYTES32, v.notice) || !isLower(LOWER_BYTES32, v.base)) {
      return 'message.invalid'
    }
    if (!isLower(LOWER_ADDRESS, v.signingKey) || !isBusinessId(v.seller)) return 'message.invalid'
    if (!isCount(v.units, SERVICE_QUANTITY_MAX) || !isUint(v.floor, 256, 1n)) {
      return 'message.invalid'
    }
    return timesProblem(v)
  } catch {
    return 'message.invalid'
  }
}

/**
 * Why an auction's base isn't the offer version it names, or null when it is. The base is the
 * seller's own, under the id the notice names, and at the floor it takes the notice's units in one
 * order, so the lowest bid the notice allows builds an offer version a buyer can order.
 */
export function auctionBaseProblem(n: AuctionNotice, base: ServiceOfferVersion): ReasonCode | null {
  try {
    if (base.supplier !== n.seller) return 'message.invalid'
    if (offerVersionId(base) !== n.base) return 'message.invalid'
    serviceOfferQuote(clearingVersion(base, n.floor), n.units)
    return null
  } catch {
    return 'terms.template_invalid'
  }
}

/**
 * Why the spec beside a tender isn't the one it signs, or null when it is. A tender that asks for
 * no spec has none beside it. One that asks for a spec has one beside it that `offerSpecProblem`
 * passes and whose `offerSpecHash` is the tender's spec hash. It never throws.
 */
export function tenderSpecProblem(n: TenderNotice, spec: OfferSpec | null): ReasonCode | null {
  try {
    if (spec === null) return n.specHash === null ? null : 'message.invalid'
    if (n.specHash === null || offerSpecProblem(spec) !== null) return 'message.invalid'
    return offerSpecHash(spec) === n.specHash ? null : 'message.invalid'
  } catch {
    return 'message.invalid'
  }
}

/**
 * Why a notice, of either kind, isn't well formed with what travels beside it, or null when it is.
 * It runs `tenderNoticeProblem` and `tenderSpecProblem`, or `auctionNoticeProblem` and
 * `auctionBaseProblem`.
 */
export function postedNoticeProblem(posted: PostedNotice): ReasonCode | null {
  if (posted.kind === 'tender') {
    return tenderNoticeProblem(posted.notice) ?? tenderSpecProblem(posted.notice, posted.spec)
  }
  return auctionNoticeProblem(posted.notice) ?? auctionBaseProblem(posted.notice, posted.base)
}

/**
 * Why a well-formed notice can't be posted at `now`, or null when it can. Its poster's clock may
 * run `SERVICE_ORDER_CLOCK_SKEW` ahead of the reader's or behind it and no more, so the times every
 * bidder reads are the ones its poster meant.
 */
export function noticePostProblem(
  notice: Pick<AuctionTimes, 'postedAt'>,
  now: bigint,
): ReasonCode | null {
  if (notice.postedAt > now + SERVICE_ORDER_CLOCK_SKEW) return 'message.invalid'
  if (notice.postedAt + SERVICE_ORDER_CLOCK_SKEW < now) return 'message.expired'
  return null
}

/**
 * Why a notice takes no bid received at `receivedAt`, by the clock of whoever receipts bids, or
 * null when it takes one. Bidding runs from `postedAt` up to, and not including, `closesAt`.
 */
export function biddingProblem(
  notice: Pick<AuctionTimes, 'postedAt' | 'closesAt'>,
  receivedAt: bigint,
): ReasonCode | null {
  if (receivedAt < notice.postedAt) return 'auction.not_open'
  return receivedAt >= notice.closesAt ? 'auction.closed' : null
}

const times = {
  postedAt: u64,
  closesAt: u64,
  awardWindowSeconds: u64,
  horizon: u64,
}

/** A tender as JSON, and nothing else in it. `tenderNoticeProblem` holds its rules. */
export const tenderNoticeJson = z.strictObject({
  notice: bytes32,
  buyer: z.string(),
  agentKey: address,
  item: z.string(),
  quantity: z.number(),
  currency: z.enum(CURRENCIES),
  deliverBy: u64,
  suppliers: z.array(z.string()).max(AUCTION_INVITES_MAX).readonly(),
  ceiling: u256.nullable(),
  specHash: bytes32.nullable(),
  ...times,
})

/** An auction as JSON, and nothing else in it. `auctionNoticeProblem` holds its rules. */
export const auctionNoticeJson = z.strictObject({
  notice: bytes32,
  seller: z.string(),
  signingKey: address,
  base: bytes32,
  units: z.number(),
  floor: u256,
  ...times,
})

/**
 * Reads a signed tender from JSON, checking its envelope against the chain and, when given, the
 * buyer's lock, and the tender against `tenderNoticeProblem`. The signature is the caller's to
 * check, against the agent key the tender names. A tender's spec travels beside it, and
 * `parsePostedTender` reads the two together.
 */
export function parseTenderNotice(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<Signed<TenderNotice>> {
  const signed = parseSigned(json, 'TenderNotice', tenderNoticeJson, expected)
  if (!signed.ok) return signed
  const problem = tenderNoticeProblem(signed.value.message as TenderNotice)
  return problem ? { ok: false, reason: problem } : (signed as Parsed<Signed<TenderNotice>>)
}

/** A signed tender with the readable spec it asks for, or null for one that asks for none. */
export interface PostedTender {
  notice: Signed<TenderNotice>
  spec: OfferSpec | null
}

/**
 * Reads a signed tender with the spec that travels beside it, as `{ notice, spec }` and nothing
 * else. The notice is read as `parseTenderNotice` reads it, and the spec has to be the one the
 * notice signs, by `tenderSpecProblem`, so a spec that doesn't match the hash is refused as
 * `message.invalid`. The signature is the caller's to check.
 */
export function parsePostedTender(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<PostedTender> {
  const shape = z
    .strictObject({ notice: z.unknown(), spec: offerSpecJson.nullable() })
    .safeParse(json)
  if (!shape.success) return { ok: false, reason: 'message.invalid' }
  const notice = parseTenderNotice(shape.data.notice, expected)
  if (!notice.ok) return notice
  const spec = shape.data.spec
  const problem = tenderSpecProblem(notice.value.message, spec)
  return problem
    ? { ok: false, reason: problem }
    : { ok: true, value: { notice: notice.value, spec } }
}

/**
 * Reads a signed auction from JSON, checking its envelope against the chain and, when given, the
 * seller's lock, and the auction against `auctionNoticeProblem`. The base travels beside it, for
 * `auctionBaseProblem`. The signature is the caller's to check, against the signing key it names.
 */
export function parseAuctionNotice(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<Signed<AuctionNotice>> {
  const signed = parseSigned(json, 'AuctionNotice', auctionNoticeJson, expected)
  if (!signed.ok) return signed
  const problem = auctionNoticeProblem(signed.value.message)
  return problem ? { ok: false, reason: problem } : signed
}

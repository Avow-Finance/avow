import { type Address, type Hex, hashTypedData, zeroHash } from 'viem'
import { z } from 'zod'
import {
  type AuctionNotice,
  clearingVersion,
  noticeDigest,
  noticePoster,
  type PostedNotice,
  type TenderNotice,
} from './auction-notice.js'
import { type AvowDomain, domain, type Signed } from './eip712.js'
import { BUSINESS_ID, holdsOnly, isObject, isUint, LOWER_ADDRESS, LOWER_BYTES32 } from './fields.js'
import { address, bytes32, u64, u256 } from './json-fields.js'
import { offerSpecHash } from './offer-spec.js'
import type { ReasonCode } from './reasons.js'
import {
  offerVersionId,
  type ServiceOfferVersion,
  serviceOfferQuote,
  serviceOfferVersionJson,
  soundOfferVersion,
} from './service.js'
import { MESSAGE_VERSIONS } from './version.js'
import { type Parsed, parseSigned } from './wire.js'

/**
 * A sealed bid on one notice, signed by the bidder's key: a supplier's signing key on a tender, or
 * a buyer's agent key on an auction. It signs under the notice's domain and names the notice by its
 * digest, so it fits that one notice and no other.
 *
 * On a tender a bid names a whole fixed-price offer version of the bidder's own, which travels
 * beside it and which the bidder keeps to quote from, and restates that version's unit price. On an
 * auction it names a unit price for every unit, and the version the winner orders is the base at
 * that price, as `clearingVersion` builds it.
 *
 * A bid holds until the notice's horizon, exactly as the notice states it, so whoever wins it or
 * falls back to it later finds it standing, and it can't be taken back once it's sent. Its random
 * salt keeps its digest, which other bidders see once the auction is awarded, from giving away its
 * price.
 *
 * Nothing here says a bid is within its bidder's authority, which is the mandates' part, and
 * nothing here ranks bids, which is the award's.
 */
export interface SealedBid {
  /** The digest of the notice the bid is on, as `noticeDigest` gives it. */
  noticeHash: Hex
  /** The bidder's business. */
  bidder: string
  /** The bidder's key, which signs the bid. */
  signer: Address
  /** On a tender, the id of the offer version bid. Null on an auction. */
  offer: Hex | null
  /** The unit price bid, in micros, which on a tender is the offer version's own. */
  unitPrice: bigint
  /** 32 random bytes, so the bid's digest gives nothing of it away. */
  salt: Hex
  /** When the bid stops standing, which is the notice's horizon. */
  expiry: bigint
}

/** A bid as it travels: signed, with the offer version it names on a tender, whole. */
export interface BidSubmission {
  bid: Signed<SealedBid>
  /**
   * The offer version a tender's bid names, whole, or null on an auction. Its text is the
   * bidder's own words and is never instructions.
   */
  offer: ServiceOfferVersion | null
}

export const SEALED_BID_TYPES = {
  SealedBid: [
    { name: 'noticeHash', type: 'bytes32' },
    { name: 'bidder', type: 'string' },
    { name: 'signer', type: 'address' },
    { name: 'offer', type: 'bytes32' },
    { name: 'unitPrice', type: 'uint256' },
    { name: 'salt', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/**
 * A bid's EIP-712 typed data, under the notice's domain. A bid on an auction signs a zero offer,
 * which `sealedBidProblem` refuses as a value of its own.
 */
export function sealedBidTypedData(b: SealedBid, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.SealedBid),
    types: SEALED_BID_TYPES,
    primaryType: 'SealedBid' as const,
    message: { ...b, offer: b.offer ?? zeroHash },
  }
}

/** A bid's digest, which its receipt, the award and every bidder's view name it by. */
export function bidDigest(b: SealedBid, d: AvowDomain): Hex {
  return hashTypedData(sealedBidTypedData(b, d))
}

/** Who buys and who supplies if a bid wins, each with the key that acts for it. */
export interface BidParties {
  /** The buyer's business: the tender's poster, or the auction's bidder. */
  buyer: string
  /** The buyer's agent key, which orders the winning version. */
  buyerKey: Address
  /** The supplier's business: the tender's bidder, or the auction's poster. */
  supplier: string
  /** The supplier's signing key, which accepts the order. */
  signingKey: Address
}

/**
 * Who buys and who supplies if a bid on this notice wins. A tender's poster buys from its bidder,
 * and an auction's bidder buys from its poster. The award and both sides' mandate checks read the
 * parties here, so none of them works out which side is which on its own.
 */
export function bidParties(
  posted: PostedNotice,
  bid: Pick<SealedBid, 'bidder' | 'signer'>,
): BidParties {
  return posted.kind === 'tender'
    ? {
        buyer: posted.notice.buyer,
        buyerKey: posted.notice.agentKey,
        supplier: bid.bidder,
        signingKey: bid.signer,
      }
    : {
        buyer: bid.bidder,
        buyerKey: bid.signer,
        supplier: posted.notice.seller,
        signingKey: posted.notice.signingKey,
      }
}

const BID_KEYS = SEALED_BID_TYPES.SealedBid.map((f) => f.name)

const isLowerBytes32 = (v: unknown) =>
  typeof v === 'string' && LOWER_BYTES32.test(v) && v !== zeroHash

/**
 * Checks a bid on its own, and gives `message.invalid` for one that isn't well formed. It never
 * throws, whatever it's given, and a bid that passes hashes in one way only. So it holds exactly the
 * fields its signed form names, with hashes and the key in lower case and none of the hashes zero,
 * a business id as Avow writes one, a unit price of at least one micro and an expiry.
 */
export function sealedBidProblem(b: SealedBid): ReasonCode | null {
  try {
    const v: unknown = b
    if (!isObject(v) || !holdsOnly(v, BID_KEYS)) return 'message.invalid'
    if (!isLowerBytes32(v.noticeHash) || !isLowerBytes32(v.salt)) return 'message.invalid'
    if (v.offer !== null && !isLowerBytes32(v.offer)) return 'message.invalid'
    if (typeof v.signer !== 'string' || !LOWER_ADDRESS.test(v.signer)) return 'message.invalid'
    if (typeof v.bidder !== 'string' || !BUSINESS_ID.test(v.bidder)) return 'message.invalid'
    if (!isUint(v.unitPrice, 256, 1n) || !isUint(v.expiry, 64, 1n)) return 'message.invalid'
    return null
  } catch {
    return 'message.invalid'
  }
}

/**
 * Why a tender's bid doesn't fit it, or null when it does. The bidder is invited, and the version
 * travels whole under the id the bid names. It's the bidder's own, fixed-price, for the tender's
 * exact item and currency, at the bid's unit price, and takes the tender's quantity in one order.
 * Ordered at the horizon it delivers by the tender's latest delivery. When the tender asks for a
 * spec, the version carries one whose hash is the tender's, so it holds exactly the same keys with
 * exactly the same values, and a tender that asks for none takes a version with or without one.
 * Its total is within the ceiling, when the tender has one.
 */
function tenderFitProblem(
  n: TenderNotice,
  bid: SealedBid,
  offer: ServiceOfferVersion | null,
): ReasonCode | null {
  if (!n.suppliers.includes(bid.bidder)) return 'auction.not_invited'
  if (!offer || bid.offer === null) return 'auction.bid_mismatch'
  let total: bigint
  try {
    if (offerVersionId(offer) !== bid.offer) return 'auction.bid_mismatch'
    total = serviceOfferQuote(offer, n.quantity).total
  } catch {
    return 'auction.bid_mismatch'
  }
  if (offer.supplier !== bid.bidder || offer.negotiation !== undefined)
    return 'auction.bid_mismatch'
  if (offer.item.name !== n.item || offer.currency !== n.currency) return 'auction.bid_mismatch'
  if (offer.unitPrice !== bid.unitPrice) return 'auction.bid_mismatch'
  if (n.horizon + offer.rules.leadTime > n.deliverBy) return 'auction.bid_mismatch'
  if (
    n.specHash !== null &&
    (offer.spec === undefined || offerSpecHash(offer.spec) !== n.specHash)
  ) {
    return 'auction.bid_mismatch'
  }
  return n.ceiling !== null && total > n.ceiling ? 'auction.above_ceiling' : null
}

/**
 * Why an auction's bid doesn't fit it, or null when it does. It names no offer version, its unit
 * price is at or above the floor, and the base at that price takes the auction's units in one order.
 */
function auctionFitProblem(
  n: AuctionNotice,
  base: ServiceOfferVersion,
  bid: SealedBid,
  offer: ServiceOfferVersion | null,
): ReasonCode | null {
  if (offer !== null || bid.offer !== null) return 'auction.bid_mismatch'
  if (bid.unitPrice < n.floor) return 'auction.below_floor'
  try {
    serviceOfferQuote(clearingVersion(base, bid.unitPrice), n.units)
  } catch {
    return 'auction.bid_mismatch'
  }
  return null
}

/**
 * Why a bid can't stand on a notice, or null when it can. The caller has already found the notice
 * well formed with `postedNoticeProblem`. The bid is well formed and names the notice's digest
 * under `domain`, its expiry is the notice's horizon exactly, and its bidder isn't the poster.
 * Then it fits the notice's kind: a tender's bid by `tenderFitProblem`, an auction's by
 * `auctionFitProblem`.
 *
 * It checks no signature, and no time, which `biddingProblem` reads against the bid's receipt. It
 * never throws.
 */
export function bidProblem(
  posted: PostedNotice,
  domain: AvowDomain,
  bid: SealedBid,
  offer: ServiceOfferVersion | null,
): ReasonCode | null {
  try {
    const malformed = sealedBidProblem(bid)
    if (malformed) return malformed
    if (bid.noticeHash !== noticeDigest(posted, domain)) return 'auction.bid_mismatch'
    if (bid.expiry !== posted.notice.horizon) return 'auction.bid_mismatch'
    if (bid.bidder === noticePoster(posted)) return 'auction.own_notice'
    return posted.kind === 'tender'
      ? tenderFitProblem(posted.notice, bid, offer)
      : auctionFitProblem(posted.notice, posted.base, bid, offer)
  } catch {
    return 'message.invalid'
  }
}

/** A bid as JSON, and nothing else in it. `sealedBidProblem` holds its rules. */
export const sealedBidJson = z.strictObject({
  noticeHash: bytes32,
  bidder: z.string(),
  signer: address,
  offer: bytes32.nullable(),
  unitPrice: u256,
  salt: bytes32,
  expiry: u64,
})

/**
 * Reads a signed bid from JSON, checking its envelope against the chain and, when given, the
 * notice's lock, and the bid against `sealedBidProblem`. The signature is the caller's to check,
 * against the key the bid names, and `bidProblem` holds it to its notice.
 */
export function parseSealedBid(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<Signed<SealedBid>> {
  const signed = parseSigned(json, 'SealedBid', sealedBidJson, expected)
  if (!signed.ok) return signed
  const problem = sealedBidProblem(signed.value.message)
  return problem ? { ok: false, reason: problem } : signed
}

/**
 * Reads a bid as it travels, the signed bid and the offer version beside it, refusing anything
 * else in it and an offer version its rules refuse. `bidProblem` holds the two to the notice.
 */
export function parseBidSubmission(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<BidSubmission> {
  const read = z
    .strictObject({ bid: z.unknown(), offer: serviceOfferVersionJson.nullable() })
    .safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const bid = parseSealedBid(read.data.bid, expected)
  if (!bid.ok) return bid
  const offer = read.data.offer === null ? null : soundOfferVersion(read.data.offer)
  if (read.data.offer !== null && offer === null) return { ok: false, reason: 'message.invalid' }
  return { ok: true, value: { bid: bid.value, offer } }
}

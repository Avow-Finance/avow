import type { Address, Hex } from 'viem'
import { z } from 'zod'
import {
  AUCTION_BIDS_MAX,
  type AuctionAward,
  type AwardedBid,
  auctionAwardProblem,
  awardedBid,
  bidTotal,
  parseAuctionAward,
  type ReceivedBid,
  ranksAbove,
} from './auction-award.js'
import { biddingProblem, noticeDigest, type PostedNotice } from './auction-notice.js'
import type { AvowDomain, Signed } from './eip712.js'
import { bytes32, objectJson, u64 } from './json-fields.js'
import type { ReasonCode } from './reasons.js'
import { bidDigest, bidProblem, parseSealedBid } from './sealed-bid.js'
import { serviceOfferVersionJson, soundOfferVersion } from './service.js'
import type { Parsed } from './wire.js'

/**
 * What every bidder sees once an auction is awarded, and how it checks that its bid counted.
 *
 * Avow holds the sealed bids, and nobody else sees one before the notice closes. Afterwards every
 * bidder gets the digest and receipt time of every bid Avow receipted, the award and the winning bid
 * whole. A bidder finds its own digest listed at the time its receipt states, and finds the winner
 * ranked above its bid, or its bid among those the award passed over. So Avow can't leave a bid out
 * unseen or award past one without saying so. The poster gets every bid and replays the award with
 * `awardProblem`.
 *
 * A bid that didn't win hears `auction.outbid` and the winning price, and nothing about why the
 * award went past it, since a bid passed over may have been refused or handed to a person by its
 * poster's mandate, whose limits are the poster's own.
 */

/** One receipted bid as every bidder sees it: its digest and when Avow received it. */
export interface BidReceiptLine {
  bidHash: Hex
  receivedAt: bigint
}

/** What every bidder gets once an auction is awarded. */
export interface BidderView {
  /** Every bid Avow receipted on the notice, in the order it received them. */
  receipts: readonly BidReceiptLine[]
  award: Signed<AuctionAward>
  /** The winning bid whole, with the offer beside it on a tender and its receipt time. */
  winning: ReceivedBid
}

/**
 * The reasons a bid that didn't win hears as they are. Every other reason the award went past a bid
 * becomes `auction.outbid`, so a reason added later reaches no bidder until someone lists it here.
 */
export const BIDDER_HEARS = ['auction.outbid'] as const satisfies readonly ReasonCode[]

export type BidderFacingReason = (typeof BIDDER_HEARS)[number]

/** What a bid that didn't win hears for the reason the award went past it. */
export function bidderFacingReason(reason: ReasonCode): BidderFacingReason {
  return BIDDER_HEARS.find((r) => r === reason) ?? 'auction.outbid'
}

/** What one bidder learns of the outcome: that it won, or that it was outbid and at what price. */
export type BidderOutcome =
  | { won: true }
  | { won: false; reason: BidderFacingReason; unitPrice: bigint; total: bigint }

/**
 * What a bidder hears of a view it has checked with `bidderViewProblem`: that its bid won, or
 * `auction.outbid` with the winning unit and total prices, whatever the reason the award went past
 * its bid.
 */
export function bidderOutcome(posted: PostedNotice, view: BidderView, own: Hex): BidderOutcome {
  const { message } = view.award
  if (message.bidHash === own) return { won: true }
  return {
    won: false,
    reason: bidderFacingReason('auction.outbid'),
    unitPrice: message.unitPrice,
    total: bidTotal(posted, message),
  }
}

/**
 * Why a bidder can't take a view as the outcome its bid met, or null when it can. `own` is the
 * bidder's own bid as it sent it, with the time its receipt states.
 *
 * The receipts list at most `AUCTION_BIDS_MAX` bids, none twice, in the order they were received
 * and each while the notice took bids, and the bidder's own at its receipt's time, or the view is
 * `auction.bid_omitted`. The award is well formed and for the notice. The winning bid fits the
 * notice, is listed at the time the view gives it, is the one the award names, and gives every term
 * the award states. Every bid the award passed over is listed. The bidder's own bid won, ranks below
 * the winner, or ranks above it and is one the award passed over. Anything else is
 * `auction.award_mismatch`. It checks no signature: the caller checks Avow's on the award and the
 * winner's on its bid. It never throws.
 */
export function bidderViewProblem(
  posted: PostedNotice,
  domain: AvowDomain,
  view: BidderView,
  own: ReceivedBid,
): ReasonCode | null {
  try {
    const { receipts, winning } = view
    const award = view.award.message
    if (receipts.length > AUCTION_BIDS_MAX) return 'auction.award_mismatch'
    const listed = new Map(receipts.map((r) => [r.bidHash, r.receivedAt]))
    if (listed.size !== receipts.length) return 'auction.award_mismatch'
    const inOrder = receipts.every(
      (r, i) =>
        biddingProblem(posted.notice, r.receivedAt) === null &&
        (i === 0 || (receipts[i - 1] as BidReceiptLine).receivedAt <= r.receivedAt),
    )
    if (!inOrder) return 'auction.award_mismatch'
    const ownHash = bidDigest(own.bid.message, domain)
    if (listed.get(ownHash) !== own.receivedAt) return 'auction.bid_omitted'

    if (auctionAwardProblem(award)) return 'auction.award_mismatch'
    if (award.noticeHash !== noticeDigest(posted, domain)) return 'auction.award_mismatch'
    if (bidProblem(posted, domain, winning.bid.message, winning.offer)) {
      return 'auction.award_mismatch'
    }
    const won = awardedBid(posted, domain, winning)
    if (listed.get(won.bidHash) !== winning.receivedAt) return 'auction.award_mismatch'
    const keys = Object.keys(won) as (keyof AwardedBid)[]
    if (!keys.every((key) => award[key] === won[key])) return 'auction.award_mismatch'
    if (!award.passedOver.every((d) => listed.has(d))) return 'auction.award_mismatch'

    if (ownHash === won.bidHash) return null
    // A bid passed over ranked above the winner, and any other ranks below it.
    const passed = award.passedOver.includes(ownHash)
    return ranksAbove(posted, domain, own, winning) === passed ? null : 'auction.award_mismatch'
  } catch {
    return 'auction.award_mismatch'
  }
}

/** One receipted bid as JSON. */
export const bidReceiptLineJson = z.strictObject({ bidHash: bytes32, receivedAt: u64 })

/**
 * A bidder's view as JSON, with the award and the winning bid as signed messages whose own parsers
 * read them, `parseAuctionAward` and `parseSealedBid`, against the notice's chain and lock.
 */
export const bidderViewJson = z.strictObject({
  receipts: z.array(bidReceiptLineJson).max(AUCTION_BIDS_MAX).readonly(),
  award: objectJson,
  winning: z.strictObject({
    bid: objectJson,
    offer: serviceOfferVersionJson.nullable(),
    receivedAt: u64,
  }),
})

/**
 * Reads a bidder's view from JSON: its receipts, the award by `parseAuctionAward` and the winning
 * bid by `parseSealedBid`, both against the notice's chain and lock, with an offer version its rules
 * take. `bidderViewProblem` then holds it to the bidder's own bid.
 */
export function parseBidderView(
  json: unknown,
  expected: { chainId: number; lock: Address },
): Parsed<BidderView> {
  const read = bidderViewJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const award = parseAuctionAward(read.data.award, expected)
  if (!award.ok) return award
  const bid = parseSealedBid(read.data.winning.bid, expected)
  if (!bid.ok) return bid
  const { offer: written, receivedAt } = read.data.winning
  const offer = written === null ? null : soundOfferVersion(written)
  if (written !== null && offer === null) return { ok: false, reason: 'message.invalid' }
  return {
    ok: true,
    value: {
      receipts: read.data.receipts,
      award: award.value,
      winning: { bid: bid.value, offer, receivedAt },
    },
  }
}

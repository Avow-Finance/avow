import { type Hex, zeroHash } from 'viem'
import { awardedVersion, type ReceivedBid } from './auction-award.js'
import { noticePoster, noticeUnits, type PostedNotice } from './auction-notice.js'
import type { MandateCheck } from './mandate.js'
import type { ReasonCode } from './reasons.js'
import { bidParties } from './sealed-bid.js'
import { checkSellerMandate, type SellerMandateCheckInput } from './seller-mandate-check.js'
import { type ServiceOfferVersion, type ServiceTerms, serviceOfferTerms } from './service.js'
import type { ServiceSettlement } from './service-order.js'
import { type BuyerMoveInput, buyerMoveCheck } from './thread-authority.js'
import type { Mandate } from './types.js'

/**
 * Each side's authority over a bid and over an award. An auction adds no field to either side's
 * mandate, so these read the checks a fixed-price order already passes: `buyerMoveCheck` for the
 * buyer, on the terms the awarded version builds, and `checkSellerMandate` for the seller, on the
 * same sale.
 *
 * At a bid only the bidder's own mandate is read: a tender's bidder is its supplier, and an
 * auction's bidder its buyer. It reads the bidder's live headroom, the reserves it holds open, what
 * it committed in the mandate's period and the seller's ledger as they stand, so an agent already
 * at a limit can't place a bid that would certainly be passed over at the award. Avow's API runs
 * this check on every bid on an offer auction and refuses one it denies, or hands to a person,
 * with the mandate's own reason. On an offer auction the buyer's mandate has to name the auction's
 * seller among its suppliers. A mandate that lists no suppliers lets its agent order from any
 * seller in its categories at a fixed price, but it can't bid on an offer auction or win one, so
 * the buyer's check refuses it as `mandate.supplier_not_allowed`, at a bid and at the award alike.
 * A mandate replaced after a bid with one that lists no suppliers is passed over at the award by
 * the same rule. A tender names its suppliers in the notice, so this rule reads only an offer
 * auction. At the award both sides are read again, with the reserves and the sales each holds
 * then, and a bid either side refuses or hands to a person is passed over, as `passesOver` says.
 * The reserve is checked once more by Avow's approval, the lock and the keychain, as for any order.
 *
 * A bid counts against no limit before it wins. A check reads the reserves, period counts and the
 * seller's ledger as they stand, and no open bid is in them, since counting bids that lose would
 * leave an agent unable to bid at all. An agent that wins several auctions at once meets its limits
 * at each award and at each reserve, and an award it can't stand behind passes on. What bounds the
 * bids an agent holds at once is `openBidsProblem`.
 *
 * Each check reads only its own side's limits, and what it found goes back only to that side. A
 * bidder the award passes over hears `auction.outbid` whichever side passed it over and whatever
 * that side's check found.
 */

/** The most bids one agent holds open at once. */
export const AUCTION_OPEN_BIDS_MAX = 5

/** One of an agent's bids, as its open bids are counted: its notice, and when that notice closes. */
export interface OpenBid {
  noticeHash: Hex
  closesAt: bigint
}

/**
 * Why an agent can't place a bid on `noticeHash`, given its own bids, or null when it can. A bid is
 * open until its notice closes. An agent holds at most `AUCTION_OPEN_BIDS_MAX` open at once, as
 * `auction.bids_max`, and one on a notice it already bid on is `auction.bid_duplicate`, whether or
 * not that one is still open. It reads only what it's handed, so whoever keeps bids hands it every
 * bid the agent placed on a notice that's still open, and every one on this notice.
 */
export function openBidsProblem(
  bids: readonly OpenBid[],
  noticeHash: Hex,
  now: bigint,
): ReasonCode | null {
  const same = noticeHash.toLowerCase()
  if (bids.some((b) => b.noticeHash.toLowerCase() === same)) return 'auction.bid_duplicate'
  const open = bids.filter((b) => b.closesAt > now).length
  return open >= AUCTION_OPEN_BIDS_MAX ? 'auction.bids_max' : null
}

/**
 * Why a buyer's mandate doesn't let its agent bid on an offer auction for want of naming the
 * auction's seller, as `mandate.supplier_not_allowed`, or null when it does. A mandate that lists no
 * suppliers lets its agent order from any seller in its categories at a fixed price, and names no
 * seller here, so a business approves each seller its agent bids with. Avow refuses such a bid when
 * it arrives and passes it over at the award, reading the mandate as it stands then. A tender names
 * the suppliers it invites in the notice, so this asks nothing of one.
 */
export function auctionSupplierProblem(
  posted: PostedNotice,
  mandate: Pick<Mandate, 'suppliers'>,
): ReasonCode | null {
  if (posted.kind === 'tender') return null
  return mandate.suppliers.includes(noticePoster(posted)) ? null : 'mandate.supplier_not_allowed'
}

/** The buyer's side of a check: its mandate and everything `buyerMoveCheck` reads beside it. */
export type AuctionBuyerInput = Omit<BuyerMoveInput, 'thread' | 'proposal' | 'agentKey'>

/** The seller's side of a check: its mandate and everything `checkSellerMandate` reads beside it. */
export type AuctionSellerInput = Omit<SellerMandateCheckInput, 'terms' | 'offer' | 'signingKey'>

/** What every check of a bid reads: the notice, the bid, and what the terms settle by. */
export interface AuctionCheckBase {
  posted: PostedNotice
  bid: ReceivedBid
  settlement: ServiceSettlement
}

/**
 * Whether a buyer's mandate names an offer auction's seller among its suppliers, which it has to
 * before its agent bids on the auction or wins it. A mandate that lists no suppliers names none.
 * A tender asks nothing of this, so it's true for one.
 */
export const namesAuctionSeller = (
  posted: PostedNotice,
  mandate: Pick<Mandate, 'suppliers'>,
): boolean => posted.kind === 'tender' || mandate.suppliers.includes(noticePoster(posted))

/**
 * The buyer's mandate on a bid: whether the buyer's agent may order the awarded version's terms,
 * built at `now`, as `buyerMoveCheck` reads a proposal. On an offer auction the mandate has to name
 * the seller by `namesAuctionSeller`, or the check is `mandate.supplier_not_allowed`. No
 * commitment exists yet, so the check names none. It never throws.
 */
export function auctionBuyerCheck(c: AuctionCheckBase, buyer: AuctionBuyerInput): MandateCheck {
  if (!namesAuctionSeller(c.posted, buyer.mandate)) {
    return { result: 'denied', reason: 'mandate.supplier_not_allowed' }
  }
  let version: ServiceOfferVersion
  try {
    version = awardedVersion(c.posted, c.bid)
  } catch {
    return { result: 'denied', reason: 'terms.template_invalid' }
  }
  return buyerMoveCheck({
    ...buyer,
    thread: { base: version, settlement: c.settlement },
    proposal: {
      unitPrice: version.unitPrice,
      leadTime: version.rules.leadTime,
      quantity: noticeUnits(c.posted),
      builtAt: buyer.now,
      commitmentId: zeroHash,
    },
    agentKey: bidParties(c.posted, c.bid.bid.message).buyerKey,
  })
}

/**
 * The seller's mandate on a bid: whether the seller's agent may sell the awarded version's terms,
 * built at `now`, as `checkSellerMandate` reads a sale on an offer's own terms. The buyer it's
 * handed is the one the notice and the bid name, the tender's poster or the auction's bidder, or
 * the check is `message.invalid`, so the seller's rules on whom it sells to are never read against
 * another business. It never throws.
 */
export function auctionSellerCheck(c: AuctionCheckBase, seller: AuctionSellerInput): MandateCheck {
  let version: ServiceOfferVersion
  let terms: ServiceTerms
  let parties: ReturnType<typeof bidParties>
  try {
    parties = bidParties(c.posted, c.bid.bid.message)
    if (seller.buyer.businessId !== parties.buyer) {
      return { result: 'denied', reason: 'message.invalid' }
    }
    version = awardedVersion(c.posted, c.bid)
    terms = serviceOfferTerms(version, noticeUnits(c.posted), seller.now, c.settlement)
  } catch {
    return { result: 'denied', reason: 'terms.template_invalid' }
  }
  return checkSellerMandate({ ...seller, terms, offer: version, signingKey: parties.signingKey })
}

/** The bidder's own side, which is all a bid's check reads. */
export type BidderSide =
  | { side: 'supplier'; seller: AuctionSellerInput }
  | { side: 'buyer'; buyer: AuctionBuyerInput }

/**
 * The bidder's own mandate on its bid: a tender's bidder as the seller, and an auction's as the
 * buyer. The side carries the bidder's live headroom in the same fields a fixed-price order's check
 * reads, `openReserves` and `committedInPeriod` for a buyer and `ledger` for a seller, so a bid the
 * static limits allow is refused with the mandate's own reason when what the bidder holds now
 * leaves no room for it. A side that doesn't match the notice's bidder is `message.invalid`. It
 * never throws.
 */
export function bidMandateCheck(c: AuctionCheckBase, bidder: BidderSide): MandateCheck {
  const expected = c.posted.kind === 'tender' ? 'supplier' : 'buyer'
  if (bidder.side !== expected) return { result: 'denied', reason: 'message.invalid' }
  return bidder.side === 'supplier'
    ? auctionSellerCheck(c, bidder.seller)
    : auctionBuyerCheck(c, bidder.buyer)
}

/** Both sides' checks of a bid at its award. */
export interface AwardMandateChecks {
  buyer: MandateCheck
  seller: MandateCheck
}

/**
 * Both sides' mandates on a bid at its award, with the reserves, period counts and the seller's
 * ledger as they stand then.
 */
export function awardMandateChecks(
  c: AuctionCheckBase,
  sides: { buyer: AuctionBuyerInput; seller: AuctionSellerInput },
): AwardMandateChecks {
  return { buyer: auctionBuyerCheck(c, sides.buyer), seller: auctionSellerCheck(c, sides.seller) }
}

/**
 * Whether an award passes over a bid for what the checks at the award found. It does when either
 * side's check refuses the bid, and when either side's check hands the order to a person.
 *
 * A bid handed to a person is passed over while a deployment takes no person's approval for an
 * order of a service. Its reserve could only be refused, so awarding it would spend one of the
 * auction's rounds on a win that can't go ahead. Once a deployment takes that approval, this rule
 * is to be revisited.
 *
 * The checks keep `needs_human` and `denied` as distinct results, so whoever makes the award can
 * record which one passed a bid over. The award lists only which bids it passed over and never
 * why, and `awardProblem` and a bidder's view replay it from that list alone, so both sides reach
 * the same winner whatever the reason.
 */
export const passesOver = (checks: AwardMandateChecks): boolean =>
  checks.buyer.result !== 'approved' || checks.seller.result !== 'approved'

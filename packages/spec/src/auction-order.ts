import { type Address, isAddressEqual } from 'viem'
import { type AuctionAward, auctionAwardProblem } from './auction-award.js'
import type { ReasonCode } from './reasons.js'
import { offerVersionId } from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import { type ThreadOrderRequest, threadOrderProblem } from './thread-order.js'

/**
 * Why a thread order can't be the one an award lets through at `now`, or null when it can. An
 * award binds its order, so its id can't be moved to another order, another key or another offer.
 *
 * The award stands until `expiresAt`, and after that it's `auction.award_lapsed`. The order is a
 * buyer's opening proposal, signed by the award's buyer key, for the award's quantity at the award's
 * unit price and the version's own lead time, on the fixed-price version the award names from the
 * award's supplier. It was built inside the award's window, allowing the buyer's clock to run
 * `SERVICE_ORDER_CLOCK_SKEW` behind Avow's and never past `expiresAt`, since its delivery is due
 * the lead time after it was built and a tender's bids deliver in time only when ordered by the
 * horizon. Anything else is `auction.award_mismatch`. `orderSigner` is the key the caller
 * found signed the proposal. That an award is used once is the caller's to hold, by its digest, and
 * so is that it's the auction's newest, since a fallback can be made while the award before it is
 * still inside its window, after its winner declined or its reserve was refused. It never throws.
 */
export function awardedOrderProblem(
  award: AuctionAward,
  order: ThreadOrderRequest,
  orderSigner: Address,
  now: bigint,
): ReasonCode | null {
  try {
    if (auctionAwardProblem(award)) return 'message.invalid'
    if (now >= award.expiresAt) return 'auction.award_lapsed'
    if (threadOrderProblem(order)) return 'auction.award_mismatch'
    if (!isAddressEqual(orderSigner, award.buyerKey)) return 'auction.award_mismatch'
    const { base } = order
    const { move } = order.proposal
    if (offerVersionId(base) !== award.clearingOffer) return 'auction.award_mismatch'
    if (base.supplier !== award.supplier || base.negotiation !== undefined) {
      return 'auction.award_mismatch'
    }
    if (move.quantity !== award.quantity || move.unitPrice !== award.unitPrice) {
      return 'auction.award_mismatch'
    }
    if (move.builtAt + SERVICE_ORDER_CLOCK_SKEW < award.awardedAt) return 'auction.award_mismatch'
    if (move.builtAt > award.expiresAt) return 'auction.award_mismatch'
    return move.leadTime === base.rules.leadTime ? null : 'auction.award_mismatch'
  } catch {
    return 'auction.award_mismatch'
  }
}

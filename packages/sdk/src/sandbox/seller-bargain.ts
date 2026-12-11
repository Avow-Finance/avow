import {
  type DeclineReason,
  type NegotiationMove,
  type NegotiationRules,
  type OpenTerm,
  proposalLimit,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  sellingLimitFor,
} from '@avow-finance/spec'
import type { CounterChange } from './thread-moves.js'

/**
 * How a selling agent answers a buyer's proposal in a thread by itself. The rule is short enough to
 * say in three lines, and it reads only what a person set:
 *
 * 1. It accepts a proposal at or above its accept-at price, on terms its seller's mandate lets it
 *    agree to.
 * 2. Otherwise it counters, halfway between the buyer's price and its own last ask, and never under
 *    the accept-at price. Its last counter-offer the thread allows is the accept-at price itself.
 * 3. When the thread allows it no more counter-offers, it accepts a proposal at or above its
 *    floor, and declines anything lower with `negotiation.rounds_exhausted`.
 *
 * The floor is the lowest unit price the person gave in guided setup, as the seller's mandate in
 * force holds it for the item. The accept-at price is the developer's to set, and left out it's
 * halfway between the floor and the listed price, rounded up. Only the terms the mandate names as
 * negotiable move: a price the agent may not move stays at the listing, and a quantity or lead time
 * it may not move goes back to the buyer's opening quantity or the offer's own lead time in its
 * counter-offer. Every move it picks is still checked against the thread and the mandate before
 * it's signed, so this decides what to try and never what's allowed.
 */

/** What a developer can set about how its selling agent bargains. */
export interface BargainPolicy {
  /**
   * The lowest unit price, in micros, the agent accepts without countering. It's held between the
   * floor and the listed price. Left out, it's halfway between them, rounded up.
   */
  acceptAt?: bigint
  /**
   * Whether the agent answers a firm quote ask from a buying agent whose person has no business
   * yet, with one signed quote at the price this rule picks. Left out, it answers none, so a seller
   * that never opted in says nothing to an agent no business stands behind. An answer shows where
   * the accept-at price sits, and from it roughly where the floor does, to anyone who asks, which is
   * why it's the developer's choice.
   */
  firmQuotes?: boolean
}

/** The fields of a move the rule reads. */
type MoveTerms = Pick<NegotiationMove, 'side' | 'kind' | 'quantity' | 'unitPrice' | 'leadTime'>

/** What the agent does with the buyer's open proposal. */
export type SellerBargainMove =
  | { move: 'accept' }
  | { move: 'counter'; change: CounterChange }
  | { move: 'decline'; reason: DeclineReason }

/** What the rule reads: the thread, the buyer's open proposal, and the seller's own limits. */
export interface SellerBargainInput {
  base: ServiceOfferVersion
  moves: readonly { move: MoveTerms }[]
  /** The buyer's proposal or counter-offer the agent answers. */
  head: MoveTerms
  /** The proposals and counter-offers the thread holds so far. */
  proposals: number
  rules: Pick<NegotiationRules, 'proposalsMax'>
  /**
   * The seller's mandate in force, or null where the deployment holds none, so the offer's own
   * terms are the only ones the agent agrees to.
   */
  mandate: Pick<SellerMandate, 'limits' | 'negotiable'> | null
  policy?: BargainPolicy
}

const atLeast = (a: bigint, b: bigint) => (a > b ? a : b)
const atMost = (a: bigint, b: bigint) => (a < b ? a : b)
const halfwayUp = (a: bigint, b: bigint) => (a + b + 1n) / 2n

/**
 * The lowest unit price the agent agrees to on this offer: the floor its seller's mandate holds the
 * item to, never above the listed price, or the listed price where it may not move the price.
 */
export function floorOf(base: ServiceOfferVersion, mandate: SellerBargainInput['mandate']): bigint {
  if (!mandate || !mandate.negotiable.includes('unitPrice')) return base.unitPrice
  const line = sellingLimitFor(mandate, SERVICE_CATEGORY, base.item.name)
  return atMost(line?.minUnitPrice ?? base.unitPrice, base.unitPrice)
}

/** The unit price the agent accepts without countering, between the floor and the listed price. */
export function acceptAtOf(
  base: ServiceOfferVersion,
  mandate: SellerBargainInput['mandate'],
  policy: BargainPolicy = {},
): bigint {
  const floor = floorOf(base, mandate)
  const asked = policy.acceptAt ?? halfwayUp(floor, base.unitPrice)
  return atMost(atLeast(asked, floor), base.unitPrice)
}

/** Whether the mandate lets the agent move a term. */
const moves = (mandate: SellerBargainInput['mandate'], term: OpenTerm) =>
  mandate?.negotiable.includes(term) === true

/** The agent's next move on the buyer's open proposal, by the rule above. It never throws. */
export function sellerBargainMove(input: SellerBargainInput): SellerBargainMove {
  const { base, head, mandate } = input
  const opening = input.moves[0]?.move ?? head
  const floor = floorOf(base, mandate)
  const acceptAt = acceptAtOf(base, mandate, input.policy)
  // The quantity and lead time the agent can agree to: the buyer's where it may move them.
  const quantity = moves(mandate, 'quantity') ? head.quantity : opening.quantity
  const leadTime = moves(mandate, 'leadTime') ? head.leadTime : base.rules.leadTime
  const fits = head.quantity === quantity && head.leadTime === leadTime
  const limit = proposalLimit(input.rules)
  const countersLeft = input.proposals < limit
  if (fits && head.unitPrice >= acceptAt) return { move: 'accept' }
  if (!countersLeft) {
    return fits && head.unitPrice >= floor
      ? { move: 'accept' }
      : { move: 'decline', reason: 'negotiation.rounds_exhausted' }
  }
  const ownLast =
    input.moves.findLast((m) => m.move.side === 'supplier' && m.move.kind === 'counter')?.move
      .unitPrice ?? base.unitPrice
  const last = input.proposals + 1 === limit
  const price = !moves(mandate, 'unitPrice')
    ? base.unitPrice
    : head.unitPrice >= acceptAt
      ? head.unitPrice
      : last
        ? acceptAt
        : atLeast(halfwayUp(head.unitPrice, ownLast), acceptAt)
  const change: CounterChange = {}
  if (price !== head.unitPrice) change.unitPrice = price
  if (quantity !== head.quantity) change.quantity = quantity
  if (leadTime !== head.leadTime) change.leadTime = leadTime
  // A counter that changes nothing is the proposal itself, which the floor already let through.
  if (Object.keys(change).length === 0) return { move: 'accept' }
  return { move: 'counter', change }
}

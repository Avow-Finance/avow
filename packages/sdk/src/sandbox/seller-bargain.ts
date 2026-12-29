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
import { encodeAbiParameters, type Hex, hexToBigInt, keccak256, slice } from 'viem'
import type { CounterChange } from './thread-moves.js'
import { wholeCentStep } from './want-opening.js'

/**
 * How a selling agent answers a buyer's proposal in a thread by itself. The rule is short enough to
 * say in three lines, and it reads only what a person set:
 *
 * 1. It accepts a proposal at or above its accept-at price, on terms its seller's mandate lets it
 *    agree to.
 * 2. Otherwise it counters, halfway between the buyer's price and its own last ask, and never under
 *    the accept-at price. Its last counter-offer the thread allows is the accept-at price itself.
 *    Either is rounded up to a unit price whose total is whole cents, by `wholeCentStep`.
 * 3. When the thread allows it no more counter-offers, it accepts a proposal at or above its
 *    accept-at price, and declines anything lower with `negotiation.rounds_exhausted`.
 *
 * The floor is the lowest unit price the person gave in guided setup, as the seller's mandate in
 * force holds it for the item, and the buyer never sees it. No move reads the floor except through
 * the accept-at price, so a buyer that bargains to the end, or opens thread after thread, learns
 * the accept-at price and only that the floor is at or under it. The accept-at price is the
 * developer's to set. Left out, it's a point between the floor and the listed price that only the
 * seller can work out, from the mandate's own random id, the item and the listed price. No buyer
 * sees the id, since a listing and a quote name the mandate by its hash. A price published as a
 * function of the floor and the listing alone would let any buyer work the floor back out of the
 * last counter-offer.
 *
 * Only the terms the mandate names as negotiable move: a price the agent may not move stays at the
 * listing, and a quantity or lead time it may not move goes back to the buyer's opening quantity or
 * the offer's own lead time in its counter-offer. Every move it picks is still checked against the
 * thread and the mandate before it's signed, so this decides what to try and never what's allowed.
 */

/** What a developer can set about how its selling agent bargains. */
export interface BargainPolicy {
  /**
   * The lowest unit price, in micros, the agent accepts. One over the listed price is held at it, and
   * one under the floor isn't used, so `privateAcceptAt` stands in. Left out, it's `keptAcceptAt` or
   * `privateAcceptAt`. The agent's last counter-offer shows it to any buyer that bargains to the
   * end, so an accept-at price set here at the floor shows the floor.
   */
  acceptAt?: bigint
  /**
   * The accept-at price a person set earlier, as `setAcceptAt` keeps it. A mandate signed since can
   * have raised the floor to it or past it, where using it would show the floor to a buyer, so it
   * counts only while it's above the floor.
   */
  keptAcceptAt?: bigint
  /**
   * Whether the agent answers a firm quote ask with one signed quote at the price this rule picks:
   * from a buying agent whose person has no business yet, or from a business whose person has one
   * booking to approve, for whom the price holds up to `FIRM_QUOTE_HOLD_LASTS`. Left out, it answers
   * none, so a seller that never opted in says nothing to either. An answer shows where the
   * accept-at price sits, and from it roughly where the floor does, to anyone who asks, which is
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
  mandate: Pick<SellerMandate, 'limits' | 'negotiable' | 'mandateId'> | null
  policy?: BargainPolicy
}

const atLeast = (a: bigint, b: bigint) => (a > b ? a : b)
const atMost = (a: bigint, b: bigint) => (a < b ? a : b)
const halfwayUp = (a: bigint, b: bigint) => (a + b + 1n) / 2n

/** A unit price raised to one that totals whole cents for `quantity`, never above the listing. */
function wholeCents(price: bigint, quantity: number, listed: bigint): bigint {
  const step = wholeCentStep(listed, quantity)
  return step === null ? price : atMost(((price + step - 1n) / step) * step, listed)
}

/** The share of the span between floor and listing a private accept-at price sits at, out of 2^32. */
const SHARE_BITS = 32n

/**
 * The accept-at price a seller uses when its developer sets none: the floor plus a share of the
 * span up to the listed price, rounded up, where the share comes from the mandate's id, the item's
 * name and the listed price. The same mandate, item and listing give the same price every time, so
 * many threads show a buyer one price. The mandate's id is 32 random bytes the sealed mandate alone
 * holds, so the share is the seller's own and the price says nothing about the floor but that it's
 * at or under it. The listed price is drawn in too, since one share used at two listings would put
 * two accept-at prices on one line through the floor, and a buyer that bargained to the end on both
 * could solve for it. The share is more than none and at most the whole span, so the price is above
 * the floor wherever the span allows one and never above the listing.
 */
export function privateAcceptAt(
  floor: bigint,
  listed: bigint,
  mandateId: Hex,
  item: string,
): bigint {
  if (listed <= floor) return listed
  const drawn = keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'string' }, { type: 'uint256' }],
      [mandateId, item, listed],
    ),
  )
  const share = hexToBigInt(slice(drawn, 0, 4)) + 1n
  const span = listed - floor
  const scale = 1n << SHARE_BITS
  return floor + (span * share + scale - 1n) / scale
}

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
  const { acceptAt, keptAcceptAt: kept } = policy
  const set = acceptAt ?? (kept !== undefined && kept > floor ? kept : undefined)
  // A price under the floor never becomes the floor, since the last counter-offer would show it.
  if (set !== undefined && set >= floor) return atMost(set, base.unitPrice)
  return mandate ? privateAcceptAt(floor, base.unitPrice, mandate.mandateId, base.item.name) : floor
}

/** Whether the mandate lets the agent move a term. */
const moves = (mandate: SellerBargainInput['mandate'], term: OpenTerm) =>
  mandate?.negotiable.includes(term) === true

/** The agent's next move on the buyer's open proposal, by the rule above. It never throws. */
export function sellerBargainMove(input: SellerBargainInput): SellerBargainMove {
  const { base, head, mandate } = input
  const opening = input.moves[0]?.move ?? head
  const acceptAt = acceptAtOf(base, mandate, input.policy)
  // The quantity and lead time the agent can agree to: the buyer's where it may move them.
  const quantity = moves(mandate, 'quantity') ? head.quantity : opening.quantity
  const leadTime = moves(mandate, 'leadTime') ? head.leadTime : base.rules.leadTime
  const fits = head.quantity === quantity && head.leadTime === leadTime
  const limit = proposalLimit(input.rules)
  const countersLeft = input.proposals < limit
  if (fits && head.unitPrice >= acceptAt) return { move: 'accept' }
  // At the close the floor still isn't read, so probing the last round shows a buyer nothing more.
  if (!countersLeft) return { move: 'decline', reason: 'negotiation.rounds_exhausted' }
  const ownLast =
    input.moves.findLast((m) => m.move.side === 'supplier' && m.move.kind === 'counter')?.move
      .unitPrice ?? base.unitPrice
  const last = input.proposals + 1 === limit
  const picked = !moves(mandate, 'unitPrice')
    ? base.unitPrice
    : head.unitPrice >= acceptAt
      ? head.unitPrice
      : last
        ? acceptAt
        : atLeast(halfwayUp(head.unitPrice, ownLast), acceptAt)
  // A price worked out here and never one a side named, so the total a person approves reads whole.
  const worked = moves(mandate, 'unitPrice') && head.unitPrice < acceptAt
  const price = worked ? wholeCents(picked, quantity, base.unitPrice) : picked
  const change: CounterChange = {}
  if (price !== head.unitPrice) change.unitPrice = price
  if (quantity !== head.quantity) change.quantity = quantity
  if (leadTime !== head.leadTime) change.leadTime = leadTime
  // A counter that changes nothing is the proposal itself, which the accept-at price let through.
  if (Object.keys(change).length === 0) return { move: 'accept' }
  return { move: 'counter', change }
}

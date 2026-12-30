import {
  bookingRequestMismatch,
  formatUsd,
  type NegotiationMove,
  negotiationRules,
  offerQuote,
  proposalLimit,
  proposalTerms,
  proposedVersion,
  type ServiceOfferVersion,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { HeldMoney } from './held-money.js'
import type { BuyingIntent } from './intents.js'
import type { OrderClaim } from './order-claim.js'
import type { AskedChange } from './requests.js'
import type { ProposedTerms, ThreadBuyOutcome, ThreadBuyStep } from './thread-buying.js'
import type { CounterChange } from './thread-moves.js'
import { type Want, type WantChoice, wantRequest } from './want.js'
import { atMost, bargainPrices, budgetUnitPrice, downTo, priceStep } from './want-opening.js'

/**
 * How a buying agent bargains for a want by itself, when the best fit opens its price to bargaining
 * and its listed total is over the person's budget. The rule is short enough to say in three lines,
 * and it reads only the want, the thread and the folder's own secret:
 *
 * 1. It opens a little under `OPENING_BPS` of the budget's unit price, at a point `bargainPrices`
 *    draws.
 * 2. It accepts the seller's counter-offer once its terms fit the want: the quantity, the delivery
 *    and a total within the budget, at a unit price no higher than the budget's.
 * 3. Otherwise it counters, working up in even steps to a last counter-offer `bargainPrices` draws
 *    just under the budget's unit price, or halfway to the seller's price where that's less. When
 *    the thread allows it no more, it withdraws, and nothing is reserved.
 *
 * It never names the budget's unit price, so its offers don't hand the seller its person's budget.
 * That loses no sale to a seller that runs the SDK. A thread allows an even number of proposals, so
 * the seller has the last word, its last counter-offer is the lowest price it accepts at, and the
 * agent takes that up to the budget's unit price.
 *
 * Every price is in micros, the spec's unit, rounded down to the listing's `priceStep`, which is a
 * whole cent for an item listed at a dollar or more and finer below that, so a two-cent item can be
 * bargained too and a total a person reads is never over the budget. The rule picks a move and
 * never widens one. The opening, each counter-offer and the acceptance
 * still pass the thread's rules and the agent's own mandate before they're signed, in
 * `thread-buying.ts` and `thread-moves.ts`, and the agreed terms pass the mandate again before the
 * reserve.
 */

/** The terms the agent proposes when it opens a thread for a want. */
export const openingTerms = (v: ServiceOfferVersion, want: Want, secret: Hex): ProposedTerms => ({
  unitPrice: bargainPrices(v, want, secret).opening,
})

/** What the agent does with the seller's counter-offer on its turn. */
export type BuyerBargainMove =
  | { move: 'accept' }
  | { move: 'counter'; change: CounterChange }
  | { move: 'withdraw' }

/**
 * The agent's next move on the seller's counter-offer, by the rule above, or null when the thread
 * isn't open on the buyer's turn at `now`. It never throws.
 */
export function buyerBargainMove(
  order: ThreadOrder,
  want: Want,
  now: bigint,
  /** The buyer folder's own secret, as `bargainPrices` takes it. */
  secret: Hex,
): BuyerBargainMove | null {
  const { thread } = order
  const state = threadStateAt(thread, now)
  if (state.status !== 'open' || state.turn !== 'buyer') return null
  const { head, proposals } = state
  const budget = budgetUnitPrice(thread.base, want)
  // A setup and a want's changes are sized for the budget's unit price, so the agent never agrees
  // above it, even to a price finer than its step whose total would still fit the budget.
  let fits = head.unitPrice <= budget
  try {
    fits &&=
      bookingRequestMismatch(
        wantRequest(want),
        proposalTerms(thread.base, head, thread.settlement),
      ) === null
  } catch {
    fits = false
  }
  if (fits) return { move: 'accept' }
  const limit = proposalLimit(negotiationRules(thread.base))
  if (proposals >= limit) return { move: 'withdraw' }
  const { opening, last } = bargainPrices(thread.base, want, secret)
  const own = thread.moves.filter((m) => m.move.side === 'buyer' && m.move.kind !== 'accept')
  const ownLast = own.at(-1)?.move.unitPrice ?? opening
  // The seller answers every counter-offer, so the agent's last one comes two before the limit.
  const left = BigInt(Math.max(0, Math.ceil((limit - proposals - 2) / 2)))
  const step = priceStep(thread.base.unitPrice)
  const price =
    left === 0n
      ? last
      : atMost(
          downTo((ownLast + head.unitPrice) / 2n, step),
          downTo(ownLast + (last - ownLast) / (left + 1n), step),
        )
  const change: CounterChange = {}
  if (price !== head.unitPrice) change.unitPrice = price
  if (head.quantity !== want.quantity) change.quantity = want.quantity
  // A counter that changes nothing is the seller's own terms, which don't fit, so the agent goes.
  return Object.keys(change).length === 0 ? { move: 'withdraw' } : { move: 'counter', change }
}

/** One move of a bargain, as the agent's report says it. */
export interface BargainStep {
  side: 'buyer' | 'supplier'
  kind: NegotiationMove['kind']
  unitPrice: bigint
  /** The whole booking's price at this move's terms, or null for a decline, which names none. */
  total: bigint | null
}

/** Every move in a thread, oldest first, with the price each one names. */
export function bargainSteps(thread: ThreadOrder['thread']): BargainStep[] {
  return thread.moves.map(({ move }) => ({
    side: move.side,
    kind: move.kind,
    unitPrice: move.unitPrice,
    total:
      move.kind === 'decline'
        ? null
        : offerQuote(proposedVersion(thread.base, move), move.quantity).total,
  }))
}

/**
 * The bargain in plain words, such as "Tinderbrook Compute (test business) asked $422.40, over
 * your $400 budget. Your agent offered $337.92. Its agent came down to $384. Agreed at $384, within
 * your $400 budget." Every figure is read from the thread's signed moves and the listing, so the
 * words say what happened and nothing the thread doesn't hold. `seller` is the name every answer
 * gives the seller, with its test business label or its business ID.
 */
export function bargainSentences(o: {
  seller: string
  listedTotal: bigint
  budget: bigint
  steps: readonly BargainStep[]
}): string[] {
  const budget = formatUsd(o.budget)
  const said = [
    `${o.seller} asked ${formatUsd(o.listedTotal)}${o.listedTotal > o.budget ? `, over your ${budget} budget` : ''}.`,
  ]
  // The price on the table, and the seller's own last ask, which starts at its listing.
  let onTable: bigint | null = null
  let ask = o.listedTotal
  for (const step of o.steps) {
    if (step.kind === 'decline' || step.total === null) {
      said.push(step.side === 'buyer' ? 'Your agent withdrew.' : 'Its agent declined.')
      continue
    }
    if (step.kind === 'accept') {
      const agreed = onTable ?? step.total
      const within = agreed <= o.budget ? `, within your ${budget} budget` : ''
      said.push(`Agreed at ${formatUsd(agreed)}${within}.`)
      continue
    }
    const total = formatUsd(step.total)
    if (step.side === 'buyer') said.push(`Your agent offered ${total}.`)
    else
      said.push(
        step.total < ask ? `Its agent came down to ${total}.` : `Its agent held at ${total}.`,
      )
    if (step.side === 'supplier') ask = step.total
    onTable = step.total
  }
  return said
}

/** What `bargainForWant` uses, which `sandboxServices` hands in and a test replaces. */
export interface WantBargainDeps {
  negotiate(
    o: (
      | ({
          offer: ServiceOfferVersion
          quantity: number
          terms?: ProposedTerms
          chosen?: string
        } & BuyingIntent)
      | { resume: string }
    ) & {
      onStep?: (step: ThreadBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    },
  ): Promise<ThreadBuyOutcome>
  counterOffer(orderId: string, change: CounterChange): Promise<ThreadOrder>
  acceptProposal(orderId: string): Promise<ThreadOrder>
  withdrawThread(orderId: string): Promise<ThreadOrder | null>
  /**
   * Has a person decide the seller's open proposal while the seller holds its price, before the
   * agent accepts it, when the mandate hands them the booking. Null leaves the thread as it was, so
   * the agent accepts and the person has what's left of the usual short time.
   */
  holdForPerson?(
    order: ThreadOrder,
  ): Promise<Pick<BargainHeld, 'asked' | 'choice' | 'money'> | null>
  /** What the commitment a thread books holds of the business's money, by its own lock. */
  moneyOf(thread: ThreadOrder['thread']): Promise<HeldMoney>
  now(): bigint
  /** The buyer folder's own secret, as `bargainSecret` keeps it. */
  secret(): Promise<Hex>
}

/**
 * The seller holds the price its last counter-offer named while a person decides. The thread was
 * withdrawn with nothing agreed or reserved, and `order` is that thread as the counter-offer left
 * it. `carryHeldPrice` with the request's id books it once they approve.
 */
export interface BargainHeld {
  ok: false
  turn: null
  reason: 'order.withdrawn'
  order: ThreadOrder
  asked: AskedChange
  /** What the booking the person decides holds, by the lock. */
  money: HeldMoney
  /** The booking the person decides, at the bargained price. */
  choice: Extract<WantChoice, { kind: 'book' }>
}

/**
 * The seller held its price and the thread was withdrawn, and then the ask for a person to decide the
 * booking failed. Nothing carries the thread on, so the message says so after what went wrong. What
 * the booking holds is for what went wrong to say, since the ask can end with a reserve on its way.
 */
export class BargainEnded extends Error {
  constructor(cause: unknown) {
    const said = (cause instanceof Error ? cause.message : String(cause)).replace(/[.!?]?$/, '.')
    super(`${said} The agent had ended the bargain by then, so nothing carries that price on.`, {
      cause,
    })
    this.name = 'BargainEnded'
  }
}

/** How a want's bargain ended, with the thread's moves as they stood. */
export type WantBargainOutcome = ThreadBuyOutcome | BargainHeld

/** Whether a bargain ended with its seller holding the price for a person. */
export const heldForPerson = (outcome: WantBargainOutcome): outcome is BargainHeld =>
  'choice' in outcome

/**
 * Bargains for a want on an offer that opens its price, and sees the thread through: opens at
 * `openingTerms`, answers each of the seller's counter-offers by `buyerBargainMove`, funds the
 * agreed terms under the agent's mandate and waits for the seller to accept on the lock, all
 * through `negotiate`. It answers when the seller accepts, when the thread ends, or when the agent
 * withdraws, and nothing is reserved until the agreed terms pass the mandate again.
 */
export async function bargainForWant(
  deps: WantBargainDeps,
  o: {
    offer: ServiceOfferVersion
    want: Want
    /** Why the agent bargains with this seller, which the folder keeps with the thread. */
    chosen?: string
    /** Opens at most one thread for the want a folder keeps. */
    claim?: OrderClaim
    /** Which purchase the thread is, as `negotiate` takes it. */
    intent?: BuyingIntent
    onStep?: (step: ThreadBuyStep) => void
    onMove?: (order: ThreadOrder) => void
    pollEvery?: number
    signal?: AbortSignal
  },
): Promise<WantBargainOutcome> {
  const { offer, want } = o
  const secret = await deps.secret()
  const seeing = {
    ...(o.onStep ? { onStep: o.onStep } : {}),
    ...(o.pollEvery === undefined ? {} : { pollEvery: o.pollEvery }),
    ...(o.signal ? { signal: o.signal } : {}),
  }
  let outcome: ThreadBuyOutcome = await deps.negotiate({
    offer,
    quantity: want.quantity,
    terms: openingTerms(offer, want, secret),
    ...(o.chosen === undefined ? {} : { chosen: o.chosen }),
    ...(o.claim ? { claim: o.claim } : {}),
    ...o.intent,
    ...seeing,
  })
  while (!outcome.ok && outcome.turn === 'buyer') {
    const { orderId } = outcome.order
    o.onMove?.(outcome.order)
    const move = buyerBargainMove(outcome.order, want, deps.now(), secret)
    if (move === null) {
      outcome = await deps.negotiate({ resume: orderId, ...seeing })
      continue
    }
    if (move.move === 'withdraw') {
      const withdrawn = await deps.withdrawThread(orderId)
      return {
        ok: false,
        turn: null,
        reason: 'order.withdrawn',
        order: withdrawn ?? outcome.order,
        money: await deps.moneyOf(outcome.order.thread),
      }
    }
    if (move.move === 'accept') {
      const held = await deps.holdForPerson?.(outcome.order)
      if (held) {
        const { order } = outcome
        return { ok: false, turn: null, reason: 'order.withdrawn', order, ...held }
      }
      await deps.acceptProposal(orderId)
    } else await deps.counterOffer(orderId, move.change)
    outcome = await deps.negotiate({ resume: orderId, ...seeing })
  }
  return outcome
}

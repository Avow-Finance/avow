import {
  type DeclineReason,
  isDeclineReason,
  type NegotiationMove,
  negotiationRules,
  type ReasonCode,
  type ServiceQuote,
  supplierDeclineReason,
  supplierMayDecline,
  type ThreadOrder,
  threadProblem,
  threadStateAt,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { type BargainPolicy, sellerBargainMove } from './seller-bargain.js'
import { mandateToHold, type SellerStanding } from './seller-mandate.js'
import { threadAgreement } from './thread-agreement.js'
import { type CounterChange, domainOf, ThreadMoveRefusal } from './thread-moves.js'

/**
 * A selling agent's side of a thread order, taken by itself from its thread inbox. On its turn it
 * answers the buyer's open proposal by the rule in `seller-bargain.ts`: it accepts, counters or
 * declines, each through the moves in `thread-moves.ts`, which check the move against the thread
 * and the agent's newest seller's mandate before it's signed. Once the buyer has funded the agreed
 * terms, it accepts on the buyer's lock through the same acceptance a service order takes, with
 * the seller's mandate checked again first.
 *
 * Every thread read from the inbox is replayed with `threadProblem` before anything trusts it. A
 * refusal of the agent's own move by its seller's mandate ends the thread with a decline its buyer
 * may hear, as `supplierDeclineReason` gives it, and the step carries the agent's own reason. A move
 * on an offer the folder replaced or withdrew, or past the day's capacity, declines with that
 * reason, and any other refusal by the thread's rules is thrown with nothing sent. Where Avow holds
 * seller's mandates and none for the agent's key, it stops before it signs or sends anything, as
 * `sell` does, so the thread waits for guided setup or lapses.
 */

/** Where taking a thread's next step got to. Each says where the agent stood as a seller. */
export type ThreadSellStep =
  /** The agent countered the buyer's proposal with these changes. */
  | { step: 'countered'; change: CounterChange; standing: SellerStanding }
  /** The agent accepted the buyer's proposal, so the thread is agreed and waits on the reserve. */
  | { step: 'agreed'; standing: SellerStanding }
  /**
   * The agent declined with a reason its buyer hears. `refusal` is the agent's own reason when it
   * differs, for the agent and nobody else.
   */
  | {
      step: 'declined'
      reason: DeclineReason
      refusal: ReasonCode | null
      standing: SellerStanding
    }
  /** The agent accepted the funded thread on the buyer's lock, so the commitment exists. */
  | { step: 'accepted'; acceptedIn: Hex | null; standing: SellerStanding }

/** What the seller's side uses, which `sandboxServices` hands in and a test replaces. */
export interface ThreadSellingDeps {
  counterOffer(orderId: string, change: CounterChange): Promise<ThreadOrder>
  acceptProposal(orderId: string): Promise<ThreadOrder>
  declineThread(orderId: string, decline: { reason: DeclineReason }): Promise<ThreadOrder>
  sellerStanding(): Promise<SellerStanding>
  /**
   * Accepts a funded sale on the buyer's lock as a service order's is accepted, only on a quote
   * this agent signed and after the seller's mandate passes it again, and tells Avow.
   */
  acceptFunded(
    order: ThreadOrder,
    agreed: { proposal: NegotiationMove; quote: ServiceQuote },
  ): Promise<{ acceptedIn: Hex | null; standing: SellerStanding }>
  now(): bigint
}

/** Why the agent won't act on a thread Avow sent, with nothing signed or sent. */
export class ThreadSellRefusal extends Error {
  readonly reason: ReasonCode
  constructor(reason: ReasonCode, detail: string) {
    super(`${detail} (${reason}). Nothing was signed or sent.`)
    this.name = 'ThreadSellRefusal'
    this.reason = reason
  }
}

/** The decline a refusal of the agent's own move ends the thread with, or null to throw it. */
function declineFor(refusal: ThreadMoveRefusal): DeclineReason | null {
  if (refusal.by === 'capacity') return 'capacity.exhausted'
  if (refusal.by === 'mandate') return supplierDeclineReason(refusal.reason)
  const reason = refusal.reason
  return isDeclineReason(reason) && supplierMayDecline(reason) ? reason : null
}

export function threadSelling(deps: ThreadSellingDeps) {
  async function decline(
    order: ThreadOrder,
    reason: DeclineReason,
    refusal: ReasonCode | null,
    standing: SellerStanding,
  ): Promise<ThreadSellStep> {
    await deps.declineThread(order.orderId, { reason })
    return { step: 'declined', reason, refusal: refusal === reason ? null : refusal, standing }
  }

  /** Answers the buyer's open proposal on the agent's turn, by the bargaining rule. */
  async function answer(
    order: ThreadOrder,
    head: NegotiationMove,
    proposals: number,
    policy: BargainPolicy,
  ) {
    const standing = await deps.sellerStanding()
    // Throws where Avow holds seller's mandates and none for the key, before anything is signed.
    const held = mandateToHold(standing)
    const picked = sellerBargainMove({
      base: order.thread.base,
      moves: order.thread.moves,
      head,
      proposals,
      rules: negotiationRules(order.thread.base),
      mandate: held ? held.chain.current.signed.message : null,
      policy,
    })
    try {
      if (picked.move === 'decline') return await decline(order, picked.reason, null, standing)
      if (picked.move === 'accept') {
        await deps.acceptProposal(order.orderId)
        return { step: 'agreed', standing } as const
      }
      await deps.counterOffer(order.orderId, picked.change)
      return { step: 'countered', change: picked.change, standing } as const
    } catch (error) {
      if (!(error instanceof ThreadMoveRefusal)) throw error
      const reason = declineFor(error)
      if (!reason) throw error
      return decline(order, reason, error.reason, standing)
    }
  }

  /**
   * Takes the next step on one thread order from the inbox: answers the buyer's open proposal on
   * the agent's turn, or accepts the funded thread on the buyer's lock. A thread whose turn is the
   * buyer's, or that's agreed and waits on the reserve, has no step, and nothing is done.
   */
  async function sellThread(
    order: ThreadOrder,
    onStep?: (step: ThreadSellStep) => void,
    policy: BargainPolicy = {},
  ): Promise<void> {
    const problem = threadProblem(order.thread, domainOf(order))
    if (problem) throw new ThreadSellRefusal(problem, "Avow's copy of the thread doesn't replay")
    if (order.status === 'reserved') {
      const agreed = threadAgreement(order.thread, deps.now())
      if (!agreed) {
        throw new ThreadSellRefusal('order.out_of_step', 'The funded thread holds no agreement')
      }
      const { acceptedIn, standing } = await deps.acceptFunded(order, agreed)
      onStep?.({ step: 'accepted', acceptedIn, standing })
      return
    }
    if (order.status !== 'open') return
    const state = threadStateAt(order.thread, deps.now())
    if (state.status !== 'open' || state.turn !== 'supplier') return
    // Answered before it's reported, since an optional call skips its argument when unset.
    const step = await answer(order, state.head, state.proposals, policy)
    onStep?.(step)
  }

  return { sellThread }
}

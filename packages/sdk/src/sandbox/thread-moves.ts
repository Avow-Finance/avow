import {
  type AvowDomain,
  DECLINE_RULES,
  type DeclineReason,
  moveDigest,
  moveProblem,
  type NegotiationMove,
  type NegotiationThread,
  proposedVersion,
  publishedOffer,
  type ReasonCode,
  SANDBOX_PATHS,
  type ServiceOfferVersion,
  type SignedMove,
  THREAD_MOVE_SECONDS,
  THREAD_SECONDS,
  type ThreadOrder,
  type ThreadQuote,
  threadStateAt,
} from '@avow-finance/spec'
import { type Hex, zeroHash } from 'viem'
import type { AgentKey } from '../agent.js'
import { quoteService } from '../service/quote.js'
import type { ServicePreflight } from './agent.js'
import { SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import type { ReadThread } from './services.js'

/**
 * A side's own moves in a thread order: a counter-offer, an acceptance of the open proposal, and a
 * decline. Each move is built from the thread as Avow holds it, replayed with the spec's
 * `threadProblem` first, and is checked before anything is signed:
 *
 * - by `moveProblem`, so it fits the thread, the offer's open terms, its lead time band, the
 *   listed price as the most a buyer is asked and the thread's rounds and time;
 * - and against its own side's mandate. The buyer's agent runs the mandate check Avow runs on the
 *   terms the move agrees to, and the seller's agent runs `sellerMoveCheck` through its own
 *   seller's mandate when one is in force, which also refuses a move on a term that mandate
 *   doesn't let it move.
 *
 * Each side signs its own moves, the buyer with its agent key and the supplier with its signing
 * key, and a supplier's counter-offer or acceptance brings its agreement to the terms it builds.
 * Avow's mailbox takes a move only once its own copy of the thread takes it, and no offer it holds
 * opens a term to bargaining yet, so it refuses a counter-offer today and says why.
 */

/** What a counter-offer changes about the proposal it answers. Anything left out stays as it was. */
export interface CounterChange {
  unitPrice?: bigint
  quantity?: number
  leadTime?: bigint
}

/** Why the agent's own side made no move, and the code that names it. */
export class ThreadMoveRefusal extends Error {
  readonly reason: ReasonCode
  /** Which check refused: the thread's rules, this side's own mandate, or the offer's capacity. */
  readonly by: 'thread' | 'mandate' | 'capacity'
  constructor(reason: ReasonCode, by: 'thread' | 'mandate' | 'capacity', detail: string) {
    super(`${detail} (${reason}). Nothing was signed or sent.`)
    this.name = 'ThreadMoveRefusal'
    this.reason = reason
    this.by = by
  }
}

/** What the agent's moves use, which `sandboxServices` hands in and a test replaces. */
export interface ThreadMoveDeps {
  businessId: string
  readThread(orderId: string): Promise<ReadThread>
  /** Avow's answer to a move, which carries the thread order as Avow then holds it. */
  sendAsBuyer(orderId: string, move: SignedMove): Promise<ThreadOrder>
  sendAsSupplier(orderId: string, move: SignedMove): Promise<ThreadOrder>
  agentKey: Pick<AgentKey, 'sign'>
  /** The supplier's side, which throws when the agent was connected without `--sell`. */
  supplier(): {
    signing: { address: Hex; sign(p: { hash: Hex }): Promise<Hex> }
    profile: Parameters<typeof quoteService>[0]['supplier']
  }
  settlement: Parameters<typeof quoteService>[0]['settlement']
  /** The offer versions this business published, which a supplier's moves have to be about. */
  published(): Promise<readonly ServiceOfferVersion[]>
  /**
   * Whether the buyer's mandate lets its agent stand behind units of an offer version built at a
   * moment, as `checkOrder` answers it.
   */
  checkBuyer(o: {
    offer: ServiceOfferVersion
    quantity: number
    builtAt: bigint
  }): Promise<ServicePreflight>
  sellerStanding(): Promise<SellerStanding>
  /**
   * Holds a supplier's move to its seller's mandate, or throws its refusal, and takes the sale's
   * place in its item's capacity for the day, as a quote does. It answers when the soonest place
   * frees when every one is taken, and null once the place is held.
   */
  holdSale(
    standing: SellerStanding,
    sale: {
      orderId: string
      thread: NegotiationThread
      proposal: NegotiationMove
      buyer: string
      signingKey: Hex
    },
  ): Promise<bigint | null>
  /** Keeps the terms hash of an agreement the supplier signed for the thread order. */
  signedTerms(orderId: string, termsHash: Hex): Promise<void>
  now(): bigint
}

const ZERO = zeroHash
const quiet = { termsHash: ZERO, reason: '', retryAt: 0n, available: 0, currentOffer: ZERO }

/** The domain every move in a thread signs under: the chain and the buyer's lock. */
const domainOf = (order: ThreadOrder): AvowDomain => ({
  chainId: order.buyer.chainId,
  verifyingContract: order.buyer.lock,
})

export function threadMoves(deps: ThreadMoveDeps) {
  /** The thread order, replayed, open, with its turn on `side`, or the refusal that says why not. */
  async function openFor(orderId: string) {
    const { order, problem } = await deps.readThread(orderId)
    if (problem) {
      throw new ThreadMoveRefusal(problem, 'thread', "Avow's copy of the thread doesn't replay")
    }
    const side = order.buyer.businessId === deps.businessId ? 'buyer' : 'supplier'
    const now = deps.now()
    const state = threadStateAt(order.thread, now)
    return { order, side, now, state } as const
  }

  /** The next move's place in the chain, after the move the thread ends with. */
  function placeOf(order: ThreadOrder) {
    const { moves } = order.thread
    const first = moves[0]?.move
    const last = moves.at(-1)?.move
    if (!first || !last) throw new Error('A thread order opens with a proposal')
    return {
      thread: first.thread,
      commitmentId: first.commitmentId,
      baseOffer: first.baseOffer,
      seq: moves.length,
      previous: moveDigest(last, domainOf(order)),
      first,
    }
  }

  /** Refuses a move the thread's rules don't take, before anything is signed. */
  function holdToThread(order: ThreadOrder, move: NegotiationMove, now: bigint) {
    const problem = moveProblem(order.thread, move, domainOf(order), now)
    if (problem) throw new ThreadMoveRefusal(problem, 'thread', "The thread doesn't take this move")
  }

  /** Refuses terms the agent's own side's mandate doesn't let it stand behind. */
  async function holdToOwnMandate(
    order: ThreadOrder,
    side: 'buyer' | 'supplier',
    proposal: NegotiationMove,
  ) {
    if (side === 'buyer') {
      // TODO: once the buyer's mandate holds a price limit, this check reads it too, as Avow's
      // reserve check will, so a move past it is refused before it's signed.
      const checked = await deps.checkBuyer({
        offer: proposedVersion(order.thread.base, proposal),
        quantity: proposal.quantity,
        builtAt: proposal.builtAt,
      })
      if (!checked.passes) {
        throw new ThreadMoveRefusal(
          checked.code,
          'mandate',
          "The buyer's mandate doesn't let this agent agree to these terms",
        )
      }
      return
    }
    const standing = await deps.sellerStanding()
    const { signing } = deps.supplier()
    let full: bigint | null
    try {
      full = await deps.holdSale(standing, {
        orderId: order.orderId,
        thread: order.thread,
        proposal,
        buyer: order.buyer.businessId,
        signingKey: signing.address,
      })
    } catch (error) {
      if (!(error instanceof SellerMandateRefusal)) throw error
      throw new ThreadMoveRefusal(
        error.reason,
        'mandate',
        "The seller's mandate doesn't let this agent agree to these terms",
      )
    }
    if (full !== null) {
      throw new ThreadMoveRefusal(
        'capacity.exhausted',
        'capacity',
        `The offer's places for the day are taken until ${full}, so decline with capacity.exhausted`,
      )
    }
    return standing
  }

  /** A supplier's agreement to the terms a proposal builds, for its counter-offer or acceptance. */
  async function quoteFor(
    order: ThreadOrder,
    proposal: NegotiationMove,
    standing: SellerStanding | undefined,
  ): Promise<{ quote: ThreadQuote; termsHash: Hex }> {
    const { signing, profile } = deps.supplier()
    const quoted = await quoteService({
      order: {
        offer: proposedVersion(order.thread.base, proposal),
        quantity: proposal.quantity,
        builtAt: proposal.builtAt,
        commitmentId: proposal.commitmentId,
      },
      buyer: order.buyer,
      supplier: profile,
      signingKey: { address: signing.address, signDigest: (hash) => signing.sign({ hash }) },
      settlement: deps.settlement,
      // The agreement stands as long as the move it travels with, and no longer.
      expiry: proposal.expiry,
      sellerMandate: standing?.inForce ? standing.chain.current.hash : null,
    })
    return {
      quote: {
        salt: quoted.salt,
        agreement: quoted.agreement,
        supplierSignature: quoted.supplierSignature,
      },
      termsHash: quoted.agreement.termsHash,
    }
  }

  /**
   * A supplier's moves are about an offer this business published, and no other. A version it
   * replaced is refused as `offer.superseded`, and any other as `offer.withdrawn`, the reason its
   * decline then gives.
   */
  async function holdToPublished(order: ThreadOrder) {
    const published = await deps.published()
    if (publishedOffer({ offer: order.thread.base }, published)) return
    const replaced = published.some((v) => v.item.name === order.thread.base.item.name)
    throw new ThreadMoveRefusal(
      replaced ? 'offer.superseded' : 'offer.withdrawn',
      'thread',
      replaced
        ? 'The thread is about a version of the offer this business replaced'
        : "The thread is about an offer this business doesn't publish",
    )
  }

  /** Signs a move with its side's key and sends it, with what travels beside it. */
  async function send(
    order: ThreadOrder,
    side: 'buyer' | 'supplier',
    move: NegotiationMove,
    quote: ThreadQuote | null,
  ): Promise<ThreadOrder> {
    const hash = moveDigest(move, domainOf(order))
    if (side === 'buyer') {
      const signature = await deps.agentKey.sign({ hash, raw: true })
      return deps.sendAsBuyer(order.orderId, { move, signature, quote: null, current: null })
    }
    const signature = await deps.supplier().signing.sign({ hash })
    return deps.sendAsSupplier(order.orderId, { move, signature, quote, current: null })
  }

  /**
   * Answers the open proposal with a counter-offer that changes the terms given, on the agent's
   * turn. It stands for `THREAD_MOVE_SECONDS`, never past the thread's own end.
   */
  async function counterOffer(orderId: string, change: CounterChange): Promise<ThreadOrder> {
    const { order, side, now, state } = await openFor(orderId)
    if (state.status !== 'open' || state.turn !== side) {
      throw new ThreadMoveRefusal('order.out_of_step', 'thread', "It isn't this agent's turn")
    }
    const place = placeOf(order)
    const { head } = state
    let move: NegotiationMove = {
      ...quiet,
      thread: place.thread,
      commitmentId: place.commitmentId,
      baseOffer: place.baseOffer,
      seq: place.seq,
      previous: place.previous,
      side,
      kind: 'counter',
      quantity: change.quantity ?? head.quantity,
      unitPrice: change.unitPrice ?? head.unitPrice,
      leadTime: change.leadTime ?? head.leadTime,
      builtAt: now,
      expiry: earliest(now + THREAD_MOVE_SECONDS, place.first.builtAt + THREAD_SECONDS),
    }
    if (side === 'supplier') await holdToPublished(order)
    // The thread's rules are checked on a stand-in hash, since the supplier's hash comes from
    // the agreement it signs only once the move is known to fit.
    holdToThread(order, side === 'supplier' ? { ...move, termsHash: placeholder } : move, now)
    const standing = await holdToOwnMandate(order, side, move)
    let quote: ThreadQuote | null = null
    if (side === 'supplier') {
      const agreed = await quoteFor(order, move, standing)
      quote = agreed.quote
      move = { ...move, termsHash: agreed.termsHash }
      await deps.signedTerms(order.orderId, agreed.termsHash)
    }
    return send(order, side, move, quote)
  }

  /**
   * Accepts the open proposal, on the agent's turn, as it stands. The buyer accepts a supplier's
   * proposal with the hash its agreement states. The supplier accepts the buyer's with its own
   * agreement to the terms.
   */
  async function acceptProposal(orderId: string): Promise<ThreadOrder> {
    const { order, side, now, state } = await openFor(orderId)
    if (state.status !== 'open' || state.turn !== side) {
      throw new ThreadMoveRefusal('order.out_of_step', 'thread', "It isn't this agent's turn")
    }
    const place = placeOf(order)
    const { head } = state
    const base = {
      ...quiet,
      thread: place.thread,
      commitmentId: place.commitmentId,
      baseOffer: place.baseOffer,
      seq: place.seq,
      previous: place.previous,
      side,
      kind: 'accept' as const,
      quantity: head.quantity,
      unitPrice: head.unitPrice,
      leadTime: head.leadTime,
      builtAt: head.builtAt,
    }
    if (side === 'buyer') {
      // The buyer's acceptance gives the buyer no longer to reserve than the supplier's proposal.
      const move: NegotiationMove = {
        ...base,
        termsHash: head.termsHash,
        expiry: earliest(now + THREAD_MOVE_SECONDS, head.expiry),
      }
      holdToThread(order, move, now)
      await holdToOwnMandate(order, side, move)
      return send(order, side, move, null)
    }
    await holdToPublished(order)
    let move: NegotiationMove = {
      ...base,
      termsHash: placeholder,
      expiry: earliest(now + THREAD_MOVE_SECONDS, place.first.builtAt + THREAD_SECONDS),
    }
    holdToThread(order, move, now)
    const standing = await holdToOwnMandate(order, side, move)
    const agreed = await quoteFor(order, move, standing)
    move = { ...move, termsHash: agreed.termsHash }
    await deps.signedTerms(order.orderId, agreed.termsHash)
    return send(order, side, move, agreed.quote)
  }

  /**
   * Ends the thread with a decline. The supplier gives a reason its buyer may hear, and the
   * buyer's decline withdraws its order as `order.withdrawn`.
   */
  async function declineThread(
    orderId: string,
    decline: { reason: DeclineReason; retryAt?: bigint; available?: number } | null,
  ): Promise<ThreadOrder> {
    const { order, side, now } = await openFor(orderId)
    const place = placeOf(order)
    const reason: DeclineReason | undefined = side === 'buyer' ? 'order.withdrawn' : decline?.reason
    if (!reason || !(reason in DECLINE_RULES)) {
      throw new ThreadMoveRefusal('message.invalid', 'thread', 'Give a reason the buyer may hear')
    }
    const move: NegotiationMove = {
      ...quiet,
      thread: place.thread,
      commitmentId: place.commitmentId,
      baseOffer: place.baseOffer,
      seq: place.seq,
      previous: place.previous,
      side,
      kind: 'decline',
      quantity: 0,
      unitPrice: 0n,
      leadTime: 0n,
      builtAt: 0n,
      expiry: 0n,
      reason,
      retryAt: side === 'supplier' ? (decline?.retryAt ?? 0n) : 0n,
      available: side === 'supplier' ? (decline?.available ?? 0) : 0,
    }
    holdToThread(order, move, now)
    return send(order, side, move, null)
  }

  return { counterOffer, acceptProposal, declineThread }
}

/** A hash that stands in for a supplier's own until it signs its agreement, never sent. */
const placeholder: Hex = `0x${'11'.repeat(32)}`

const earliest = (a: bigint, b: bigint) => (a < b ? a : b)

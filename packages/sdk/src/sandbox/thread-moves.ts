import {
  type AvowDomain,
  DECLINE_RULES,
  type DeclineReason,
  moveDigest,
  moveProblem,
  type NegotiationMove,
  type NegotiationThread,
  offerVersionId,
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
import { AvowApiError } from '../http.js'
import { quoteService } from '../service/quote.js'
import type { ServicePreflight } from './agent.js'
import {
  namedMandateOf,
  SELLER_MANDATE_MISSING_WORDS,
  SellerMandateRefusal,
  type SellerStanding,
} from './seller-mandate.js'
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
 * Avow's mailbox takes a move only once its own copy of the thread takes it, and opens a term to
 * bargaining only where the offer and the seller's newest mandate both open it, so it refuses a
 * counter-offer on any other term and says why.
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
   * Whether the thread is the order an award lets through on an auction this business posted, on
   * the clearing version of an offer it still publishes, while that award stands, or once it went
   * ahead on a thread this business already moved on. A
   * supplier's moves may be about that version too, which it never published by itself.
   */
  awarded(order: ThreadOrder): Promise<boolean>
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
   * place in its item's capacity for the day, as a quote does. A later move in the same thread
   * replaces the place the order holds. It answers when the soonest place frees when every one is
   * taken, or, once the place is held, how to put back what the order held before, for a move that
   * never reaches Avow.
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
  ): Promise<{ full: bigint } | { undo(): Promise<void> }>
  /**
   * The same two checks as `holdSale`, the seller's mandate and the item's capacity for the day,
   * for a move that's only being checked. It reads the folder in the store's turn and writes
   * nothing, so it takes no place: it throws the mandate's refusal, and answers with when the
   * soonest place frees when every one is taken, or null when the move would have one.
   */
  checkSale(
    standing: SellerStanding,
    sale: Parameters<ThreadMoveDeps['holdSale']>[1],
  ): Promise<{ full: bigint } | null>
  /** Keeps the terms hash of an agreement the supplier signed for the thread order. */
  signedTerms(orderId: string, termsHash: Hex): Promise<void>
  /** Frees the place an order holds in its item's capacity, once the order can never be accepted. */
  freePlace(orderId: string): Promise<void>
  now(): bigint
}

const ZERO = zeroHash
const quiet = { termsHash: ZERO, reason: '', retryAt: 0n, available: 0, currentOffer: ZERO }

/** The domain every move in a thread signs under: the chain and the buyer's lock. */
export const domainOf = (order: Pick<ThreadOrder, 'buyer'>): AvowDomain => ({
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
    /** Whether the move goes out, so a supplier's takes its place, or is only being checked. */
    sending: boolean,
  ): Promise<{ standing: SellerStanding; undo(): Promise<void> } | undefined> {
    if (side === 'buyer') {
      // TODO: once the buyer's mandate holds a unit-price limit, this check reads it too, as Avow's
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
    const sale = {
      orderId: order.orderId,
      thread: order.thread,
      proposal,
      buyer: order.buyer.businessId,
      signingKey: signing.address,
    }
    let held: Awaited<ReturnType<ThreadMoveDeps['holdSale']>> | null
    try {
      // A move that's only checked reads the same limits and takes no place in the folder.
      held = sending ? await deps.holdSale(standing, sale) : await deps.checkSale(standing, sale)
    } catch (error) {
      if (!(error instanceof SellerMandateRefusal)) throw error
      throw new ThreadMoveRefusal(
        error.reason,
        'mandate',
        error.of === 'missing'
          ? SELLER_MANDATE_MISSING_WORDS
          : "The seller's mandate doesn't let this agent agree to these terms",
      )
    }
    if (held && 'full' in held) {
      throw new ThreadMoveRefusal(
        'capacity.exhausted',
        'capacity',
        `The offer's places for the day are taken until ${held.full}, so this agent can't agree to more now`,
      )
    }
    return held ? { standing, undo: held.undo } : undefined
  }

  /**
   * Signs a supplier's agreement to the terms `move` builds and sends the move with it. When the
   * move never reaches Avow, or Avow refuses it outright, the place it took is put back as it was.
   * A move Avow may still have recorded keeps its place and the agreement's hash.
   */
  async function sendAsSupplier(
    order: ThreadOrder,
    move: NegotiationMove,
    held: { standing: SellerStanding; undo(): Promise<void> },
  ): Promise<ThreadOrder> {
    let agreed: Awaited<ReturnType<typeof quoteFor>>
    try {
      agreed = await quoteFor(order, move, held.standing)
    } catch (error) {
      await held.undo()
      throw error
    }
    const signed = { ...move, termsHash: agreed.termsHash }
    await deps.signedTerms(order.orderId, agreed.termsHash)
    try {
      return await send(order, 'supplier', signed, agreed.quote, null)
    } catch (error) {
      if (error instanceof AvowApiError && error.definite) await held.undo()
      throw error
    }
  }

  /** A supplier's agreement to the terms a proposal builds, for its counter-offer or acceptance. */
  async function quoteFor(
    order: ThreadOrder,
    proposal: NegotiationMove,
    standing: SellerStanding,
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
      sellerMandate: namedMandateOf(standing),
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
   * A supplier's moves are about an offer this business published, or the clearing version an
   * award of its own auction lets through, and no other. A version it replaced is refused as
   * `offer.superseded`, and any other as `offer.withdrawn`, the reason its decline then gives.
   */
  async function holdToPublished(order: ThreadOrder) {
    const published = await deps.published()
    if (publishedOffer({ offer: order.thread.base }, published)) return
    if (await deps.awarded(order)) return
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
    current: ServiceOfferVersion | null,
  ): Promise<ThreadOrder> {
    const hash = moveDigest(move, domainOf(order))
    if (side === 'buyer') {
      const signature = await deps.agentKey.sign({ hash, raw: true })
      return deps.sendAsBuyer(order.orderId, { move, signature, quote: null, current: null })
    }
    const signature = await deps.supplier().signing.sign({ hash })
    return deps.sendAsSupplier(order.orderId, { move, signature, quote, current })
  }

  /**
   * A move built on the agent's turn and held to every check. `held` is the place a supplier's
   * move took in its folder, which only a move that's going out takes.
   */
  interface Prepared {
    order: ThreadOrder
    side: 'buyer' | 'supplier'
    move: NegotiationMove
    held: { standing: SellerStanding; undo(): Promise<void> } | undefined
  }

  /**
   * A counter-offer that changes the terms given, built on the agent's turn and held to the
   * thread's rules and its own side's mandate, with nothing signed or sent. It stands for
   * `THREAD_MOVE_SECONDS`, never past the thread's own end. A supplier's takes its place in the
   * folder only when `sending`.
   */
  async function preparedCounter(
    orderId: string,
    change: CounterChange,
    sending: boolean,
  ): Promise<Prepared> {
    const { order, side, now, state } = await openFor(orderId)
    if (state.status !== 'open' || state.turn !== side) {
      throw new ThreadMoveRefusal('order.out_of_step', 'thread', "It isn't this agent's turn")
    }
    const place = placeOf(order)
    const { head } = state
    const move: NegotiationMove = {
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
    return { order, side, move, held: await holdToOwnMandate(order, side, move, sending) }
  }

  /**
   * An acceptance of the open proposal as it stands, built on the agent's turn and held to the
   * thread's rules and its own side's mandate, with nothing signed or sent. The buyer accepts a
   * supplier's proposal with the hash its agreement states. The supplier accepts the buyer's with
   * its own agreement to the terms, so its move carries a stand-in hash until it signs one.
   */
  async function preparedAcceptance(orderId: string, sending: boolean): Promise<Prepared> {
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
      return { order, side, move, held: await holdToOwnMandate(order, side, move, sending) }
    }
    await holdToPublished(order)
    const move: NegotiationMove = {
      ...base,
      termsHash: placeholder,
      expiry: earliest(now + THREAD_MOVE_SECONDS, place.first.builtAt + THREAD_SECONDS),
    }
    holdToThread(order, move, now)
    const held = await holdToOwnMandate(order, side, move, sending)
    if (sending && !held) throw new Error("A supplier's move is held to its own side")
    return { order, side, move, held }
  }

  /**
   * Signs a move that passed every check and sends it, as its side sends one. A supplier's move
   * signs an agreement, so it goes out only with its place held, whatever prepared it.
   */
  async function sendPrepared({ order, side, move, held }: Prepared): Promise<ThreadOrder> {
    if (held) return sendAsSupplier(order, move, held)
    if (side !== 'buyer') {
      throw new Error("A supplier's move is signed only once its place is held, and none was.")
    }
    return send(order, side, move, null, null)
  }

  /** Answers the open proposal with a counter-offer that changes the terms given. */
  const counterOffer = async (orderId: string, change: CounterChange): Promise<ThreadOrder> =>
    sendPrepared(await preparedCounter(orderId, change, true))

  /** Accepts the open proposal, on the agent's turn, as it stands. */
  const acceptProposal = async (orderId: string): Promise<ThreadOrder> =>
    sendPrepared(await preparedAcceptance(orderId, true))

  /**
   * The counter-offer `counterOffer` would sign, after every check it runs, with nothing signed,
   * sent or written to the folder. A supplier's is held to its mandate and its item's capacity as
   * the folder stands, and takes no place. A refusal is the `ThreadMoveRefusal` the move itself
   * would meet.
   */
  const checkCounterOffer = async (orderId: string, change: CounterChange) =>
    (await preparedCounter(orderId, change, false)).move

  /** The acceptance `acceptProposal` would sign, after the same checks, with nothing written. */
  const checkAcceptance = async (orderId: string) => (await preparedAcceptance(orderId, false)).move

  /**
   * Ends the thread with a decline. The supplier gives a reason its buyer may hear, and the
   * buyer's decline withdraws its order as `order.withdrawn`. A supplier's `offer.superseded`
   * names the version this business publishes now for the thread's item, whole, as a plain
   * order's decline does. Once Avow takes the decline, the order frees any place it held in this
   * agent's folder, since it can never be accepted.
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
    const current = reason === 'offer.superseded' ? await replacing(order) : null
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
      currentOffer: current ? offerVersionId(current) : ZERO,
    }
    holdToThread(order, move, now)
    const declined = await send(order, side, move, null, current)
    await deps.freePlace(order.orderId)
    return declined
  }

  /**
   * The version this business publishes now for the thread's item, which a decline for a replaced
   * offer names, or the refusal that says there is none.
   */
  async function replacing(order: ThreadOrder): Promise<ServiceOfferVersion> {
    const base = order.thread.base
    const baseId = offerVersionId(base)
    const current = (await deps.published()).find(
      (v) => v.item.name === base.item.name && offerVersionId(v) !== baseId,
    )
    if (!current) {
      throw new ThreadMoveRefusal(
        'message.invalid',
        'thread',
        "This business publishes no version that replaced the thread's offer, so it can't decline it as offer.superseded",
      )
    }
    return current
  }

  return { counterOffer, acceptProposal, checkCounterOffer, checkAcceptance, declineThread }
}

/** A hash that stands in for a supplier's own until it signs its agreement, never sent. */
const placeholder: Hex = `0x${'11'.repeat(32)}`

const earliest = (a: bigint, b: bigint) => (a < b ? a : b)

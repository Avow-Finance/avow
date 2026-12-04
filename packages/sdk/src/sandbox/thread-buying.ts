import {
  type AvowDomain,
  agreedQuote,
  canonicalJson,
  type DeclineReason,
  isOrderId,
  moveDigest,
  moveProblem,
  type NegotiationMove,
  offerVersionId,
  openingProposal,
  parseThreadOrderRequest,
  proposedVersion,
  type ReasonCode,
  type ServiceOfferVersion,
  type ServiceQuote,
  type ServiceSettlement,
  serviceQuoteProblem,
  THREAD_MOVE_SECONDS,
  type ThreadOrder,
  type ThreadOrderRequest,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import { type Hex, toHex } from 'viem'
import type { AgentKey } from '../agent.js'
import { AvowApiError } from '../http.js'
import type { ServicePreflight } from './agent.js'
import { pause } from './connect.js'
import type { ReadThread } from './services.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'
import { ThreadMoveRefusal } from './thread-moves.js'

/**
 * A buyer's agent opening a thread order and seeing it through. The agent proposes terms on a
 * supplier's offer, within what the offer opens to bargaining and its own mandate, and signs the
 * proposal only once both hold it. It then waits on the supplier's moves. A counter-offer leaves
 * the next move to the agent, which counters, accepts or withdraws with the moves in
 * `thread-moves.ts`. Once the thread is agreed, the agent funds it as it funds a service order's
 * quote: it builds the agreed terms itself, checks the supplier's agreement against them, commits
 * under its mandate, tells the mailbox, and waits for the supplier to accept on the lock.
 *
 * An agreed thread is no commitment. Nothing is reserved until the agent's lock takes the reserve,
 * and the commitment exists only once the supplier's acceptance is on that lock.
 *
 * The folder keeps the request of every thread its agent opened, under `threads`, so the opening
 * is sent again unchanged after a failure and a thread is carried on after a restart. A thread
 * read from Avow is trusted only once it replays with `threadProblem` and opens with the very
 * proposal this agent signed.
 */

/** What a buyer proposes beside the quantity. Anything left out is the offer's own. */
export interface ProposedTerms {
  unitPrice?: bigint
  leadTime?: bigint
}

/** Where seeing a thread through got to, in order. */
export type ThreadBuyStep =
  | { step: 'opened'; order: ThreadOrder }
  | { step: 'agreed'; order: ThreadOrder }
  | { step: 'reserved'; fundedIn: Hex | null }
  | { step: 'accepted'; acceptedIn: Hex | null }

/** How seeing a thread through ended, for now or for good. */
export type ThreadBuyOutcome =
  /** The supplier accepted on the lock, so the commitment exists. */
  | { ok: true; order: ThreadOrder }
  /** The supplier countered, and the next move is the agent's: counter, accept or withdraw. */
  | { ok: false; turn: 'buyer'; order: ThreadOrder }
  /**
   * The thread ended with nothing reserved, or the reserve went back when the supplier didn't
   * accept in time, or a check refused what Avow sent, each with its reason code.
   */
  | {
      ok: false
      turn: null
      reason: ReasonCode | 'order.expired' | 'acceptance.missed'
      order: ThreadOrder
    }

/** What the buyer's side uses, which `sandboxServices` hands in and a test replaces. */
export interface ThreadBuyingDeps {
  businessId: string
  store: SandboxStore
  /** The chain and the agent's own lock, which every move in its threads signs under. */
  domain: AvowDomain
  settlement: ServiceSettlement
  agentKey: Pick<AgentKey, 'sign'>
  /** Sends the opening request with the agent's key, and answers with Avow's thread order. */
  open(request: ThreadOrderRequest): Promise<ThreadOrder>
  readThread(orderId: string): Promise<ReadThread>
  /** Whether the agent's mandate lets it stand behind units of an offer built at a moment. */
  checkBuyer(o: {
    offer: ServiceOfferVersion
    quantity: number
    builtAt: bigint
  }): Promise<ServicePreflight>
  /** Whether the agent's lock already holds a reserve for the commitment. */
  held(commitmentId: Hex): Promise<boolean>
  /**
   * Commits to the supplier's quote under the agent's mandate and funds the reserve, as a service
   * order's quote is funded, and answers with the funding transaction or the refusal.
   */
  commit(
    quote: ServiceQuote,
    supplier: string,
  ): Promise<{ ok: true; fundedIn: Hex | null } | { ok: false; reason: ReasonCode }>
  /** Adds the commitment to the ones this agent made, once. */
  record(commitmentId: Hex, supplier: string, quote: ServiceQuote): Promise<void>
  /** Tells the mailbox the reserve landed, and answers with the thread order Avow then holds. */
  reportReserved(orderId: string, fundedIn: Hex | null, signal?: AbortSignal): Promise<ThreadOrder>
  now(): bigint
}

const random = (bytes: number): Hex => toHex(crypto.getRandomValues(new Uint8Array(bytes)))
const same = (a: unknown, b: unknown) => canonicalJson(toWire(a)) === canonicalJson(toWire(b))

/** The thread orders this folder's agent opened, as the folder keeps them. */
async function keptThreads(store: SandboxStore): Promise<ThreadOrderRequest[]> {
  const text = await store.read('threads')
  if (!text) return []
  const json = readJson(text, 'threads')
  return (Array.isArray(json.threads) ? json.threads : []).flatMap((v: unknown) => {
    const request = isRecord(v) ? parseThreadOrderRequest(v) : null
    return request ? [request] : []
  })
}

const saveThreads = (store: SandboxStore, kept: readonly ThreadOrderRequest[]) =>
  write(store, 'threads', { threads: kept.map((r) => toWire(r)) })

export function threadBuying(deps: ThreadBuyingDeps) {
  const keep = (request: ThreadOrderRequest) =>
    inTurn(deps.store, async () => {
      const others = (await keptThreads(deps.store)).filter((r) => r.orderId !== request.orderId)
      await saveThreads(deps.store, [...others, request])
    })
  const forget = (orderId: string) =>
    inTurn(deps.store, async () =>
      saveThreads(
        deps.store,
        (await keptThreads(deps.store)).filter((r) => r.orderId !== orderId),
      ),
    )

  /**
   * Opens a thread order on an offer with the agent's first proposal: the quantity, and a unit
   * price and lead time that default to the offer's own. The proposal is checked against the
   * thread's rules, so it moves only terms the offer opens, keeps a moved lead time in its band and
   * asks no more than the listed price, and against the agent's mandate on the terms it builds.
   * Only then is it signed, kept in the folder and sent. A refusal is a `ThreadMoveRefusal`, and
   * nothing is signed or sent.
   */
  async function openThread(o: {
    offer: ServiceOfferVersion
    quantity: number
    terms?: ProposedTerms
  }): Promise<ThreadOrder> {
    const now = deps.now()
    const move: NegotiationMove = {
      ...openingProposal({
        thread: random(32),
        commitmentId: random(32),
        base: o.offer,
        quantity: o.quantity,
        builtAt: now,
        expiry: now + THREAD_MOVE_SECONDS,
      }),
      ...(o.terms?.unitPrice === undefined ? {} : { unitPrice: o.terms.unitPrice }),
      ...(o.terms?.leadTime === undefined ? {} : { leadTime: o.terms.leadTime }),
    }
    if (o.offer.supplier === deps.businessId) {
      throw new ThreadMoveRefusal(
        'order.supplier_mismatch',
        'thread',
        "A business can't open a thread on its own offer",
      )
    }
    const problem = moveProblem({ base: o.offer, moves: [] }, move, deps.domain, now)
    if (problem) {
      throw new ThreadMoveRefusal(problem, 'thread', "The offer doesn't take this proposal")
    }
    const checked = await deps.checkBuyer({
      offer: proposedVersion(o.offer, move),
      quantity: move.quantity,
      builtAt: move.builtAt,
    })
    if (!checked.passes) {
      throw new ThreadMoveRefusal(
        checked.code,
        'mandate',
        "The buyer's mandate doesn't let this agent propose these terms",
      )
    }
    const signature = await deps.agentKey.sign({ hash: moveDigest(move, deps.domain), raw: true })
    const request: ThreadOrderRequest = {
      orderId: random(16).slice(2),
      base: o.offer,
      proposal: { move, signature, quote: null, current: null },
    }
    // Kept before it's sent, so a send that ends with no answer is sent again unchanged.
    await keep(request)
    try {
      return await deps.open(request)
    } catch (error) {
      // A request Avow refused outright was never held, so there's nothing to carry on.
      if (!(error instanceof AvowApiError) || error.definite) await forget(request.orderId)
      throw error
    }
  }

  /** The thread orders this agent opened and hasn't seen end, oldest first. */
  const threads = () => keptThreads(deps.store)

  /**
   * The thread as Avow holds it, once it replays and opens with the very proposal this agent kept,
   * or the refusal that says why it can't be trusted.
   */
  async function trusted(mine: ThreadOrderRequest): Promise<ThreadOrder> {
    const { order, problem } = await deps.readThread(mine.orderId)
    if (problem) {
      throw new ThreadMoveRefusal(problem, 'thread', "Avow's copy of the thread doesn't replay")
    }
    const first = order.thread.moves[0]
    const ours =
      order.buyer.businessId === deps.businessId &&
      first !== undefined &&
      same(first, mine.proposal) &&
      offerVersionId(order.thread.base) === offerVersionId(mine.base)
    if (!ours) {
      throw new ThreadMoveRefusal(
        'message.invalid',
        'thread',
        "Avow's copy of the thread doesn't open with the proposal this agent signed",
      )
    }
    return order
  }

  /**
   * Funds an agreed thread as a service order's quote is funded. The terms are the ones the
   * accepted proposal builds from the base under the settlement this agent expects, and the
   * supplier's agreement has to carry their hash for this commitment, this business and the
   * mandate the thread names. The commitment is then made under the agent's mandate, which Avow
   * checks again before it approves the reserve. A reserve already on the lock is reported as it
   * is, and never funded twice.
   */
  async function fund(
    mine: ThreadOrderRequest,
    order: ThreadOrder,
    signal?: AbortSignal,
  ): Promise<{ order: ThreadOrder; fundedIn: Hex | null } | { reason: ReasonCode }> {
    const now = deps.now()
    const state = threadStateAt(order.thread, now)
    const quote = agreedQuote(order.thread, now)
    if (state.status !== 'agreed' || !quote) return { reason: 'order.out_of_step' }
    const { proposal } = state
    const commitmentId = mine.proposal.move.commitmentId
    const changed = serviceQuoteProblem(
      {
        offer: proposedVersion(mine.base, proposal),
        quantity: proposal.quantity,
        builtAt: proposal.builtAt,
        commitmentId,
        buyer: { businessId: deps.businessId, mandateHash: order.thread.buyer.mandateHash },
      },
      quote,
      deps.settlement,
    )
    if (changed) return { reason: changed }
    let fundedIn: Hex | null = null
    if (!(await deps.held(commitmentId))) {
      const result = await deps.commit(quote, mine.base.supplier)
      if (result.ok) fundedIn = result.fundedIn
      // Refused with the reserve on the lock means another run of this agent funded it meanwhile.
      else if (!(await deps.held(commitmentId))) return { reason: result.reason }
    }
    await deps.record(commitmentId, mine.base.supplier, quote)
    return { order: await deps.reportReserved(mine.orderId, fundedIn, signal), fundedIn }
  }

  /**
   * Sees a thread this agent opened through from where it stands: waits while the supplier moves,
   * funds it once it's agreed, and waits for the supplier to accept on the lock. It stops when the
   * next move is the agent's, so it counters, accepts or withdraws and calls this again, and when
   * the thread ends. Calling it again on a thread it funded never funds a second commitment.
   */
  async function seeThread(
    orderId: string,
    p: {
      onStep?: (step: ThreadBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    } = {},
  ): Promise<ThreadBuyOutcome> {
    const every = p.pollEvery ?? 3000
    const mine = (await threads()).find((r) => r.orderId === orderId)
    if (!mine) throw new Error(`This agent opened no thread order ${orderId} it's still seeing.`)
    const ended = async (outcome: ThreadBuyOutcome) => {
      await forget(orderId)
      return outcome
    }
    let order = await trusted(mine)
    let agreedSaid = false
    for (;;) {
      if (order.status === 'accepted') {
        p.onStep?.({ step: 'accepted', acceptedIn: order.acceptedIn })
        return ended({ ok: true, order })
      }
      if (order.status === 'reserved') {
        // Past the lock's deadline for the supplier, the reserve goes back.
        if (deps.now() > order.reserve.acceptBy) {
          return ended({ ok: false, turn: null, reason: 'acceptance.missed', order })
        }
        await pause(every, p.signal)
        order = await trusted(mine)
        continue
      }
      const state = threadStateAt(order.thread, deps.now())
      if (state.status === 'closed') {
        const reason: ReasonCode | 'order.expired' =
          state.why === 'declined' ? (state.reason satisfies DeclineReason) : 'order.expired'
        return ended({ ok: false, turn: null, reason, order })
      }
      if (state.status === 'open') {
        if (state.turn === 'buyer') return { ok: false, turn: 'buyer', order }
        await pause(every, p.signal)
        order = await trusted(mine)
        continue
      }
      if (!agreedSaid) p.onStep?.({ step: 'agreed', order })
      agreedSaid = true
      const funded = await fund(mine, order, p.signal)
      if ('reason' in funded) {
        return ended({ ok: false, turn: null, reason: funded.reason, order })
      }
      p.onStep?.({ step: 'reserved', fundedIn: funded.fundedIn })
      order = funded.order
    }
  }

  /**
   * Opens a thread on an offer and sees it through, or with `resume` carries on one this agent
   * opened. It answers when the supplier accepts on the lock, when the next move is the agent's,
   * or when the thread ends.
   */
  async function negotiate(
    o: (
      | { offer: ServiceOfferVersion; quantity: number; terms?: ProposedTerms }
      | { resume: string }
    ) & {
      onStep?: (step: ThreadBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    },
  ): Promise<ThreadBuyOutcome> {
    let orderId: string
    if ('resume' in o) {
      if (!isOrderId(o.resume)) throw new RangeError('A thread order id is 32 hex characters')
      orderId = o.resume
    } else {
      const opened = await openThread(o)
      o.onStep?.({ step: 'opened', order: opened })
      orderId = opened.orderId
    }
    return seeThread(orderId, o)
  }

  return { openThread, threads, seeThread, negotiate, forget }
}

export type ThreadBuying = ReturnType<typeof threadBuying>

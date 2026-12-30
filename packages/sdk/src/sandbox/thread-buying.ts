import {
  type AuctionAward,
  type AvowDomain,
  awardedOrderProblem,
  canonicalJson,
  type DeclineReason,
  isKeySignature,
  isOrderId,
  moveDigest,
  moveProblem,
  type NegotiationMove,
  type NegotiationThread,
  offerVersionId,
  openingProposal,
  parseThreadOrderRequest,
  proposedVersion,
  purchaseIdOf,
  type ReasonCode,
  type ServiceOfferVersion,
  type ServiceQuote,
  type ServiceSettlement,
  serviceQuoteProblem,
  THREAD_MOVE_SECONDS,
  THREAD_SECONDS,
  type ThreadOrder,
  type ThreadOrderRequest,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import { type Hex, toHex } from 'viem'
import type { AgentKey } from '../agent.js'
import { AvowApiError, newReadCursor, type ReadCursor, refusedOutright } from '../http.js'
import type { ServicePreflight } from './agent.js'
import type { AskSeeing, Reserved, Unreserved } from './booking-asks.js'
import { keepChoice } from './choices.js'
import { type HeldMoney, HeldUnread, moneyAtEnd, type moneyReader } from './held-money.js'
import { type BuyingIntent, type IntentDesk, unitsOf } from './intents.js'
import { fundedReceipt, landedReserve, ReserveUnreported } from './landed-reserve.js'
import { awaitAccepted } from './mailbox-context.js'
import type { OrderClaim } from './order-claim.js'
import type { AskedChange } from './requests.js'
import type { ReadThread } from './services.js'
import { inTurn, isRecord, readJson, type SandboxStore, whileSending, write } from './store.js'
import { threadAgreement } from './thread-agreement.js'
import { ThreadMoveRefusal } from './thread-moves.js'
import { pauseUnlessTold } from './told.js'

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
 * is sent again unchanged when Avow holds no thread for it and a thread is carried on after a
 * restart. A thread read from Avow is trusted only once it replays with `threadProblem`, opens
 * with the very proposal this agent kept, and every buyer's move in it but a decline carries this
 * agent's own signature, so no agreement the agent never signed reaches the reserve.
 */

/**
 * Avow's copy of a thread this agent opened that it can't trust. Seeing the thread through stops
 * there with no further move, whatever the agent signed or reserved before it.
 */
export class ThreadCopyRefusal extends Error {
  readonly reason: ReasonCode
  constructor(reason: ReasonCode, detail: string) {
    super(`${detail} (${reason}). This agent stopped and made no further move on the thread.`)
    this.name = 'ThreadCopyRefusal'
    this.reason = reason
  }
}

/** What a buyer proposes beside the quantity. Anything left out is the offer's own. */
export interface ProposedTerms {
  unitPrice?: bigint
  leadTime?: bigint
}

/** Where seeing a thread through got to, in order. */
export type ThreadBuyStep =
  | { step: 'opened'; order: ThreadOrder }
  | { step: 'agreed'; order: ThreadOrder }
  /** The mandate hands the agreed booking to a person, who is asked, and the thread waits on them. */
  | { step: 'asked'; asked: AskedChange }
  /** The lock took the reserve, with the order as it then stands, whether or not Avow has heard. */
  | { step: 'reserved'; fundedIn: Hex | null; order: ThreadOrder }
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
      /** What its commitment holds, read from the lock as it ended. */
      money: HeldMoney
      /** The request the administrator declined or left to lapse, when the mandate handed them it. */
      asked?: AskedChange
      /** When the agent can ask the administrator again, where Avow refused an ask as too soon. */
      askAgainAt?: bigint
    }

/** How a thread ended before what its commitment holds was read. */
type ThreadEnding =
  | Extract<ThreadBuyOutcome, { ok: true }>
  | (Omit<Extract<ThreadBuyOutcome, { turn: null }>, 'money'> & { money?: HeldMoney })

/** What the commitment a thread books holds, by the terms both sides agreed to where they did. */
export function threadMoney(
  whatIsHeld: ReturnType<typeof moneyReader>,
  thread: NegotiationThread,
  now: bigint,
): Promise<HeldMoney> {
  const first = thread.moves[0]?.move
  if (!first) throw new Error('A thread opens with a proposal')
  const { commitmentId } = first
  const agreed = threadAgreement(thread, now)
  // With no agreement there are no terms to approve a reserve on, so one nothing speaks of isn't.
  return agreed
    ? whatIsHeld({ commitmentId, acceptBy: agreed.quote.terms.remedies.acceptBy })
    : whatIsHeld({ commitmentId, acceptBy: now + THREAD_SECONDS, approvedNone: true })
}

/** What the buyer's side uses, which `sandboxServices` hands in and a test replaces. */
export interface ThreadBuyingDeps {
  businessId: string
  store: SandboxStore
  /** The chain and the agent's own lock, which every move in its threads signs under. */
  domain: AvowDomain
  settlement: ServiceSettlement
  agentKey: Pick<AgentKey, 'sign' | 'accessKeyAddress'>
  /** Sends the opening request with the agent's key, and answers with Avow's thread order. */
  open(request: ThreadOrderRequest): Promise<ThreadOrder>
  /** Reads a thread. With a cursor, Avow holds the read until the thread changes. */
  readThread(orderId: string, cursor?: ReadCursor): Promise<ReadThread>
  /** Whether the agent's mandate lets it stand behind units of an offer built at a moment. */
  checkBuyer(o: {
    offer: ServiceOfferVersion
    quantity: number
    builtAt: bigint
    /** Whether agreed terms the mandate hands to a person can be put to one, so they pass. */
    forPerson?: true
  }): Promise<ServicePreflight>
  /** Whether the agent's lock already holds a reserve for the commitment. */
  held(commitmentId: Hex): Promise<boolean>
  /** What a commitment holds of the business's money, by its own lock. */
  whatIsHeld: ReturnType<typeof moneyReader>
  /** What holds a thread to one purchase with every other way of buying the same thing. */
  intents: Pick<IntentDesk, 'begin' | 'resume' | 'accepted' | 'over'>
  /**
   * Funds a checked quote as a service order's quote is funded, under the agent's mandate, unless
   * the lock already holds its reserve, and adds the commitment to the ones the agent made.
   */
  reserve(
    o: { commitmentId: Hex; supplier: string; quote: ServiceQuote } & AskSeeing,
  ): Promise<Reserved>
  /** Tells the mailbox the reserve landed, and answers with the thread order Avow then holds. */
  reportReserved(
    orderId: string,
    of: { commitmentId: Hex; builtAt: bigint; fundedIn: Hex | null; signal?: AbortSignal },
  ): Promise<ThreadOrder | null>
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

/** The order this folder's agent opened under one award, as the folder keeps it. */
export interface AwardOrder {
  /** The award's digest, in lower case, as `awardDigest` gives it under the notice's domain. */
  awardHash: Hex
  orderId: string
}

const HASH = /^0x[0-9a-f]{64}$/

/** The orders this folder's agent opened under an award, one for each award at most. */
export async function keptAwardOrders(store: SandboxStore): Promise<AwardOrder[]> {
  const text = await store.read('award-orders')
  if (!text) return []
  const json = readJson(text, 'award-orders')
  return (Array.isArray(json.orders) ? json.orders : []).flatMap((v: unknown) =>
    isRecord(v) &&
    typeof v.awardHash === 'string' &&
    HASH.test(v.awardHash) &&
    typeof v.orderId === 'string' &&
    isOrderId(v.orderId)
      ? [{ awardHash: v.awardHash as Hex, orderId: v.orderId }]
      : [],
  )
}

const saveAwardOrders = (store: SandboxStore, kept: readonly AwardOrder[]) =>
  write(store, 'award-orders', { orders: kept })

/** Why the agent opened no order under an award, with nothing signed or sent. */
export class AwardOrderRefusal extends Error {
  readonly reason: ReasonCode
  /** Which check refused: the award and its order's rules, or the buyer's own mandate. */
  readonly by: 'award' | 'mandate'
  constructor(reason: ReasonCode, by: AwardOrderRefusal['by'], detail: string) {
    super(`${detail} (${reason}). Nothing was signed or sent.`)
    this.name = 'AwardOrderRefusal'
    this.reason = reason
    this.by = by
  }
}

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
  const bindAward = (bound: AwardOrder) =>
    inTurn(deps.store, async () => {
      const others = await keptAwardOrders(deps.store)
      await saveAwardOrders(deps.store, [...others, bound])
    })
  const unbindAward = (orderId: string) =>
    inTurn(deps.store, async () =>
      saveAwardOrders(
        deps.store,
        (await keptAwardOrders(deps.store)).filter((b) => b.orderId !== orderId),
      ),
    )

  /** Holds an opening to one purchase, and registers it, before it's signed or sent. While sending. */
  const beginThread = (
    request: Pick<ThreadOrderRequest, 'orderId'>,
    move: NegotiationMove,
    base: ServiceOfferVersion,
    intent: BuyingIntent,
  ) =>
    deps.intents.begin(
      {
        ask: unitsOf(base, move.quantity),
        commitmentId: move.commitmentId,
        expiresAt: move.builtAt + THREAD_SECONDS,
        order: { kind: 'thread', orderId: request.orderId },
      },
      intent,
    )

  /**
   * Opens a thread order on an offer with the agent's first proposal: the quantity, and a unit
   * price and lead time that default to the offer's own. The proposal is checked against the
   * thread's rules, so it moves only terms the offer opens, keeps a moved lead time in its band and
   * asks no more than the listed price, and against the agent's mandate on the terms it builds.
   * Only then is it signed, kept in the folder and sent. A refusal is a `ThreadMoveRefusal`, and
   * nothing is signed or sent. A purchase of the same thing within the hour throws `AlreadyBought`
   * the same way.
   */
  async function openThread(
    o: {
      offer: ServiceOfferVersion
      quantity: number
      terms?: ProposedTerms
      /** Why the agent chose this seller, kept beside the thread before it's sent. */
      chosen?: string
      /** Opens at most one thread for the want a folder keeps, under the store's sending line. */
      claim?: OrderClaim
    } & BuyingIntent,
  ): Promise<ThreadOrder> {
    const { claim } = o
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
      forPerson: true,
    })
    if (!checked.passes) {
      throw new ThreadMoveRefusal(
        checked.code,
        'mandate',
        "The buyer's mandate doesn't let this agent propose these terms",
      )
    }
    const orderId = random(16).slice(2)
    const request = await whileSending(deps.store, async (): Promise<ThreadOrderRequest> => {
      await claim?.check()
      await beginThread({ orderId }, move, o.offer, o)
      const signature = await deps.agentKey.sign({ hash: moveDigest(move, deps.domain), raw: true })
      const made = {
        orderId,
        base: o.offer,
        proposal: { move, signature, quote: null, current: null },
      }
      // Kept before it's sent, so a send that ends with no answer is sent again unchanged.
      await keep(made)
      await keepChoice(deps.store, move.commitmentId, o.chosen)
      await claim?.taken(orderId)
      return made
    })
    try {
      return await send(request)
    } catch (error) {
      if (claim && refusedOutright(error)) {
        await whileSending(deps.store, () => claim.refused(orderId))
      }
      throw error
    }
  }

  /**
   * Opens the one thread order an award lets through, or answers with the one this folder already
   * opened under it, which is then carried on and never opened twice. The order is exactly the one
   * the spec's `awardedOrderProblem` takes: the buyer's opening proposal on the award's clearing
   * version `offer`, for the award's quantity at the award's unit price and the version's own lead
   * time, built inside the award's window and signed by this agent's key, which has to be the
   * award's buyer key. It names the award by `awardHash` beside the proposal. It's held to the
   * award, to the thread's rules and to the agent's own mandate before it's signed, refused with
   * an `AwardOrderRefusal` and nothing sent when any of them refuses it. Its request and the award
   * it's bound to are kept in the folder before it's sent, under the store's sending line, so two
   * calls on one folder at once open one order between them. An order Avow refused outright was
   * never held, so the folder forgets it and a later call may open the award's order afresh.
   *
   * The award approves nothing. Avow holds the order to the award again, approves its reserve only
   * while the award stands, and the lock and the keychain hold the reserve as they hold any.
   */
  async function openAwarded(o: {
    award: AuctionAward
    awardHash: Hex
    offer: ServiceOfferVersion
    /** Why this seller has the order, kept beside it before it's sent. */
    chosen?: string
    /** What the want the award answers says of itself, where one asked for it. */
    said?: Pick<BuyingIntent, 'words' | 'asked'>
  }): Promise<{ orderId: string; opened: ThreadOrder | null }> {
    const awardHash = o.awardHash.toLowerCase() as Hex
    const made = await whileSending(deps.store, async () => {
      const bound = (await keptAwardOrders(deps.store)).find((b) => b.awardHash === awardHash)
      if (bound) return { orderId: bound.orderId, request: null }
      // A run that stopped after keeping the order and before binding the award left the order
      // kept with the award's digest beside it, so it's bound now and carried on, never opened twice.
      const keptUnder = (await keptThreads(deps.store)).find((r) => r.awardHash === awardHash)
      if (keptUnder) {
        await bindAward({ awardHash, orderId: keptUnder.orderId })
        return { orderId: keptUnder.orderId, request: keptUnder }
      }
      const now = deps.now()
      if (now >= o.award.expiresAt) {
        throw new AwardOrderRefusal('auction.award_lapsed', 'award', "The award's window has ended")
      }
      const move: NegotiationMove = openingProposal({
        thread: random(32),
        commitmentId: random(32),
        base: o.offer,
        quantity: o.award.quantity,
        builtAt: now,
        expiry: now + THREAD_MOVE_SECONDS,
      })
      const unsigned: ThreadOrderRequest = {
        orderId: random(16).slice(2),
        base: o.offer,
        proposal: { move, signature: '0x', quote: null, current: null },
        awardHash,
      }
      const mismatch =
        o.offer.supplier === deps.businessId
          ? 'auction.award_mismatch'
          : awardedOrderProblem(o.award, unsigned, deps.agentKey.accessKeyAddress, now)
      if (mismatch) {
        throw new AwardOrderRefusal(
          mismatch,
          'award',
          "The award doesn't let this agent's key place this order",
        )
      }
      const problem = moveProblem({ base: o.offer, moves: [] }, move, deps.domain, now)
      if (problem) {
        throw new AwardOrderRefusal(problem, 'award', "The awarded offer doesn't take this order")
      }
      const checked = await deps.checkBuyer({
        offer: o.offer,
        quantity: move.quantity,
        builtAt: move.builtAt,
      })
      if (!checked.passes) {
        throw new AwardOrderRefusal(
          checked.code,
          'mandate',
          "The buyer's mandate doesn't let this agent order under the award",
        )
      }
      // The award names the purchase, so every folder and machine reaches the same intent id.
      await beginThread(unsigned, move, o.offer, {
        ...o.said,
        newPurchase: purchaseIdOf(awardHash),
      })
      const signature = await deps.agentKey.sign({ hash: moveDigest(move, deps.domain), raw: true })
      const request: ThreadOrderRequest = {
        ...unsigned,
        proposal: { ...unsigned.proposal, signature },
      }
      // Kept before it's sent, with the award it's bound to, so a send that ends with no answer is
      // sent again unchanged and no second order is opened under the award.
      await keep(request)
      await keepChoice(deps.store, move.commitmentId, o.chosen)
      await bindAward({ awardHash, orderId: request.orderId })
      return { orderId: request.orderId, request }
    })
    if (!made.request) return { orderId: made.orderId, opened: null }
    try {
      return { orderId: made.orderId, opened: await send(made.request) }
    } catch (error) {
      if (refusedOutright(error)) await unbindAward(made.orderId)
      throw error
    }
  }

  /**
   * Sends an opening the folder keeps. Avow answers an identical repeat with the thread it holds,
   * so sending one again is safe.
   */
  async function send(request: ThreadOrderRequest): Promise<ThreadOrder> {
    try {
      return await deps.open(request)
    } catch (error) {
      // A request Avow refused outright was never held, so there's nothing to carry on.
      if (refusedOutright(error)) {
        await forget(request.orderId)
        await deps.intents.over(request.proposal.move.commitmentId)
      }
      throw error
    }
  }

  /** The thread orders this agent opened and hasn't seen end, oldest first. */
  const threads = () => keptThreads(deps.store)

  /**
   * The thread as Avow holds it, once it replays and opens with the very proposal this agent kept,
   * or the refusal that says why it can't be trusted.
   */
  async function trusted(mine: ThreadOrderRequest, cursor?: ReadCursor): Promise<ThreadOrder> {
    const { order, problem } = await readOrSend(mine, cursor)
    if (problem) {
      throw new ThreadCopyRefusal(problem, "Avow's copy of the thread doesn't replay")
    }
    const first = order.thread.moves[0]
    const ours =
      order.buyer.businessId === deps.businessId &&
      first !== undefined &&
      same(first, mine.proposal) &&
      offerVersionId(order.thread.base) === offerVersionId(mine.base)
    if (!ours) {
      throw new ThreadCopyRefusal(
        'message.invalid',
        "Avow's copy of the thread doesn't open with the proposal this agent signed",
      )
    }
    // Only the opener makes the buyer's proposals and acceptances, so each carries its signature.
    // A decline may come from any agent of the business, and it ends the thread unfunded.
    const unsigned = order.thread.moves.some(
      ({ move, signature }) =>
        move.side === 'buyer' &&
        move.kind !== 'decline' &&
        !isKeySignature(moveDigest(move, deps.domain), signature, deps.agentKey.accessKeyAddress),
    )
    if (unsigned) {
      throw new ThreadCopyRefusal(
        'message.signature_invalid',
        "Avow's copy of the thread holds a buyer's move this agent didn't sign",
      )
    }
    return order
  }

  /**
   * Reads the thread. When Avow holds no thread for the opening this agent kept, since the send
   * ended with no answer before Avow took it, it sends the opening again unchanged first.
   */
  async function readOrSend(mine: ThreadOrderRequest, cursor?: ReadCursor): Promise<ReadThread> {
    try {
      return await deps.readThread(mine.orderId, cursor)
    } catch (error) {
      if (!(error instanceof AvowApiError) || error.status !== 404) throw error
      await send(mine)
      return deps.readThread(mine.orderId, cursor)
    }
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
    agreed: { proposal: NegotiationMove; quote: ServiceQuote },
    seeing: AskSeeing,
    onLanded: (step: Extract<ThreadBuyStep, { step: 'reserved' }>) => void,
  ): Promise<
    | { order: ThreadOrder; fundedIn: Hex | null }
    | (Omit<Unreserved, 'reason' | 'money'> & {
        reason: ReasonCode | 'acceptance.missed'
        money?: HeldMoney
      })
  > {
    const { proposal, quote } = agreed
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
    if (changed) return { ok: false, reason: changed }
    const reserved = await deps.reserve({
      commitmentId,
      supplier: mine.base.supplier,
      quote,
      ...seeing,
    })
    if (!reserved.ok) return reserved
    const { fundedIn } = reserved
    const { signal } = seeing
    const reserve = landedReserve(quote, fundedIn)
    // Said before Avow hears of it, so nothing Avow answers can lose the reserve or its receipt.
    if (reserved.holds) {
      onLanded({ step: 'reserved', fundedIn, order: { ...order, status: 'reserved', reserve } })
    }
    const report = { commitmentId, builtAt: proposal.builtAt, fundedIn }
    const reported = await deps
      .reportReserved(mine.orderId, { ...report, ...(signal ? { signal } : {}) })
      .catch((error: unknown) => {
        if (!reserved.holds || signal?.aborted) throw error
        const { termsHash } = quote.agreement
        const { terms, salt } = quote
        const receipt = fundedReceipt({ ...order, commitmentId, termsHash, terms, salt, fundedIn })
        const { amount } = reserve
        throw new ReserveUnreported({ supplier: mine.base.supplier, amount, receipt }, error)
      })
    if (!reported) return { ok: false, reason: 'acceptance.missed' }
    if (!reserved.holds) onLanded({ step: 'reserved', fundedIn, order: reported })
    return { order: reported, fundedIn }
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
    const { commitmentId } = mine.proposal.move
    const withMoney = async (
      ending: Extract<ThreadEnding, { ok: false }>,
    ): Promise<ThreadBuyOutcome> => {
      if (ending.money) return { ...ending, money: ending.money }
      const money = await threadMoney(deps.whatIsHeld, ending.order.thread, deps.now())
      return { ...ending, money: moneyAtEnd(money, ending, commitmentId) }
    }
    const ended = async (ending: ThreadEnding): Promise<ThreadBuyOutcome> => {
      const outcome = ending.ok ? ending : await withMoney(ending)
      await forget(orderId)
      await (outcome.ok ? deps.intents.accepted(commitmentId) : deps.intents.over(commitmentId))
      return outcome
    }
    await deps.intents.resume(commitmentId).catch(async (error: unknown) => {
      // Another attempt took this thread's place before a reserve was approved for it, so none is.
      const replaced = error instanceof AvowApiError && error.reason === 'purchase.superseded'
      if (replaced && !(await deps.held(commitmentId))) await forget(orderId)
      throw error
    })
    // Avow holds each read of the thread until it changes, so the seller's move is heard at once.
    const cursor = newReadCursor()
    let order = await trusted(mine, cursor)
    let agreedSaid = false
    for (;;) {
      if (order.status === 'reserved' || order.status === 'accepted') {
        // From the reserve on, the lock's deadlines govern, as for any order.
        const waited = await awaitAccepted(
          order,
          (_id, at) => trusted(mine, at),
          every,
          p.signal,
          cursor,
        )
        if (!waited.ok) {
          const { reason, order } = waited
          return ended({ ok: false, turn: null, reason, order })
        }
        p.onStep?.({ step: 'accepted', acceptedIn: waited.acceptedIn })
        return ended({ ok: true, order: waited.order })
      }
      const now = deps.now()
      const state = threadStateAt(order.thread, now)
      if (state.status === 'open') {
        if (state.turn === 'buyer') return { ok: false, turn: 'buyer', order }
        await pauseUnlessTold(cursor, every, p.signal)
        order = await trusted(mine, cursor)
        continue
      }
      const agreed = threadAgreement(order.thread, now)
      if (state.status === 'closed') {
        // A run that stopped after its reserve landed and before it told Avow leaves the reserve on
        // the lock, where the supplier can still accept it, so it's reported once the agreement
        // has lapsed too. One Avow approved can still be on its way there.
        const money = await threadMoney(deps.whatIsHeld, order.thread, now)
        if (money.at === 'unread') throw new HeldUnread()
        if (money.at === 'nothing') {
          const reason: ReasonCode | 'order.expired' =
            state.why === 'declined' ? (state.reason satisfies DeclineReason) : 'order.expired'
          return ended({ ok: false, turn: null, reason, order, money })
        }
      }
      if (!agreed) return ended({ ok: false, turn: null, reason: 'order.out_of_step', order })
      if (!agreedSaid) p.onStep?.({ step: 'agreed', order })
      agreedSaid = true
      // A run asked to stop while it read the thread funds nothing, so a withdrawal that waits on
      // it finds no reserve this run started. One already sent to the lock finishes.
      p.signal?.throwIfAborted()
      const seeing: AskSeeing = {
        onAsked: (asked) => p.onStep?.({ step: 'asked', asked }),
        pollEvery: every,
        ...(p.signal ? { signal: p.signal } : {}),
      }
      const funded = await fund(mine, order, agreed, seeing, (step) => p.onStep?.(step))
      if ('reason' in funded) {
        const { ok: _, ...why } = funded
        return ended({ ok: false, turn: null, order, ...why })
      }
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
      | ({
          offer: ServiceOfferVersion
          quantity: number
          terms?: ProposedTerms
          chosen?: string
          claim?: OrderClaim
        } & BuyingIntent)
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

  return { openThread, openAwarded, threads, seeThread, negotiate, forget }
}

export type ThreadBuying = ReturnType<typeof threadBuying>

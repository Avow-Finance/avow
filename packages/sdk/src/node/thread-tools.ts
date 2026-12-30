import {
  formatUsd,
  type NegotiationMove,
  quotedText,
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  THREAD_PROPOSALS_MAX,
  THREAD_SECONDS,
  type ThreadOrder,
} from '@avow-finance/spec'
import { STOPPED_AGENT } from '../sandbox/key-standing.js'
import type { AskedChange } from '../sandbox/requests.js'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import type { SandboxServices } from '../sandbox/services.js'
import { micros } from '../sandbox/terms.js'
import {
  type ProposedTerms,
  type ThreadBuyOutcome,
  type ThreadBuyStep,
  ThreadCopyRefusal,
} from '../sandbox/thread-buying.js'
import { type CounterChange, ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import { ThreadSellRefusal, type ThreadSellStep } from '../sandbox/thread-selling.js'
import { acceptAtNotice } from './accept-at.js'
import { RECEIPT_SHOWS, unheardWords } from './booked-report.js'
import { endedWords } from './held-words.js'
import { INTENT_PROPERTIES, readIntentArgs } from './intent-input.js'
import { refusedAnswer } from './next-step.js'
import { OFFER_ID_PROPERTY } from './offer-by-id.js'
import {
  askAgainWords,
  awaitingPersonSentence,
  inTerminal,
  personFacts,
  type Telling,
  unapprovedSentence,
} from './person-words.js'
import { approvalRanOut, threadReceipt } from './services.js'
import { MOVE_AS_AGREED, threadFacts, threadStanding } from './thread-facts.js'
import { threadSellSentence } from './thread-selling-words.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The MCP server's tools for thread orders: a buyer opening one with its first proposal and seeing
 * it through, either side's own moves in one, a counter-offer and an acceptance of the open
 * proposal, and the seller's step by its bargaining rule that `sell` takes. Each move is checked against the thread and against the agent's own side's mandate
 * before it's signed, and a refusal says which refused and why, with nothing sent. `thread-commands.ts`
 * runs the same tools from a terminal.
 */

const ORDER = { type: 'string', description: 'The id of the thread order' } as const

export const THREAD_MOVE_TOOLS = [
  {
    name: 'negotiate',
    title: 'Negotiate a service',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description: `Opens a thread order on an offer, with your first proposal, and sees it through. Give the offer_id search_offers gave you, or the offer whole where a supplier's agent handed it to you. Propose only terms your person asked for: the quantity, and a unit_price or lead_hours where the offer opens that term to bargaining, never above the listed price and with a lead time in the offer's band. Left out, each is the offer's own. The proposal is checked against the offer and your mandate before it's signed, and nothing is sent when either refuses it. It then waits on the seller's agent. When the seller counters, it answers with the seller's terms and the move is yours: counter_offer, accept_proposal, or withdraw_order to walk away, each only as your person agreed. Once the thread is agreed, it funds the commitment under your mandate as order does, after checking the seller's agreement carries exactly the agreed terms, and waits for the seller to accept on your lock. An agreed thread is no commitment until that acceptance is on the lock. Each step waits on the other agent, so the tool answers after a while, and this server keeps seeing the thread through while it runs. Call it again with the order's id to read where it got to, which never funds a second commitment. A thread runs ${Number(THREAD_SECONDS / 60n)} minutes at most and takes ${THREAD_PROPOSALS_MAX} proposals and counter-offers between both sides. A seller's agent running this SDK answers from its thread inbox while its listener runs or when its sell tool is called, and accepts a funded thread on your lock. A seller that runs neither leaves the thread to lapse unanswered, or once funded the reserve goes back at the lock's deadline. Use order when your person wants the listed terms.`,
    inputSchema: {
      type: 'object',
      properties: {
        offer: {
          type: 'object',
          description:
            "The offer, whole, as the supplier's agent gave it. Leave it out when you give offer_id or order",
        },
        ...OFFER_ID_PROPERTY,
        quantity: { type: 'integer', description: 'How many units, 1 when left out' },
        unit_price: {
          type: 'number',
          description:
            'The unit price you propose, in dollars, such as 42.50, when the offer opens the price',
        },
        lead_hours: {
          type: 'number',
          description:
            'How many hours after the terms are built delivery is due, when the offer opens the lead time',
        },
        order: {
          type: 'string',
          description: 'The id of a thread order you opened, to carry it on',
        },
        ...INTENT_PROPERTIES,
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'counter_offer',
    title: 'Counter an offer in a thread',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Answers the open proposal in a thread order with a counter-offer, on your turn, as the buyer or the seller. Change only what your person asked to change, and only terms the offer opens to bargaining: the unit price, the quantity or the lead time within the offer's band. No move asks more than the offer's listed price. It's checked against the thread and against your own side's mandate before it's signed, and nothing is sent when either refuses it. Avow's mailbox opens a term only where the offer opens it and the seller's newest mandate lets its agent move it, and refuses a counter-offer on any other term. As the buyer, this server then waits on the seller and funds the thread once it's agreed, as negotiate does. As the seller, the buyer moves next, and sell answers its next proposal by rule if your person wants that. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.",
    inputSchema: {
      type: 'object',
      properties: {
        order: ORDER,
        unit_price: {
          type: 'number',
          description: 'The unit price you counter with, in dollars, such as 42.50',
        },
        quantity: { type: 'integer', description: 'The number of units you counter with' },
        lead_hours: {
          type: 'number',
          description: 'How many hours after the terms are built delivery is due',
        },
      },
      required: ['order'],
      additionalProperties: false,
    },
  },
  {
    name: 'accept_proposal',
    title: 'Accept the proposal in a thread',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Accepts the open proposal in a thread order as it stands, on your turn, as the buyer or the seller. It's checked against your own side's mandate before it's signed. Accept only terms your person agreed to. As the buyer, this server then funds the agreed terms under your mandate and waits for the seller to accept on your lock, as negotiate does. As the seller, the buyer funds next, and once orders shows the thread funded, call sell to accept it on the buyer's lock. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.",
    inputSchema: {
      type: 'object',
      properties: { order: ORDER },
      required: ['order'],
      additionalProperties: false,
    },
  },
] as const

/** The terms a move's inputs name, each read where it enters, or the reason one doesn't read. */
function readTermArgs(args: Record<string, unknown>): CounterChange {
  const terms: CounterChange = {}
  if (args.unit_price !== undefined) {
    if (typeof args.unit_price !== 'number') {
      throw new RangeError('unit_price is dollars, such as 42.50')
    }
    terms.unitPrice = micros(args.unit_price, 'unit price')
  }
  if (args.quantity !== undefined) {
    const q = args.quantity
    if (!Number.isSafeInteger(q) || (q as number) < 1 || (q as number) > SERVICE_QUANTITY_MAX) {
      throw new RangeError(`quantity is a whole number of units, from 1 to ${SERVICE_QUANTITY_MAX}`)
    }
    terms.quantity = q as number
  }
  if (args.lead_hours !== undefined) {
    const h = args.lead_hours
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('lead_hours is a number of hours above zero')
    }
    terms.leadTime = BigInt(Math.round(h * 3600))
  }
  return terms
}

/** A counter-offer's inputs, read where they enter, or the reason they don't read. */
export function readCounterArgs(args: Record<string, unknown>): {
  orderId: string
  change: CounterChange
} {
  const orderId = typeof args.order === 'string' ? args.order.trim() : ''
  if (orderId === '') throw new RangeError('Give the id of the thread order')
  const change = readTermArgs(args)
  if (Object.keys(change).length === 0) {
    throw new RangeError('Give the unit_price, quantity or lead_hours you counter with')
  }
  return { orderId, change }
}

/** A buyer's first proposal, read where it enters, or the reason it doesn't read. */
export function readProposalArgs(args: Record<string, unknown>): {
  quantity: number
  terms: ProposedTerms
} {
  const { quantity = 1, ...terms } = readTermArgs(args)
  return { quantity, terms }
}

/** Where a thread stands after a move, in the words a tool answers with. */
export function stands(order: ThreadOrder): string {
  const head = order.thread.moves.at(-1)?.move
  const terms = head ? `${head.quantity} at ${formatUsd(head.unitPrice)} a unit` : ''
  return `Thread ${order.orderId} stands ${threadStanding(order)}, its last move ${terms}.`
}

/** What a refusal says of the check that made it. */
const BY: Record<ThreadMoveRefusal['by'], string> = {
  mandate:
    "Your own side's mandate refused it, so tell your person and don't try to work around it.",
  thread: 'The thread refused it.',
  capacity:
    "The offer has no place left today, so don't counter or accept now. Tell your person, and answer once a place frees, or let the buyer's proposal lapse.",
}

/**
 * A refusal in words the model can pass on: a move refused before anything was signed, or Avow's
 * copy of a thread refused after the agent's own moves went out.
 */
export function refused(error: unknown): ToolAnswer | null {
  if (error instanceof ThreadCopyRefusal) {
    return refusedAnswer(
      {
        text: `${error.message} Tell your person before any further move on it.`,
        structured: { step: null, reason: error.reason, by: 'copy' },
        isError: true,
      },
      error.reason,
    )
  }
  if (!(error instanceof ThreadMoveRefusal)) return null
  return refusedAnswer(
    {
      text: `${error.message} ${BY[error.by]}`,
      structured: { step: null, reason: error.reason, by: error.by },
      isError: true,
    },
    error.reason,
  )
}

/**
 * The reason code a thread that ended without a commitment names for its buyer. Null while the
 * thread goes on, and for one that booked.
 */
export const threadRefusal = (outcome: ThreadBuyOutcome): string | null =>
  outcome.ok ||
  outcome.turn === 'buyer' ||
  outcome.asked ||
  outcome.reason === 'approval.human_invalid'
    ? null
    : outcome.reason

/** A proposal's terms in words: the units, the unit price and the lead time. */
function termsWords(move: Pick<NegotiationMove, 'quantity' | 'unitPrice' | 'leadTime'>): string {
  const hours = Number(move.leadTime) / 3600
  return `${move.quantity} at ${formatUsd(move.unitPrice)} a unit, delivered within ${hours} hour${hours === 1 ? '' : 's'}`
}

/** Each move in the buyer's own report, said to the buyer. */
const HISTORY_WORDS: Record<NegotiationMove['kind'], (m: NegotiationMove) => string> = {
  propose: (m) => `you proposed ${termsWords(m)}`,
  counter: (m) => `${m.side === 'buyer' ? 'you' : 'the seller'} countered with ${termsWords(m)}`,
  accept: (m) =>
    `${m.side === 'buyer' ? 'you' : 'the seller'} accepted at ${formatUsd(m.unitPrice * BigInt(m.quantity))} in all`,
  decline: (m) => `${m.side === 'buyer' ? 'you' : 'the seller'} declined`,
}

/** What a report says after the bargaining history, which stays with the buyer and its person. */
export const HISTORY_STAYS =
  'That history is for you and your person, and the receipt leaves it out.'

/**
 * How the thread reached its terms, move by move, for the buyer's own report. It stays with the
 * buyer, since a seller's counter-offers can let a reader work out its lowest price, so the
 * receipt link leaves it out and this sentence says so.
 */
function threadHistory(order: ThreadOrder): string | null {
  const said = order.thread.moves.map(({ move }) => HISTORY_WORDS[move.kind](move))
  if (said.length === 0) return null
  const [first, ...rest] = said.join(', then ')
  return `${first?.toUpperCase()}${rest.join('')}. ${HISTORY_STAYS}`
}

/** What the buyer's next moves are called, as tools by default. */
export interface MoveNames {
  counter: string
  accept: string
  withdraw: string
}

const TOOL_MOVES: MoveNames = {
  counter: 'counter_offer',
  accept: 'accept_proposal',
  withdraw: 'withdraw_order',
}

/** How seeing a thread through ended, for now or for good, in the words a tool answers with. */
export function threadOutcomeSentence(
  outcome: ThreadBuyOutcome,
  names: MoveNames = TOOL_MOVES,
  told: Telling = inTerminal(),
): string {
  if (outcome.ok) {
    const receipt = threadReceipt(outcome.order)
    const history = threadHistory(outcome.order)
    return [
      `Booked. The seller accepted on your lock, so commitment ${outcome.order.thread.moves[0]?.move.commitmentId} exists on the agreed terms.`,
      ...(history ? [history] : []),
      ...(receipt ? [`Receipt: ${receipt} ${RECEIPT_SHOWS}`] : []),
    ].join(' ')
  }
  if (outcome.turn === 'buyer') {
    const head = outcome.order.thread.moves.findLast((m) => m.move.kind === 'counter')?.move
    return `The seller countered with ${head ? termsWords(head) : 'other terms'}. The next move is yours: ${names.counter}, ${names.accept}, or ${names.withdraw} to walk away. ${MOVE_AS_AGREED}`
  }
  const { money } = outcome
  if (outcome.asked) return unapprovedSentence(outcome.asked, money, told)
  if (outcome.reason === 'acceptance.missed') {
    return "The seller didn't accept on your lock in time, so the reserve goes back to your business."
  }
  if (outcome.reason === 'approval.human_invalid') return approvalRanOut(money)
  if (outcome.reason === 'order.expired') {
    return endedWords('The thread ran out of time with no answer', money)
  }
  return outcome.order.status === 'reserved'
    ? `The thread stopped after it was funded, with reason code ${outcome.reason}.${outcome.reason === 'agent.revoked' ? ` ${STOPPED_AGENT}` : ''}`
    : `${endedWords(`The thread ended with reason code ${outcome.reason}`, money)}${askAgainWords(outcome, told)}`
}

/** The buyer's thread orders this server is seeing through, and how each ended. */
type Run = {
  ended: ThreadBuyOutcome | null
  failed: { error: unknown } | null
  /** The request the agreed booking waits on, once the mandate handed it to a person. */
  asked: AskedChange | null
  /** The thread once the lock took its reserve, whether or not Avow has heard. */
  landed: ThreadOrder | null
  stop: AbortController
  done: Promise<void>
}

export function threadMoveTools(
  services: () => Promise<SandboxServices>,
  options: {
    /** Reads an offer as a supplier's agent shared it, or null. */
    readOffer?: (shared: unknown) => ServiceOfferVersion | null
    /** How long a tool waits on a thread before it answers, in milliseconds. */
    wait?: number
    pollEvery?: number
    /**
     * Whether a buyer's thread is seen through past the call that moved it. The MCP server does,
     * and a terminal command, which exits once it answers, doesn't.
     */
    carryOn?: boolean
    /** Stops every thread seen through, with the server. */
    stopping?: AbortSignal
    /** How an answer about a booking just put to a person opens, with its link. */
    askLead?: (asked: AskedChange) => Promise<{ lead: string; opened: boolean }>
    /** What the sellers are called and the time where the person is. */
    telling?: () => Promise<Telling>
    /** A buyer's booked thread as its person reads it, with what only the agent hears after. */
    bookedChat?: (order: ThreadOrder, rest: readonly string[]) => Promise<string | null>
  } = {},
) {
  const runs = new Map<string, Run>()
  const carryOn = options.carryOn ?? true
  const telling = options.telling ?? (async () => inTerminal())

  const ends = (stop: AbortController) =>
    options.stopping ? AbortSignal.any([stop.signal, options.stopping]) : stop.signal

  /** Starts seeing a buyer's thread through, unless this server already is. */
  function see(mine: SandboxServices, orderId: string): Run {
    // A run that ended, for good or at the buyer's turn, is started again on the thread as it stands.
    const running = runs.get(orderId)
    if (running && !running.failed && !running.ended) return running
    const stop = new AbortController()
    const every = options.pollEvery ? { pollEvery: options.pollEvery } : {}
    const run: Run = {
      ended: null,
      failed: null,
      asked: null,
      landed: null,
      stop,
      done: Promise.resolve(),
    }
    const onStep = (step: ThreadBuyStep) => {
      run.asked = step.step === 'asked' ? step.asked : null
      if (step.step === 'reserved') run.landed = step.order
    }
    run.done = mine.negotiate({ resume: orderId, ...every, onStep, signal: ends(stop) }).then(
      (outcome) => {
        run.ended = outcome
      },
      (error: unknown) => {
        run.failed = { error }
      },
    )
    runs.set(orderId, run)
    return run
  }

  /** What's reserved, with whom and its receipt, for a thread whose seller hasn't accepted yet. */
  async function landedAnswer(
    mine: SandboxServices,
    order: ThreadOrder,
    said: string[],
    next: string,
  ): Promise<ToolAnswer> {
    const receipt = threadReceipt(order)
    const amount = order.status === 'reserved' ? formatUsd(order.reserve.amount) : ''
    const booked = await options.bookedChat?.(order, [...said, next])
    return {
      text:
        booked ??
        [
          ...said,
          `${amount} is reserved with sandbox business ${order.thread.base.supplier}, awaiting its acceptance.`,
          ...(receipt ? [`Receipt: ${receipt} ${RECEIPT_SHOWS}`] : []),
          next,
        ].join(' '),
      structured: {
        order: order.orderId,
        status: order.status,
        ended: null,
        turn: null,
        moves: order.thread.moves.length,
        seeingThrough: runs.has(order.orderId),
        commitmentId: order.thread.moves[0]?.move.commitmentId,
        receipt,
        thread: threadFacts(order, mine.businessId),
      },
      isError: false,
    }
  }

  /** Waits a while on a run, then answers with how it ended or where the thread stands. */
  async function answerFor(
    mine: SandboxServices,
    orderId: string,
    run: Run,
    said: string[],
    wait = options.wait ?? 45_000,
  ): Promise<ToolAnswer> {
    const started = Date.now()
    // The person has to hear of a new ask at once, and a later call waits on their answer.
    const told = run.asked?.request.id
    const news = () => run.asked !== null && run.asked.request.id !== told
    while (!run.ended && !run.failed && !news() && Date.now() - started < wait) {
      await new Promise((done) => setTimeout(done, Math.min(500, wait)).unref())
    }
    const { landed } = run
    if (run.failed && landed) {
      runs.delete(orderId)
      return landedAnswer(mine, landed, said, unheardWords('negotiate', orderId, run.failed.error))
    }
    if (run.failed) {
      runs.delete(orderId)
      const answer = refused(run.failed.error)
      if (answer) return { ...answer, text: [...said, answer.text].join(' ') }
      throw run.failed.error
    }
    const outcome = run.ended
    if (outcome) {
      runs.delete(orderId)
      const history = outcome.ok ? threadHistory(outcome.order) : null
      const booked = outcome.ok
        ? await options.bookedChat?.(outcome.order, [...said, ...(history ? [history] : [])])
        : null
      return refusedAnswer(
        {
          text:
            booked ??
            [...said, threadOutcomeSentence(outcome, TOOL_MOVES, await telling())].join(' '),
          structured: {
            order: orderId,
            status: outcome.order.status,
            ended: outcome.ok ? 'accepted' : outcome.turn === 'buyer' ? null : outcome.reason,
            turn: outcome.ok ? null : outcome.turn,
            moves: outcome.order.thread.moves.length,
            seeingThrough: false,
            thread: threadFacts(outcome.order, mine.businessId),
            ...(outcome.ok
              ? {
                  commitmentId: outcome.order.thread.moves[0]?.move.commitmentId,
                  receipt: threadReceipt(outcome.order),
                }
              : {}),
          },
          isError: false,
        },
        threadRefusal(outcome),
      )
    }
    const read = await mine.readThread(orderId).catch((error: unknown) => {
      if (!landed) throw error
      return null
    })
    if (landed && (!read || read.problem || read.order.status !== 'accepted')) {
      return landedAnswer(
        mine,
        landed,
        said,
        `This server keeps seeing it through while it runs. Call negotiate with order ${orderId} to hear whether the seller accepted.`,
      )
    }
    if (!read)
      throw new Error(`Thread order ${orderId} couldn't be read. Call negotiate with it again.`)
    const { order, problem } = read
    const { asked } = run
    const led = asked && options.askLead ? await options.askLead(asked) : null
    return {
      text: [
        ...(led ? [`${led.lead}\n\n`] : []),
        ...said,
        ...(asked ? [awaitingPersonSentence(asked, await telling())] : []),
        stands(order),
        `This server keeps seeing it through while it runs. Call negotiate with order ${orderId} to read where it got to.`,
      ].join(' '),
      structured: {
        order: orderId,
        status: order.status,
        ended: null,
        turn: null,
        moves: order.thread.moves.length,
        seeingThrough: true,
        ...(asked ? { approval: { ...personFacts(asked), opened: led?.opened ?? false } } : {}),
        thread: problem ? null : threadFacts(order, mine.businessId),
      },
      isError: false,
    }
  }

  /** After the buyer's own move, the thread is seen through again, so an agreed one is funded. */
  async function afterMove(mine: SandboxServices, order: ThreadOrder, said: string) {
    const buys = order.buyer.businessId === mine.businessId
    if (!buys) {
      return order.status === 'agreed'
        ? `${said} The buyer funds it next. Once orders shows it funded, ${carryOn ? 'call sell' : 'run listen'} to accept it on the buyer's lock.`
        : null
    }
    if (!carryOn) {
      return `${said} Run negotiate ${order.orderId} to wait on the seller and fund the thread once it's agreed.`
    }
    const known = (await mine.threads()).some((r) => r.orderId === order.orderId)
    if (!known) return `${said} This agent didn't open the thread, so it doesn't fund it.`
    see(mine, order.orderId)
    return `${said} This server now waits on the seller, and funds the thread under your mandate once it's agreed. Call negotiate with order ${order.orderId} to read where it got to.`
  }

  return {
    /**
     * Carries on a thread this folder keeps past the call that moved it, so agreed terms a person
     * has to approve are funded once they do.
     */
    async keepSeeing(orderId: string): Promise<void> {
      see(await services(), orderId)
    },
    /** The runs still going, which end soon once the server stops. */
    runs: () => [...runs.values()].map((run) => run.done),

    async negotiate(
      args: Record<string, unknown>,
      /** How long it may wait on the thread, in milliseconds. */
      wait?: number,
    ): Promise<ToolAnswer> {
      const mine = await services()
      let orderId = typeof args.order === 'string' ? args.order.trim() : ''
      const said: string[] = []
      if (orderId === '') {
        const offer = options.readOffer?.(args.offer) ?? null
        if (!offer) {
          throw new RangeError(
            "Give the offer_id search_offers gave you, the offer, whole, as the supplier's agent gave it, or the id of a thread order you opened.",
          )
        }
        const { quantity, terms } = readProposalArgs(args)
        try {
          const opened = await mine.openThread({
            offer,
            quantity,
            terms,
            ...readIntentArgs(args),
          })
          orderId = opened.orderId
          const first = opened.thread.moves[0]?.move
          said.push(
            `Opened thread order ${orderId} on ${quotedText(offer.item.name)} from ${offer.supplier}, proposing ${first ? termsWords(first) : 'the listed terms'}. Nothing is reserved yet.`,
          )
        } catch (error) {
          const answer = refused(error)
          if (answer) return answer
          throw error
        }
      } else if (!(await mine.threads()).some((r) => r.orderId === orderId) && !runs.has(orderId)) {
        const { order, problem } = await mine.readThread(orderId)
        return {
          text: `${stands(order)} This agent isn't seeing that thread through, so this is only where it stands.`,
          structured: {
            order: orderId,
            status: order.status,
            seeingThrough: false,
            thread: problem ? null : threadFacts(order, mine.businessId),
          },
          isError: false,
        }
      }
      // How a run ended is answered once, before a new one is started on the thread.
      const ended = runs.get(orderId)
      const run = ended && (ended.ended || ended.failed) ? ended : see(mine, orderId)
      return answerFor(mine, orderId, run, said, wait)
    },
    async counter(args: Record<string, unknown>): Promise<ToolAnswer> {
      const { orderId, change } = readCounterArgs(args)
      try {
        const mine = await services()
        const order = await mine.counterOffer(orderId, change)
        const said = `Sent a counter-offer in thread ${orderId}. ${stands(order)} Nothing is reserved until the thread is agreed and the buyer reserves.`
        return {
          text: (await afterMove(mine, order, said)) ?? said,
          structured: {
            order: orderId,
            step: 'countered',
            moves: order.thread.moves.length,
            thread: threadFacts(order, mine.businessId),
          },
          isError: false,
        }
      } catch (error) {
        const answer = refused(error)
        if (answer) return answer
        throw error
      }
    },
    async accept(args: Record<string, unknown>): Promise<ToolAnswer> {
      const orderId = typeof args.order === 'string' ? args.order.trim() : ''
      if (orderId === '') throw new RangeError('Give the id of the thread order')
      try {
        const mine = await services()
        const order = await mine.acceptProposal(orderId)
        const said = `Accepted the proposal in thread ${orderId}. ${stands(order)} An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.`
        return {
          text: (await afterMove(mine, order, said)) ?? said,
          structured: {
            order: orderId,
            step: 'accepted',
            moves: order.thread.moves.length,
            thread: threadFacts(order, mine.businessId),
          },
          isError: false,
        }
      } catch (error) {
        const answer = refused(error)
        if (answer) return answer
        throw error
      }
    },
    /** Whether this server is seeing a buyer's thread through now. */
    seeing: (orderId: string) => runs.has(orderId),
    /**
     * Stops seeing a thread through and waits for the run to settle, so a withdrawal never races
     * this server's own funding of the same thread. A run in the middle of funding finishes it.
     */
    async stop(orderId: string): Promise<void> {
      const run = runs.get(orderId)
      if (!run) return
      run.stop.abort(new Error('Stopped seeing the thread through'))
      await run.done
      runs.delete(orderId)
    },
  }
}

/**
 * The seller's thread orders waiting on its business, each in a line that says its next step, for
 * `orders`. An agent connected only to buy has none.
 */
export async function sellerThreadLines(
  mine: SandboxServices,
): Promise<{ lines: string[]; ids: string[] }> {
  if (!mine.sells) return { lines: [], ids: [] }
  let waiting: ThreadOrder[]
  try {
    waiting = await mine.threadInbox()
  } catch (error) {
    // One inbox that can't be read doesn't hide the other.
    const why = error instanceof Error ? error.message : String(error)
    return { lines: [`Your thread inbox couldn't be read: ${why}`], ids: [] }
  }
  const lines = waiting.map((order) =>
    order.status === 'reserved'
      ? `To your business. Thread order ${order.orderId} is funded. Call sell with order ${order.orderId} to accept it on the buyer's lock.`
      : `To your business. ${stands(order)} Your agent's move is next: call sell with order ${order.orderId} to answer by its bargaining rule, or counter_offer or accept_proposal as your person agreed.`,
  )
  return { lines, ids: waiting.map((o) => o.orderId) }
}

/**
 * The seller's next step on a thread order waiting on its business, as `sell` takes it, or null
 * when no thread order with that id waits, so `sell` reads it as a service order.
 */
export async function sellThreadTool(
  mine: SandboxServices,
  orderId: string,
): Promise<ToolAnswer | null> {
  if (!mine.sells) return null
  const order = (await mine.threadInbox()).find((o) => o.orderId === orderId)
  if (!order) return null
  let taken: ThreadSellStep | null = null
  try {
    await mine.sellThread(order, (step) => {
      taken = step
    })
  } catch (error) {
    if (error instanceof SellerMandateRefusal) {
      return refusedAnswer(
        {
          text: `${error.message} Nothing was signed or sent, so the thread waits on your business until it lapses.`,
          structured: { order: orderId, step: null, refused: error.reason },
          isError: true,
        },
        error.reason,
      )
    }
    if (error instanceof ThreadSellRefusal) {
      return refusedAnswer(
        {
          text: `${error.message} Tell your person before any move on it.`,
          structured: { order: orderId, step: null, reason: error.reason },
          isError: true,
        },
        error.reason,
      )
    }
    // A move the thread's rules refused with no reason a buyer may hear went nowhere.
    const answer = refused(error)
    if (answer) return { ...answer, structured: { order: orderId, ...answer.structured } }
    throw error
  }
  const step = taken as ThreadSellStep | null
  if (!step) {
    return {
      text: `${stands(order)} There's no step for your business to take on it now.`,
      structured: { order: orderId, step: null },
      isError: false,
    }
  }
  const price = await acceptAtNotice(mine).catch(() => null)
  const notice = [step.standing.notice, ...(price ? [price] : [])].join(' ').trim()
  return {
    text: `${threadSellSentence(orderId, step)} ${notice}`.trim(),
    structured: {
      order: orderId,
      step: step.step,
      ...(step.step === 'declined' ? { reason: step.reason } : {}),
      ...(step.step === 'accepted' ? { acceptedIn: step.acceptedIn } : {}),
    },
    isError: false,
  }
}

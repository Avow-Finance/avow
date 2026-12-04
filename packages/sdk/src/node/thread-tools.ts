import {
  formatUsd,
  type NegotiationMove,
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import { AvowApiError } from '../http.js'
import type { SandboxServices } from '../sandbox/services.js'
import { micros } from '../sandbox/terms.js'
import type { ProposedTerms, ThreadBuyOutcome, ThreadBuyStep } from '../sandbox/thread-buying.js'
import { type CounterChange, ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The MCP server's tools for thread orders: a buyer opening one with its first proposal and seeing
 * it through, and either side's own moves in one, a counter-offer and an acceptance of the open
 * proposal. Each move is checked against the thread and against the agent's own side's mandate
 * before it's signed, and a refusal says which refused and why, with nothing sent.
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
    description:
      "Opens a thread order on the offer a supplier's agent gave you, with your first proposal, and sees it through. Propose only terms your person asked for: the quantity, and a unit_price or lead_hours where the offer opens that term to bargaining, never above the listed price and with a lead time in the offer's band. Left out, each is the offer's own. The proposal is checked against the offer and your mandate before it's signed, and nothing is sent when either refuses it. It then waits on the seller's agent. When the seller counters, it answers with the seller's terms and the move is yours: counter_offer, accept_proposal, or withdraw_order to walk away, each only as your person agreed. Once the thread is agreed, it funds the commitment under your mandate as order does, after checking the seller's agreement carries exactly the agreed terms, and waits for the seller to accept on your lock. An agreed thread is no commitment until that acceptance is on the lock. Each step waits on the other agent, so the tool answers after a while, and this server keeps seeing the thread through while it runs. Call it again with the order's id to read where it got to, which never funds a second commitment. A thread runs 30 minutes at most and takes six proposals and counter-offers between both sides.",
    inputSchema: {
      type: 'object',
      properties: {
        offer: {
          type: 'object',
          description:
            "The offer, whole, as the supplier's agent gave it. Leave it out when you give order",
        },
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
      "Answers the open proposal in a thread order with a counter-offer, on your turn, as the buyer or the seller. Change only what your person asked to change, and only terms the offer opens to bargaining: the unit price, the quantity or the lead time within the offer's band. No move asks more than the offer's listed price. It's checked against the thread and against your own side's mandate before it's signed, and nothing is sent when either refuses it. Avow's mailbox opens a term only where the offer opens it and the seller's newest mandate lets its agent move it, and refuses a counter-offer on any other term. As the buyer, this server then waits on the seller and funds the thread once it's agreed, as negotiate does. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.",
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
      "Accepts the open proposal in a thread order as it stands, on your turn, as the buyer or the seller. It's checked against your own side's mandate before it's signed. Accept only terms your person agreed to. As the buyer, this server then funds the agreed terms under your mandate and waits for the seller to accept on your lock, as negotiate does. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.",
    inputSchema: {
      type: 'object',
      properties: { order: ORDER },
      required: ['order'],
      additionalProperties: false,
    },
  },
] as const

/** A counter-offer's inputs, read where they enter, or the reason they don't read. */
export function readCounterArgs(args: Record<string, unknown>): {
  orderId: string
  change: CounterChange
} {
  const orderId = typeof args.order === 'string' ? args.order.trim() : ''
  if (orderId === '') throw new RangeError('Give the id of the thread order')
  const change: CounterChange = {}
  if (args.unit_price !== undefined) {
    if (typeof args.unit_price !== 'number') {
      throw new RangeError('unit_price is dollars, such as 42.50')
    }
    change.unitPrice = micros(args.unit_price, 'unit price')
  }
  if (args.quantity !== undefined) {
    const q = args.quantity
    if (!Number.isSafeInteger(q) || (q as number) < 1 || (q as number) > SERVICE_QUANTITY_MAX) {
      throw new RangeError(`quantity is a whole number of units, from 1 to ${SERVICE_QUANTITY_MAX}`)
    }
    change.quantity = q as number
  }
  if (args.lead_hours !== undefined) {
    const h = args.lead_hours
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('lead_hours is a number of hours above zero')
    }
    change.leadTime = BigInt(Math.round(h * 3600))
  }
  if (Object.keys(change).length === 0) {
    throw new RangeError('Give the unit_price, quantity or lead_hours you counter with')
  }
  return { orderId, change }
}

/** Where a thread stands after a move, in the words a tool answers with. */
function stands(order: ThreadOrder): string {
  const head = order.thread.moves.at(-1)?.move
  const state = threadStateAt(order.thread, BigInt(Math.floor(Date.now() / 1000))).status
  const terms = head ? `${head.quantity} at ${formatUsd(head.unitPrice)} a unit` : ''
  return `Thread ${order.orderId} stands ${state}, its last move ${terms}.`
}

/** What a refusal says of the check that made it. */
const BY: Record<ThreadMoveRefusal['by'], string> = {
  mandate:
    "Your own side's mandate refused it, so tell your person and don't try to work around it.",
  thread: 'The thread refused it.',
  capacity:
    "The offer has no place left today, so don't counter or accept now. Tell your person, and answer once a place frees, or let the buyer's proposal lapse.",
}

/** A refusal before anything was signed, in words the model can pass on. */
function refused(error: unknown): ToolAnswer | null {
  if (!(error instanceof ThreadMoveRefusal)) return null
  return {
    text: `${error.message} ${BY[error.by]}`,
    structured: { step: null, reason: error.reason, by: error.by },
    isError: true,
  }
}

/** A proposal's terms in words: the units, the unit price and the lead time. */
function termsWords(move: Pick<NegotiationMove, 'quantity' | 'unitPrice' | 'leadTime'>): string {
  const hours = Number(move.leadTime) / 3600
  return `${move.quantity} at ${formatUsd(move.unitPrice)} a unit, delivered within ${hours} hour${hours === 1 ? '' : 's'}`
}

/** How seeing a thread through ended, for now or for good, in the words a tool answers with. */
export function threadOutcomeSentence(outcome: ThreadBuyOutcome): string {
  if (outcome.ok) {
    return `The seller accepted on your lock, so commitment ${outcome.order.thread.moves[0]?.move.commitmentId} exists on the agreed terms.`
  }
  if (outcome.turn === 'buyer') {
    const head = outcome.order.thread.moves.findLast((m) => m.move.kind === 'counter')?.move
    return `The seller countered with ${head ? termsWords(head) : 'other terms'}. The next move is yours: counter_offer, accept_proposal, or withdraw_order to walk away. Make only the move your person agreed to.`
  }
  if (outcome.reason === 'acceptance.missed') {
    return "The seller didn't accept on your lock in time, so the reserve goes back to your business."
  }
  if (outcome.reason === 'order.expired') {
    return 'The thread ran out of time with no answer, and nothing was reserved.'
  }
  return outcome.order.status === 'reserved'
    ? `The thread stopped after it was funded, with reason code ${outcome.reason}.`
    : `The thread ended with reason code ${outcome.reason}, and nothing was reserved.`
}

/** A buyer's first proposal, read where it enters, or the reason it doesn't read. */
export function readProposalArgs(args: Record<string, unknown>): {
  quantity: number
  terms: ProposedTerms
} {
  const quantity = args.quantity === undefined ? 1 : args.quantity
  if (
    !Number.isSafeInteger(quantity) ||
    (quantity as number) < 1 ||
    (quantity as number) > SERVICE_QUANTITY_MAX
  ) {
    throw new RangeError(`quantity is a whole number of units, from 1 to ${SERVICE_QUANTITY_MAX}`)
  }
  const terms: ProposedTerms = {}
  if (args.unit_price !== undefined) {
    if (typeof args.unit_price !== 'number') {
      throw new RangeError('unit_price is dollars, such as 42.50')
    }
    terms.unitPrice = micros(args.unit_price, 'unit price')
  }
  if (args.lead_hours !== undefined) {
    const h = args.lead_hours
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      throw new RangeError('lead_hours is a number of hours above zero')
    }
    terms.leadTime = BigInt(Math.round(h * 3600))
  }
  return { quantity: quantity as number, terms }
}

/**
 * Withdraws a thread order the agent's business opened, with the buyer's decline, and answers with
 * the thread as Avow then holds it, or null when the id names no thread order of the business, so
 * the caller withdraws it as a service order. Any active agent of the business can withdraw one.
 */
export async function withdrawThread(
  mine: SandboxServices,
  orderId: string,
): Promise<ThreadOrder | null> {
  const kept = (await mine.threads()).some((r) => r.orderId === orderId)
  if (!kept) {
    let read: Awaited<ReturnType<SandboxServices['readThread']>>
    try {
      read = await mine.readThread(orderId)
    } catch (error) {
      if (error instanceof AvowApiError && error.status === 404) return null
      throw error
    }
    if (read.order.buyer.businessId !== mine.businessId) return null
  }
  return mine.declineThread(orderId, null)
}

/** The buyer's thread orders this server is seeing through, and how each ended. */
type Run = { ended: ThreadBuyOutcome | null; failed: { error: unknown } | null }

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
  } = {},
) {
  const runs = new Map<string, Run>()
  const carryOn = options.carryOn ?? true

  /** Starts seeing a buyer's thread through, unless this server already is. */
  function see(mine: SandboxServices, orderId: string): Run {
    // A run that ended, for good or at the buyer's turn, is started again on the thread as it stands.
    const running = runs.get(orderId)
    if (running && !running.failed && !running.ended) return running
    const run: Run = { ended: null, failed: null }
    runs.set(orderId, run)
    const every = options.pollEvery ? { pollEvery: options.pollEvery } : {}
    mine.negotiate({ resume: orderId, ...every }).then(
      (outcome) => {
        run.ended = outcome
      },
      (error: unknown) => {
        run.failed = { error }
      },
    )
    return run
  }

  /** Waits a while on a run, then answers with how it ended or where the thread stands. */
  async function answerFor(
    mine: SandboxServices,
    orderId: string,
    run: Run,
    said: string[],
  ): Promise<ToolAnswer> {
    const started = Date.now()
    const wait = options.wait ?? 45_000
    while (!run.ended && !run.failed && Date.now() - started < wait) {
      await new Promise((done) => setTimeout(done, Math.min(500, wait)).unref())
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
      return {
        text: [...said, threadOutcomeSentence(outcome)].join(' '),
        structured: {
          order: orderId,
          status: outcome.order.status,
          ended: outcome.ok ? 'accepted' : outcome.turn === 'buyer' ? null : outcome.reason,
          turn: outcome.ok ? null : outcome.turn,
          moves: outcome.order.thread.moves.length,
          seeingThrough: false,
        },
        isError: false,
      }
    }
    const { order } = await mine.readThread(orderId)
    return {
      text: [
        ...said,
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
      },
      isError: false,
    }
  }

  /** After the buyer's own move, the thread is seen through again, so an agreed one is funded. */
  async function afterMove(mine: SandboxServices, order: ThreadOrder, said: string) {
    const buys = order.buyer.businessId === mine.businessId
    if (!buys) return null
    if (!carryOn) {
      return `${said} Run negotiate ${order.orderId} to wait on the seller and fund the thread once it's agreed.`
    }
    const known = (await mine.threads()).some((r) => r.orderId === order.orderId)
    if (!known) return `${said} This agent didn't open the thread, so it doesn't fund it.`
    see(mine, order.orderId)
    return `${said} This server now waits on the seller, and funds the thread under your mandate once it's agreed. Call negotiate with order ${order.orderId} to read where it got to.`
  }

  return {
    async negotiate(args: Record<string, unknown>): Promise<ToolAnswer> {
      const mine = await services()
      let orderId = typeof args.order === 'string' ? args.order.trim() : ''
      const said: string[] = []
      if (orderId === '') {
        const offer = options.readOffer?.(args.offer) ?? null
        if (!offer) {
          throw new RangeError(
            "Give the offer, whole, as the supplier's agent gave it, or the id of a thread order you opened.",
          )
        }
        const { quantity, terms } = readProposalArgs(args)
        try {
          const opened = await mine.openThread({ offer, quantity, terms })
          orderId = opened.orderId
          const first = opened.thread.moves[0]?.move
          said.push(
            `Opened thread order ${orderId} on ${offer.item.name} from ${offer.supplier}, proposing ${first ? termsWords(first) : 'the listed terms'}. Nothing is reserved yet.`,
          )
        } catch (error) {
          const answer = refused(error)
          if (answer) return answer
          throw error
        }
      } else if (!(await mine.threads()).some((r) => r.orderId === orderId) && !runs.has(orderId)) {
        const { order } = await mine.readThread(orderId)
        return {
          text: `${stands(order)} This agent isn't seeing that thread through, so this is only where it stands.`,
          structured: { order: orderId, status: order.status, seeingThrough: false },
          isError: false,
        }
      }
      // How a run ended is answered once, before a new one is started on the thread.
      const ended = runs.get(orderId)
      const run = ended && (ended.ended || ended.failed) ? ended : see(mine, orderId)
      return answerFor(mine, orderId, run, said)
    },
    async counter(args: Record<string, unknown>): Promise<ToolAnswer> {
      const { orderId, change } = readCounterArgs(args)
      try {
        const mine = await services()
        const order = await mine.counterOffer(orderId, change)
        const said = `Sent a counter-offer in thread ${orderId}. ${stands(order)} Nothing is reserved until the thread is agreed and the buyer reserves.`
        return {
          text: (await afterMove(mine, order, said)) ?? said,
          structured: { order: orderId, step: 'countered', moves: order.thread.moves.length },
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
          structured: { order: orderId, step: 'accepted', moves: order.thread.moves.length },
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
  }
}

/** A thread command's flags as the counter-offer tool's inputs, or the reason they don't read. */
export function readCounterFlags(args: readonly string[]): Record<string, unknown> {
  const [order, ...flags] = args
  if (!order || order.startsWith('--')) throw new RangeError('counter takes <order> and a flag')
  const read: Record<string, unknown> = { order }
  const names: Record<string, string> = {
    '--price': 'unit_price',
    '--quantity': 'quantity',
    '--lead-hours': 'lead_hours',
  }
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i] as string
    const name = names[flag]
    const value = flags[i + 1]
    if (!name) throw new RangeError(`counter doesn't take ${flag}`)
    if (value === undefined || !/^[0-9]+(\.[0-9]+)?$/.test(value)) {
      throw new RangeError(`${flag} takes a number`)
    }
    read[name] = Number(value)
  }
  return read
}

/** Answers a tool would give, printed for a terminal, exiting 1 on a refusal. */
function print(answer: ToolAnswer): void {
  if (answer.isError) {
    console.error(answer.text)
    process.exit(1)
  }
  console.log(answer.text)
}

/** `avow-sandbox counter <order> [--price <dollars>] [--quantity <n>] [--lead-hours <h>]`. */
export async function counterCommand(
  args: readonly string[],
  services: () => Promise<SandboxServices>,
): Promise<void> {
  print(await threadMoveTools(services, { carryOn: false }).counter(readCounterFlags(args)))
}

/** `avow-sandbox accept <order>`, which accepts the open proposal in a thread order. */
export async function acceptCommand(
  args: readonly string[],
  services: () => Promise<SandboxServices>,
): Promise<void> {
  const [order, ...rest] = args
  if (!order || rest.length > 0) throw new RangeError('accept takes <order>')
  print(await threadMoveTools(services, { carryOn: false }).accept({ order }))
}

/** What `negotiate` takes: a thread order to carry on, or an offer file and the first proposal. */
export function readNegotiateFlags(
  args: readonly string[],
): { order: string } | { offer: string; proposal: Record<string, unknown> } {
  const [first, ...rest] = args
  if (first && !first.startsWith('--')) {
    if (rest.length > 0) throw new RangeError('negotiate <order> takes nothing more')
    return { order: first }
  }
  const names: Record<string, string> = {
    '--quantity': 'quantity',
    '--price': 'unit_price',
    '--lead-hours': 'lead_hours',
  }
  let offer: string | null = null
  const proposal: Record<string, unknown> = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) throw new RangeError(`${flag} needs a value`)
    if (flag === '--offer') {
      offer = value
      continue
    }
    const name = names[flag]
    if (!name) throw new RangeError(`negotiate doesn't take ${flag}`)
    if (!/^[0-9]+(\.[0-9]+)?$/.test(value)) throw new RangeError(`${flag} takes a number`)
    proposal[name] = Number(value)
  }
  if (!offer) throw new RangeError('negotiate needs --offer, the file the supplier gave you')
  return { offer, proposal }
}

/**
 * `avow-sandbox negotiate --offer <file> [--quantity n] [--price <dollars>] [--lead-hours <h>]`,
 * or `negotiate <order>` to carry on a thread this agent opened. It prints each step, and exits 1
 * when the proposal is refused or the thread ends with nothing committed.
 */
export async function negotiateCommand(
  args: readonly string[],
  o: {
    services: () => Promise<SandboxServices>
    readOffer: (file: string) => ServiceOfferVersion
    signal?: AbortSignal
  },
): Promise<void> {
  const read = readNegotiateFlags(args)
  const mine = await o.services()
  const onStep = (step: ThreadBuyStep) => {
    if (step.step === 'opened')
      console.log(`Opened thread order ${step.order.orderId}. ${stands(step.order)}`)
    else if (step.step === 'agreed') console.log('Agreed. Checking the terms and funding them.')
    else if (step.step === 'reserved') console.log('Funded. Waiting for the seller to accept.')
    else console.log('Accepted.')
  }
  let outcome: ThreadBuyOutcome
  try {
    outcome = await mine.negotiate({
      ...('order' in read
        ? { resume: read.order }
        : { offer: o.readOffer(read.offer), ...readProposalArgs(read.proposal) }),
      onStep,
      ...(o.signal ? { signal: o.signal } : {}),
    })
  } catch (error) {
    const answer = refused(error)
    if (!answer) throw error
    return print(answer)
  }
  const said = threadOutcomeSentence(outcome)
  if (!outcome.ok && outcome.turn === 'buyer') {
    console.log(
      said
        .replace(
          'counter_offer, accept_proposal, or withdraw_order',
          'counter, accept, or withdraw',
        )
        .concat(` Then run negotiate ${outcome.order.orderId} to carry it on.`),
    )
    return
  }
  print({ text: said, structured: {}, isError: !outcome.ok })
}

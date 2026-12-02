import {
  formatUsd,
  SERVICE_QUANTITY_MAX,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import type { SandboxServices } from '../sandbox/services.js'
import { micros } from '../sandbox/terms.js'
import { type CounterChange, ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The MCP server's tools for an agent's own moves in a thread order: a counter-offer, and an
 * acceptance of the open proposal. Each is checked against the thread and against the agent's own
 * side's mandate before it's signed, and a refusal says which refused and why, with nothing sent.
 */

const ORDER = { type: 'string', description: 'The id of the thread order' } as const

export const THREAD_MOVE_TOOLS = [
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
      "Answers the open proposal in a thread order with a counter-offer, on your turn, as the buyer or the seller. Change only what your person asked to change, and only terms the offer opens to bargaining: the unit price, the quantity or the lead time within the offer's band. No move asks more than the offer's listed price. It's checked against the thread and against your own side's mandate before it's signed, and nothing is sent when either refuses it. Avow's mailbox opens a term only where the offer opens it and the seller's newest mandate lets its agent move it, and refuses a counter-offer on any other term. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.",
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
      "Accepts the open proposal in a thread order as it stands, on your turn, as the buyer or the seller. It's checked against your own side's mandate before it's signed. Accept only terms your person agreed to. An agreed thread is no commitment until the seller's acceptance is on the buyer's lock, and the buyer still reserves before that.",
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

export function threadMoveTools(services: () => Promise<SandboxServices>) {
  return {
    async counter(args: Record<string, unknown>): Promise<ToolAnswer> {
      const { orderId, change } = readCounterArgs(args)
      try {
        const order = await (await services()).counterOffer(orderId, change)
        return {
          text: `Sent a counter-offer in thread ${orderId}. ${stands(order)} Nothing is reserved until the thread is agreed and the buyer reserves.`,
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
        const order = await (await services()).acceptProposal(orderId)
        return {
          text: `Accepted the proposal in thread ${orderId}. ${stands(order)} An agreed thread is no commitment until the seller's acceptance is on the buyer's lock.`,
          structured: { order: orderId, step: 'accepted', moves: order.thread.moves.length },
          isError: false,
        }
      } catch (error) {
        const answer = refused(error)
        if (answer) return answer
        throw error
      }
    },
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
  print(await threadMoveTools(services).counter(readCounterFlags(args)))
}

/** `avow-sandbox accept <order>`, which accepts the open proposal in a thread order. */
export async function acceptCommand(
  args: readonly string[],
  services: () => Promise<SandboxServices>,
): Promise<void> {
  const [order, ...rest] = args
  if (!order || rest.length > 0) throw new RangeError('accept takes <order>')
  print(await threadMoveTools(services).accept({ order }))
}

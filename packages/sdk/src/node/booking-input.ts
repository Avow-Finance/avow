import {
  GPU_RESERVATION,
  type GpuBookingRequest,
  isApprovalRequestId,
  SERVICE,
  type ServiceBookingRequest,
} from '@avow-finance/spec'
import { micros } from '../sandbox/terms.js'

/**
 * Where a booking a person confirms enters the MCP server. Each tool call's arguments become a
 * typed request here, or are refused with a sentence the model can act on, so nothing past this
 * file reads a raw argument.
 */

/** The inputs that make a GPU booking one the person has to confirm, beside the plain path's. */
export const CONSTRAINT_INPUTS = [
  'startAt',
  'gpus',
  'region',
  'maxPricePerGpuHour',
  'maxTotal',
] as const

/** Whether a call names any constraint, which takes it down the confirmation path. */
export const namesConstraints = (args: Record<string, unknown>): boolean =>
  CONSTRAINT_INPUTS.some((k) => args[k] !== undefined)

/** The inputs that take an order down the confirmation path. */
export const ORDER_CONSTRAINT_INPUTS = ['deliverBy', 'maxUnitPrice', 'maxTotal'] as const

/** Whether an order names any constraint, which takes it to a card the person confirms. */
export const orderNamesConstraints = (args: Record<string, unknown>): boolean =>
  ORDER_CONSTRAINT_INPUTS.some((k) => args[k] !== undefined)

/** A GPU request read from a tool call, with the person's zone and the supplier they named. */
export interface ReadGpuRequest {
  request: GpuBookingRequest
  /** An IANA zone such as Asia/Tokyo, or UTC when the call named none. */
  zone: string
  /** The supplier named beside the constraints, which narrows the quotes to it, or null. */
  supplier: string | null
}

/**
 * Reads a tool call's constraints into a GPU booking request, refusing anything it can't hold
 * terms to. `startAt` has to be an exact time with its offset, since "tomorrow at 6pm" means
 * nothing without the person's zone, and the agent works that out before it calls. The count, the
 * length and the models are required, since a default would choose for the person.
 */
export function readGpuRequest(args: Record<string, unknown>, now: bigint): ReadGpuRequest {
  if (args.offer !== undefined) {
    throw new RangeError('Constraints such as startAt are for a GPU booking, not an order')
  }
  if (args.reserve !== undefined) {
    throw new RangeError(
      'Give a reserve for a plain booking, or constraints such as startAt and maxTotal for one your person confirms, not both. A booking with constraints takes the reserve its offer sets.',
    )
  }
  const startAt = exactTime(args.startAt, 'startAt', now)
  const zone = readZone(args)
  if (args.hours === undefined || args.count === undefined) {
    throw new RangeError(
      'A booking your person confirms needs count and hours. Ask your person how many GPUs and for how long, and never choose either for them',
    )
  }
  const hours = args.hours
  const seconds = typeof hours === 'number' ? Math.round(hours * 3600) : Number.NaN
  if (!Number.isFinite(seconds) || seconds < 60 || seconds > 7 * 24 * 3600) {
    throw new RangeError('hours has to be from a minute to a week, such as 3')
  }
  const count = args.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1024) {
    throw new RangeError('count has to be a whole number of GPUs from 1 to 1024')
  }
  const request: GpuBookingRequest = {
    template: GPU_RESERVATION,
    startAt,
    duration: BigInt(seconds),
    count,
    gpus: gpuList(args),
  }
  const region = optionalText(args.region, 'region', 'name a region, such as us-east')
  if (region !== null) request.region = region
  const perHour = dollarsOf(args, 'maxPricePerGpuHour')
  const total = dollarsOf(args, 'maxTotal')
  if (perHour !== undefined) request.maxPricePerGpuHour = perHour
  if (total !== undefined) request.maxTotal = total
  const supplier = optionalText(args.supplier, 'supplier', "be a supplier's business id")
  return { request, zone, supplier }
}

/**
 * Reads an order's constraints into a service booking request. The quantity is required, since a
 * default would choose for the person, and a delivery date has to be an exact time with its offset.
 */
export function readServiceRequest(
  args: Record<string, unknown>,
  now: bigint,
): { request: ServiceBookingRequest; zone: string } {
  const quantity = args.quantity
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
    throw new RangeError(
      'An order your person confirms needs the quantity they asked for, a whole number of units. Ask them, and never choose it for them',
    )
  }
  const zone = readZone(args)
  const request: ServiceBookingRequest = { template: SERVICE, quantity }
  if (args.deliverBy !== undefined) request.deliverBy = exactTime(args.deliverBy, 'deliverBy', now)
  const unit = dollarsOf(args, 'maxUnitPrice')
  const total = dollarsOf(args, 'maxTotal')
  if (unit !== undefined) request.maxUnitPrice = unit
  if (total !== undefined) request.maxTotal = total
  return { request, zone }
}

/** A pending booking's id as `book` and `order` give it. */
const PENDING_ID = /^bk_[0-9a-f]{12}$/

/**
 * What `confirm_booking` was asked to book: a card's id and the option picked, or none, or a
 * booking the administrator approved, by the id of the request the agent filed for it.
 */
export type ReadConfirm =
  | {
      kind: 'card'
      pending: string
      /** The option picked, numbered from 1, or null when the call named none. */
      choice: number | null
    }
  | { kind: 'approved'; request: string }

/**
 * Reads a `confirm_booking` call, refusing an id no card could have, a choice that isn't one, a
 * request id that isn't one, or a call that names both a card and a request.
 */
export function readConfirm(args: Record<string, unknown>): ReadConfirm {
  if (args.request !== undefined) {
    if (args.pending !== undefined || args.choice !== undefined) {
      throw new RangeError("Give a card's pending id or an approved request's id, never both")
    }
    const request = typeof args.request === 'string' ? args.request.trim() : ''
    if (!isApprovalRequestId(request)) {
      throw new RangeError(
        'request has to be the request id book answered with when it asked your administrator, so nothing was booked',
      )
    }
    return { kind: 'approved', request }
  }
  const pending = typeof args.pending === 'string' ? args.pending.trim() : ''
  if (!PENDING_ID.test(pending)) {
    throw new RangeError(
      'pending has to be the id a card gave, such as bk_1a2b3c4d5e6f, so nothing was booked',
    )
  }
  const choice = args.choice
  if (choice === undefined) return { kind: 'card', pending, choice: null }
  if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 1) {
    throw new RangeError('choice has to be an option number from the card, from 1 up')
  }
  return { kind: 'card', pending, choice }
}

function gpuList(args: Record<string, unknown>): GpuBookingRequest['gpus'] {
  if (args.gpus === undefined && args.gpu === undefined) {
    throw new RangeError(
      'A booking your person confirms needs the GPU models they accept. Ask them which, and never choose one for them',
    )
  }
  const given: unknown = args.gpus ?? [args.gpu]
  if (
    !Array.isArray(given) ||
    given.length === 0 ||
    given.length > 16 ||
    !given.every((g): g is string => typeof g === 'string' && /^[A-Za-z0-9-]{1,32}$/.test(g))
  ) {
    throw new RangeError('gpus has to list one to 16 GPU models, such as ["H100", "H200"]')
  }
  const [first, ...rest] = given as string[]
  return [first as string, ...rest]
}

/** A text argument with something in it, trimmed, or null when the call left it out. */
function optionalText(v: unknown, key: string, rule: string): string | null {
  if (v === undefined) return null
  if (typeof v !== 'string' || v.trim() === '') throw new RangeError(`${key} has to ${rule}`)
  return v.trim()
}

/** An amount in dollars from a tool call, in micros, or undefined when the call gave none. */
export function dollarsOf(args: Record<string, unknown>, key: string): bigint | undefined {
  const v = args[key]
  if (v === undefined) return undefined
  if (typeof v !== 'number') throw new RangeError(`${key} has to be dollars, such as 3`)
  return micros(v, key)
}

/**
 * An exact time with its offset, such as 2026-11-30T18:00:00+09:00 or ...Z: the date, the hours
 * and minutes, the seconds when given, and the offset's sign, hours and minutes.
 */
const EXACT_TIME =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/

/**
 * An exact future time from a tool call, in unix seconds. A date the calendar doesn't hold, such
 * as 2026-02-30 or T24:00, is refused, since the moment it parses to has to write back, at the
 * input's own offset, as the same date and time.
 */
export function exactTime(v: unknown, key: string, now: bigint): bigint {
  const m = typeof v === 'string' ? EXACT_TIME.exec(v) : null
  if (typeof v !== 'string' || !m) {
    throw new RangeError(
      `${key} has to be an exact time with its offset, such as 2026-11-30T18:00:00+09:00 for 6pm in Tokyo`,
    )
  }
  const ms = Date.parse(v)
  const offset = m[4] === 'Z' ? 0 : (m[5] === '-' ? -1 : 1) * (Number(m[6]) * 60 + Number(m[7]))
  const local = Number.isFinite(ms) ? new Date(ms + offset * 60_000).toISOString() : ''
  const same =
    Math.abs(offset) <= 18 * 60 &&
    local.slice(0, 10) === m[1] &&
    local.slice(11, 16) === m[2] &&
    local.slice(17, 19) === (m[3] ?? '00')
  if (!same) throw new RangeError(`${key} ${v} isn't a time the calendar holds`)
  const at = BigInt(Math.floor(ms / 1000))
  if (at <= now) throw new RangeError(`${key} ${v} has already passed`)
  return at
}

/** The person's IANA zone from a tool call, UTC when it named none. */
function readZone(args: Record<string, unknown>): string {
  const zone = args.timeZone === undefined ? 'UTC' : args.timeZone
  if (typeof zone !== 'string' || !isZone(zone)) {
    throw new RangeError('timeZone has to be an IANA time zone, such as Asia/Tokyo')
  }
  return zone
}

function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

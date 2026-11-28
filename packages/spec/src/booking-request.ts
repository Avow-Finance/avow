import { GPU_RESERVATION, gpuWindowPrice } from './gpu-reservation.js'
import { JOB } from './job.js'
import type { ReasonCode } from './reasons.js'
import { SERVICE, servicePrice } from './service.js'
import type { ChainedTerms, Terms } from './types.js'

/**
 * What a person asked their agent to book, as the agent understood it, before any terms exist. The
 * agent turns words such as "4 H100s under $3 an hour, tomorrow at 6pm JST" into one, the SDK holds
 * every quote to it before signing, and the confirmation card shows it beside the terms. Amounts
 * are micros and times unix seconds. A limit left out is one the person didn't set.
 *
 * It's the agent's own record of the ask. Nothing signs it, and no supplier or Avow reads it.
 */
export type BookingRequest = GpuBookingRequest | ServiceBookingRequest | JobBookingRequest

/** A booking of GPU capacity for a window. */
export interface GpuBookingRequest {
  template: typeof GPU_RESERVATION
  /** When the window has to start. */
  startAt: bigint
  /** How long the window has to last at least, in seconds. */
  duration: bigint
  count: number
  /**
   * The GPU models the person accepts, at least one. Memory isn't stated in GPU reservation terms,
   * so "80GB" becomes the models that have it, and the card says the terms don't state memory.
   */
  gpus: readonly [string, ...string[]]
  region?: string
  maxPricePerGpuHour?: bigint
  maxTotal?: bigint
}

/** An order of a number of units of a service from an offer. */
export interface ServiceBookingRequest {
  template: typeof SERVICE
  quantity: number
  /** The latest delivery the person accepts. */
  deliverBy?: bigint
  maxUnitPrice?: bigint
  maxTotal?: bigint
}

/** A job from an offer, for one fixed price. */
export interface JobBookingRequest {
  template: typeof JOB
  /** The latest delivery the person accepts. */
  deliverBy?: bigint
  maxTotal?: bigint
}

/**
 * Why terms don't carry out a booking request. Each says which part of what the person asked the
 * terms break, and the SDK refuses with it before it signs anything.
 */
export const BOOKING_REASONS = [
  'booking.request_invalid',
  'booking.template_mismatch',
  'booking.model_not_accepted',
  'booking.count_mismatch',
  'booking.region_mismatch',
  'booking.start_mismatch',
  'booking.duration_short',
  'booking.window_too_long',
  'booking.quantity_mismatch',
  'booking.delivery_late',
  'booking.over_unit_price',
  'booking.over_total',
  'booking.terms_changed',
] as const satisfies readonly ReasonCode[]
export type BookingReason = (typeof BOOKING_REASONS)[number]

/**
 * How much longer than asked a GPU window may run, in seconds, fifteen minutes. A supplier can hold
 * GPUs a little past the end, and the person pays for the whole window, so anything longer than
 * this is a different booking from the one they asked for, whatever its total.
 */
export const MAX_WINDOW_OVERRUN = 15n * 60n

/** The most offers a confirmation card shows, so a person compares a few and the agent picks none. */
export const MAX_BOOKING_CHOICES = 3

/**
 * How long a pending booking stands before the person's Confirm needs a fresh card, in seconds. An
 * offer's own expiry cuts it shorter.
 */
export const PENDING_BOOKING_TTL = 300n

/**
 * What every confirmation card says about who holds the person to it. A tap in a chat signs
 * nothing, so the agent's SDK is the only layer that waits for it, and the card says so.
 */
export const CHAT_CONFIRMATION_ENFORCEMENT =
  'Your agent asks before booking. This is not a signature and Avow does not check it.'

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const positiveInteger = (n: number) => Number.isSafeInteger(n) && n >= 1

/** Whether a request is one an agent can hold terms to, or the reason it isn't. */
export function bookingRequestProblem(r: BookingRequest): 'booking.request_invalid' | null {
  const limits = [r.maxTotal, 'maxPricePerGpuHour' in r ? r.maxPricePerGpuHour : undefined]
  if ('maxUnitPrice' in r) limits.push(r.maxUnitPrice)
  if (limits.some((l) => l !== undefined && l <= 0n)) return 'booking.request_invalid'
  switch (r.template) {
    case GPU_RESERVATION:
      return positiveInteger(r.count) &&
        r.duration > 0n &&
        r.startAt > 0n &&
        r.gpus.length > 0 &&
        r.gpus.every((g) => g.trim() !== '') &&
        (r.region === undefined || r.region.trim() !== '')
        ? null
        : 'booking.request_invalid'
    case SERVICE:
      return positiveInteger(r.quantity) ? null : 'booking.request_invalid'
    case JOB:
      return null
  }
}

/** A booking's whole price in micros, under any template, as the card shows it as the total. */
export function bookingTotal(terms: Terms | ChainedTerms): bigint {
  switch (terms.template) {
    case GPU_RESERVATION:
      return gpuWindowPrice(
        terms.consideration.amount,
        terms.subject.resource.count,
        terms.subject.windowDuration,
      )
    case SERVICE:
      return servicePrice(terms)
    case JOB:
      return terms.consideration.amount
  }
}

/**
 * Why terms don't carry out what the person asked, or null when they do. A GPU reservation has to
 * start when asked, last at least as long and at most `MAX_WINDOW_OVERRUN` longer, hold the count
 * asked of an accepted model in the region asked, and stay within the rate and the total. A
 * service order has to take the quantity asked and deliver in time, within the unit price and the
 * total, and a job has to deliver in time within the total. It reads only the request and the
 * terms, so a quote and the booking agree.
 */
export function bookingRequestMismatch(
  r: BookingRequest,
  terms: Terms | ChainedTerms,
): BookingReason | null {
  const invalid = bookingRequestProblem(r)
  if (invalid) return invalid
  if (terms.template !== r.template) return 'booking.template_mismatch'
  const overTotal = r.maxTotal !== undefined && bookingTotal(terms) > r.maxTotal
  switch (terms.template) {
    case GPU_RESERVATION: {
      const g = r as GpuBookingRequest
      const { resource, windowStart, windowDuration } = terms.subject
      if (!g.gpus.some((m) => sameName(m, resource.gpu))) return 'booking.model_not_accepted'
      if (resource.count !== g.count) return 'booking.count_mismatch'
      if (g.region !== undefined && !sameName(g.region, resource.region)) {
        return 'booking.region_mismatch'
      }
      if (windowStart !== g.startAt) return 'booking.start_mismatch'
      if (windowDuration < g.duration) return 'booking.duration_short'
      if (windowDuration > g.duration + MAX_WINDOW_OVERRUN) return 'booking.window_too_long'
      if (g.maxPricePerGpuHour !== undefined && terms.consideration.amount > g.maxPricePerGpuHour) {
        return 'booking.over_unit_price'
      }
      break
    }
    case SERVICE: {
      const s = r as ServiceBookingRequest
      if (terms.subject.quantity !== s.quantity) return 'booking.quantity_mismatch'
      if (s.deliverBy !== undefined && terms.subject.delivery.by > s.deliverBy) {
        return 'booking.delivery_late'
      }
      if (s.maxUnitPrice !== undefined && terms.consideration.amount > s.maxUnitPrice) {
        return 'booking.over_unit_price'
      }
      break
    }
    case JOB: {
      const j = r as JobBookingRequest
      if (j.deliverBy !== undefined && terms.subject.deliverBy > j.deliverBy) {
        return 'booking.delivery_late'
      }
      break
    }
  }
  return overTotal ? 'booking.over_total' : null
}

/** One quote an agent found for a request: the terms it would sign and who would accept them. */
export interface BookingQuote<T extends Terms | ChainedTerms = Terms | ChainedTerms> {
  /** The supplier's business id. */
  supplier: string
  /** The supplier's id for the offer, which names it on the card. */
  offer: string
  terms: T
}

/** When a quote's commitment starts: a GPU window's start, a job's start, or a service's delivery. */
export function bookingStart(terms: Terms | ChainedTerms): bigint {
  switch (terms.template) {
    case GPU_RESERVATION:
      return terms.subject.windowStart
    case SERVICE:
      return terms.subject.delivery.by
    case JOB:
      return terms.subject.startsAt
  }
}

/** Orders two strings by their code units, the same on every machine and in every locale. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The quotes that carry out a request, ranked by total price, then start, then supplier and offer,
 * at most `MAX_BOOKING_CHOICES` of them. One fit gives one. The agent shows them all and picks none.
 */
export function rankBookingQuotes<Q extends BookingQuote>(
  r: BookingRequest,
  quotes: readonly Q[],
): Q[] {
  const fits = quotes.filter((q) => bookingRequestMismatch(r, q.terms) === null)
  const order = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0)
  return fits
    .map((q) => ({ q, total: bookingTotal(q.terms), start: bookingStart(q.terms) }))
    .sort(
      (a, b) =>
        order(a.total, b.total) ||
        order(a.start, b.start) ||
        byText(a.q.supplier, b.q.supplier) ||
        byText(a.q.offer, b.q.offer),
    )
    .slice(0, MAX_BOOKING_CHOICES)
    .map(({ q }) => q)
}

/**
 * The closest any quote came to the request, for an answer that found nothing fitting: the reason
 * the most quotes share, or null when there were no quotes.
 */
export function commonMismatch(
  r: BookingRequest,
  quotes: readonly BookingQuote[],
): BookingReason | null {
  const counts = new Map<BookingReason, number>()
  for (const q of quotes) {
    const reason = bookingRequestMismatch(r, q.terms)
    if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  let best: BookingReason | null = null
  for (const [reason, n] of counts) if (best === null || n > (counts.get(best) ?? 0)) best = reason
  return best
}

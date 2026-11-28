import type { Address } from 'viem'
import type { ReasonCode } from './reasons.js'
import { isText } from './text.js'
import {
  AMOUNT_DECIMALS,
  type ChainedTermsOf,
  type Currency,
  type RemedyCharge,
  TERMS_VERSION,
  type TermsOf,
} from './types.js'

/**
 * The first template, a reservation of GPU capacity for a window of time. It's the only part of
 * the terms that knows what a GPU is. Its meaning is fixed, and a change of meaning would be
 * `gpu-reservation/2`.
 */
export const GPU_RESERVATION = 'gpu-reservation/1' as const

/**
 * The mandate category every GPU reservation falls under, which its terms agreement and reserve
 * request name. A mandate allows GPU reservations by naming it, and GPU reservation terms under any
 * other category are refused as `terms.category_mismatch`.
 */
export const COMPUTE_CATEGORY = 'compute' as const

/** The unit a GPU reservation's rate is charged per. */
export const GPU_HOUR = 'gpu-hour'

/** What a GPU reservation promises: the capacity and the window it's held for. */
export interface GpuSubject {
  resource: { gpu: string; count: number; region: string; sku: string }
  windowStart: bigint
  windowDuration: bigint
}

/**
 * What `count` GPUs cost for a window of `seconds` at a rate per GPU-hour, in micros, rounded down
 * to a whole micro. An offer's quote and a reservation's price both read it, so the two agree.
 */
export const gpuWindowPrice = (perGpuHour: bigint, count: number, seconds: bigint): bigint =>
  (perGpuHour * BigInt(count) * seconds) / 3600n

/** GPU reservation terms. Usage is charged per GPU-hour and paid like any other purchase. */
export type GpuReservationTerms = TermsOf<GpuSubject, typeof GPU_RESERVATION>

/** Version 3 GPU reservation terms, for a reservation that relies on other bookings. */
export type ChainedGpuReservationTerms = ChainedTermsOf<GpuSubject, typeof GPU_RESERVATION>

/** What a booking states, in micros and unix seconds, before the template builds its terms. */
export interface GpuReservationInput {
  resource: GpuSubject['resource']
  currency: Currency
  windowStart: bigint
  windowDuration: bigint
  /** The last moment the supplier can accept, the window's start when left out. */
  acceptBy?: bigint
  pricePerGpuHour: bigint
  freeCancelBy: bigint
  lateCancellation: bigint
  noShow: bigint
  /** How long after the window starts the buyer can still start before it's a no-show. */
  gracePeriod: bigint
  chargeDeadline: bigint
  contestWindow: bigint
  releaseDate: bigint
  arbiter: Address
  day90SupplierShareBps: number
}

/**
 * Builds GPU reservation terms. A late cancellation can be charged from the free-cancellation
 * deadline and a no-show once the grace period after the window's start has passed. A charge set
 * to zero is left out, and the reserve is the largest charge.
 */
export function gpuReservationTerms(input: GpuReservationInput): GpuReservationTerms {
  const charges: RemedyCharge[] = []
  if (input.lateCancellation > 0n) {
    charges.push({
      kind: 'lateCancellation',
      amount: input.lateCancellation,
      earliest: input.freeCancelBy,
    })
  }
  if (input.noShow > 0n) {
    charges.push({
      kind: 'noShow',
      amount: input.noShow,
      earliest: input.windowStart + input.gracePeriod,
    })
  }
  const reserve = input.lateCancellation > input.noShow ? input.lateCancellation : input.noShow
  return {
    version: TERMS_VERSION,
    template: GPU_RESERVATION,
    currency: input.currency,
    amountDecimals: AMOUNT_DECIMALS,
    subject: {
      resource: { ...input.resource },
      windowStart: input.windowStart,
      windowDuration: input.windowDuration,
    },
    consideration: { kind: 'rate', amount: input.pricePerGpuHour, unit: GPU_HOUR },
    remedies: {
      acceptBy: input.acceptBy ?? input.windowStart,
      freeCancelBy: input.freeCancelBy,
      charges,
      chargeDeadline: input.chargeDeadline,
    },
    resolution: {
      contestWindow: input.contestWindow,
      arbiter: input.arbiter,
      day90SupplierShareBps: input.day90SupplierShareBps,
    },
    backing: { kind: 'reserve', side: 'buyer', amount: reserve, releaseDate: input.releaseDate },
  }
}

/**
 * The template's own rules, which a reader checks after the core's. The resource names a GPU,
 * a positive count, a region and a SKU, the rate is per GPU-hour and the window has a length.
 * Free cancellation and acceptance end by the window's start, and the window ends by the charge
 * deadline. A late cancellation is chargeable from the free-cancellation deadline, and a no-show
 * from the window's start or later.
 */
export function validateGpuReservation(
  t: Pick<GpuReservationTerms, 'subject' | 'consideration' | 'remedies'>,
): ReasonCode | null {
  const { subject: s, remedies: r, consideration: c } = t
  const subject = gpuSubjectProblem(s)
  // A wrong resource or consideration is reported before a window with no length.
  if (subject === 'terms.template_invalid') return subject
  if (c.kind !== 'rate' || c.unit !== GPU_HOUR) return 'terms.template_invalid'
  if (subject) return subject
  const windowEnd = s.windowStart + s.windowDuration
  if (r.freeCancelBy > s.windowStart || r.acceptBy > s.windowStart) {
    return 'terms.deadlines_out_of_order'
  }
  if (windowEnd > r.chargeDeadline) return 'terms.deadlines_out_of_order'
  for (const charge of r.charges) {
    if (charge.kind === 'lateCancellation' && charge.earliest !== r.freeCancelBy) {
      return 'terms.template_invalid'
    }
    if (charge.kind === 'noShow' && charge.earliest < s.windowStart) {
      return 'terms.deadlines_out_of_order'
    }
  }
  return null
}

/**
 * What's wrong with a GPU reservation's subject on its own, or null when nothing is. The resource
 * names a GPU, a positive count, a region and a SKU, and the window's start and length are whole
 * numbers (`terms.template_invalid`), and the window has a length (`terms.deadlines_out_of_order`).
 * A subject of any other shape is refused here, so nothing that reads it after this throws.
 */
export function gpuSubjectProblem(s: GpuSubject): ReasonCode | null {
  const r: Partial<GpuSubject['resource']> | undefined = s?.resource
  if (typeof r !== 'object' || r === null) return 'terms.template_invalid'
  const { gpu, count, region, sku } = r
  if (!isText(gpu) || !isText(region) || !isText(sku)) return 'terms.template_invalid'
  if (!Number.isSafeInteger(count) || (count as number) <= 0) return 'terms.template_invalid'
  if (typeof s.windowStart !== 'bigint' || typeof s.windowDuration !== 'bigint') {
    return 'terms.template_invalid'
  }
  return s.windowDuration > 0n ? null : 'terms.deadlines_out_of_order'
}

/**
 * Whether a reservation fits inside a reservation it relies on. It asks for no more GPUs, of the
 * same GPU and in the same region, and its window starts no earlier and ends no later. The SKU
 * isn't compared, since a reseller can sell part of what it booked under its own SKU. Each pair is
 * judged on its own, so two reservations that each fit inside the same one both pass. A subject
 * `gpuSubjectProblem` refuses fits nowhere and holds nothing, so asking for no GPUs or for a window
 * with no length never fits.
 */
export function gpuSubjectFits(inner: GpuSubject, outer: GpuSubject): boolean {
  if (gpuSubjectProblem(inner) || gpuSubjectProblem(outer)) return false
  const a = inner.resource
  const b = outer.resource
  return (
    a.gpu === b.gpu &&
    a.region === b.region &&
    a.count <= b.count &&
    inner.windowStart >= outer.windowStart &&
    inner.windowStart + inner.windowDuration <= outer.windowStart + outer.windowDuration
  )
}

/** How long after the window starts a no-show becomes chargeable, or null with no such charge. */
export function gpuGracePeriod(t: GpuReservationTerms): bigint | null {
  const noShow = t.remedies.charges.find((c) => c.kind === 'noShow')
  return noShow ? noShow.earliest - t.subject.windowStart : null
}

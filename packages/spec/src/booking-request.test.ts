import { describe, expect, it } from 'vitest'
import {
  BOOKING_REASONS,
  type BookingQuote,
  bookingRequestMismatch,
  bookingRequestProblem,
  bookingTotal,
  CHAT_CONFIRMATION_ENFORCEMENT,
  commonMismatch,
  type GpuBookingRequest,
  MAX_BOOKING_CHOICES,
  MAX_WINDOW_OVERRUN,
  rankBookingQuotes,
} from './booking-request.js'
import { computeOfferTerms } from './compute-offers.js'
import { demoComputeOffers, dollars, testnetDemoJobTerms } from './demo.js'
import { GPU_RESERVATION, type GpuReservationTerms } from './gpu-reservation.js'
import { JOB } from './job.js'
import { REASON_CODES } from './reasons.js'
import { SERVICE, type ServiceOfferVersion, serviceOfferTerms } from './service.js'
import { ARBITER, NOW, START } from './test-helpers.js'

const settlement = { arbiter: ARBITER, day90SupplierShareBps: 5_000 }
const HOUR = 3600n

const listing = demoComputeOffers({ startsAt: START, deliverBy: START + 3n * HOUR, listedAt: NOW })
const offer = (id: string) => listing.offers.find((o) => o.id === id) as (typeof listing.offers)[0]
const quote = (id: string, gpus = 4): BookingQuote<GpuReservationTerms> => ({
  supplier: listing.supplier,
  offer: id,
  terms: computeOfferTerms(offer(id), gpus, settlement),
})

/** "4 H100s for three hours from START, under $3 an hour or $500 total, in the demo region". */
const ask: GpuBookingRequest = {
  template: GPU_RESERVATION,
  startAt: START,
  duration: 3n * HOUR,
  count: 4,
  gpus: ['H100', 'H200'],
  region: 'demo',
  maxPricePerGpuHour: dollars(3),
  maxTotal: dollars(500),
}

const withResource = (
  t: GpuReservationTerms,
  change: Partial<GpuReservationTerms['subject']['resource']>,
): GpuReservationTerms => ({
  ...t,
  subject: { ...t.subject, resource: { ...t.subject.resource, ...change } },
})

describe('a GPU booking request held to terms', () => {
  const terms = quote('h100-flex').terms
  const { maxTotal: _total, ...askNoTotal } = ask

  it('passes terms that carry out every part of it, with model and region in any case', () => {
    expect(bookingRequestMismatch(ask, terms)).toBeNull()
    expect(bookingRequestMismatch({ ...ask, gpus: ['h100'], region: 'DEMO' }, terms)).toBeNull()
  })

  it('refuses each part the terms break, with its own code', () => {
    const cases: [GpuReservationTerms, GpuBookingRequest, string][] = [
      [withResource(terms, { gpu: 'A100' }), ask, 'booking.model_not_accepted'],
      [withResource(terms, { count: 8 }), ask, 'booking.count_mismatch'],
      [withResource(terms, { region: 'eu-west' }), ask, 'booking.region_mismatch'],
      [terms, { ...ask, startAt: START + 60n }, 'booking.start_mismatch'],
      [terms, { ...ask, duration: 4n * HOUR }, 'booking.duration_short'],
      // A day-long window doesn't carry out a three-hour ask, even with no total to catch it.
      [terms, { ...askNoTotal, duration: HOUR }, 'booking.window_too_long'],
      [terms, { ...ask, maxPricePerGpuHour: dollars(1) }, 'booking.over_unit_price'],
      [terms, { ...ask, maxTotal: dollars(10) }, 'booking.over_total'],
    ]
    for (const [t, r, code] of cases) expect(bookingRequestMismatch(r, t)).toBe(code)
  })

  it('takes a window up to fifteen minutes longer than asked, and no longer', () => {
    const longer = (extra: bigint) => ({
      ...askNoTotal,
      duration: terms.subject.windowDuration - extra,
    })
    expect(bookingRequestMismatch(longer(MAX_WINDOW_OVERRUN), terms)).toBeNull()
    expect(bookingRequestMismatch(longer(MAX_WINDOW_OVERRUN + 1n), terms)).toBe(
      'booking.window_too_long',
    )
  })

  it('takes a window longer than asked, and counts it whole in the total', () => {
    // The demo supplier holds the GPUs five minutes past the asked end.
    expect(terms.subject.windowDuration).toBe(3n * HOUR + 300n)
    expect(bookingTotal(terms)).toBe((1_600_000n * 4n * (3n * HOUR + 300n)) / HOUR)
  })

  it('leaves a limit the person never set unchecked', () => {
    const { region: _r, maxPricePerGpuHour: _p, maxTotal: _t, ...bare } = ask
    expect(bookingRequestMismatch(bare, withResource(terms, { region: 'anywhere' }))).toBeNull()
  })

  it('refuses a request with nothing to hold terms to', () => {
    for (const bad of [
      { ...ask, count: 0 },
      { ...ask, gpus: [' '] as unknown as GpuBookingRequest['gpus'] },
      { ...ask, maxTotal: 0n },
      { ...ask, duration: 0n },
      { ...ask, region: '' },
    ]) {
      expect(bookingRequestProblem(bad)).toBe('booking.request_invalid')
      expect(bookingRequestMismatch(bad, terms)).toBe('booking.request_invalid')
    }
  })

  it('refuses terms of another template', () => {
    expect(bookingRequestMismatch({ template: JOB }, terms)).toBe('booking.template_mismatch')
  })
})

describe('ranking quotes for the card', () => {
  const quotes = ['h100-firm', 'h100-flex', 'h100-later'].map((id) => quote(id))

  it('keeps the fits, cheapest first, and one fit gives one', () => {
    const ranked = rankBookingQuotes(ask, quotes)
    // The later offer starts after the asked start, so it doesn't fit.
    expect(ranked.map((q) => q.offer)).toEqual(['h100-flex', 'h100-firm'])
    const one = rankBookingQuotes({ ...ask, maxPricePerGpuHour: dollars(2) }, quotes)
    expect(one.map((q) => q.offer)).toEqual(['h100-flex'])
  })

  it('breaks a tie in price by start, then by supplier and offer, and shows at most three', () => {
    const base = quote('h100-flex')
    const at = (supplier: string, id: string): BookingQuote => ({ ...base, supplier, offer: id })
    const tied = [at('b', 'x'), at('a', 'z'), at('a', 'y'), at('c', 'w')]
    const ranked = rankBookingQuotes(ask, tied)
    expect(ranked).toHaveLength(MAX_BOOKING_CHOICES)
    expect(ranked.map((q) => `${q.supplier}/${q.offer}`)).toEqual(['a/y', 'a/z', 'b/x'])
  })

  it('names the reason most quotes missed by when none fits', () => {
    const asked = { ...ask, maxTotal: dollars(1) }
    expect(rankBookingQuotes(asked, quotes)).toEqual([])
    expect(commonMismatch(asked, quotes)).toBe('booking.over_total')
    expect(commonMismatch(asked, [])).toBeNull()
  })
})

describe('service and job requests', () => {
  const version: ServiceOfferVersion = {
    supplier: 'acme-transcripts',
    item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
    currency: 'USD',
    unitPrice: dollars(50),
    rules: {
      evidence: 'The transcript is delivered to the buyer as a text file',
      leadTime: 24n * HOUR,
      maxPerBooking: 10,
      dailyCapacity: 20,
      freeCancelWindow: 2n * HOUR,
      lateCancellationBps: 2_000,
      noShowBps: 5_000,
      payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
    },
  }
  const service = serviceOfferTerms(version, 2, NOW, settlement)
  const job = testnetDemoJobTerms(START, ARBITER)

  it('holds a service order to its quantity, delivery, unit price and total', () => {
    const due = service.subject.delivery.by
    const r = { template: SERVICE, quantity: 2, deliverBy: due, maxUnitPrice: dollars(50) }
    expect(bookingRequestMismatch(r, service)).toBeNull()
    expect(bookingTotal(service)).toBe(dollars(100))
    expect(bookingRequestMismatch({ ...r, quantity: 3 }, service)).toBe('booking.quantity_mismatch')
    expect(bookingRequestMismatch({ ...r, deliverBy: due - 1n }, service)).toBe(
      'booking.delivery_late',
    )
    expect(bookingRequestMismatch({ ...r, maxUnitPrice: dollars(49) }, service)).toBe(
      'booking.over_unit_price',
    )
    expect(bookingRequestMismatch({ ...r, maxTotal: dollars(99) }, service)).toBe(
      'booking.over_total',
    )
    expect(bookingRequestProblem({ template: SERVICE, quantity: 0 })).toBe(
      'booking.request_invalid',
    )
  })

  it('holds a job to its delivery and its fixed price', () => {
    const r = { template: JOB, deliverBy: job.subject.deliverBy }
    expect(bookingRequestMismatch(r, job)).toBeNull()
    expect(bookingTotal(job)).toBe(job.consideration.amount)
    expect(bookingRequestMismatch({ ...r, deliverBy: job.subject.deliverBy - 1n }, job)).toBe(
      'booking.delivery_late',
    )
    expect(bookingRequestMismatch({ ...r, maxTotal: job.consideration.amount - 1n }, job)).toBe(
      'booking.over_total',
    )
  })
})

describe('what the codes and the card say', () => {
  it('gives every booking code a sentence', () => {
    for (const code of BOOKING_REASONS) expect(REASON_CODES[code]).toMatch(/\w/)
  })

  it('says the confirmation is no signature and Avow does not check it', () => {
    expect(CHAT_CONFIRMATION_ENFORCEMENT).toBe(
      'Your agent asks before booking. This is not a signature and Avow does not check it.',
    )
  })
})

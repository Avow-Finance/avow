import {
  dollars,
  JOB,
  JOB_CATEGORY,
  type JobOfferVersion,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  sellerMandateTermsProblem,
} from '@avow-finance/spec'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { type SellerTermsAnswers, sellerTermsFor, sellingOf } from './seller-terms.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const KEY = `0x${'5e'.repeat(20)}` as Address
const business = { businessId: SELLER, account: `0x${'ac'.repeat(20)}` as Address }

/** Transcription at $50 a unit, up to 4 a booking and 20 bookings a day. */
const service: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 4,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
}
const job: JobOfferVersion = {
  template: JOB,
  supplier: SELLER,
  work: { kind: 'fine-tuning', summary: 'Fine-tune a small model on the dataset the buyer sends' },
  compute: { gpu: 'H100', count: 1, region: 'demo' },
  currency: 'USD',
  price: dollars(120),
  rules: {
    startAfter: HOUR,
    turnaround: 2n * HOUR,
    gracePeriod: 600n,
    dailyCapacity: 3,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
  },
}

/** A developer's answers: this item alone, from $40, sold by the agent itself. */
const answers: SellerTermsAnswers = {
  item: 'Transcript',
  minUnitPrice: dollars(40),
  maxOutstanding: dollars(2000),
  maxDeliveryHorizon: 48n * HOUR,
  expiry: 1_900_000_000n,
  buyers: [],
  approvalRule: { kind: 'never' },
}

const built = (
  change: Partial<SellerTermsAnswers> = {},
  offer = service as typeof service | null,
) => {
  const selling = sellingOf(offer ? [offer] : [], offer ? SERVICE_CATEGORY : JOB_CATEGORY)
  if ('ok' in selling) throw new Error('the folder sells one thing')
  return sellerTermsFor({
    selling,
    signingKey: KEY,
    business,
    answers: { ...answers, ...change },
    now: NOW,
  })
}

describe('the terms guided setup asks a seller’s mandate for', () => {
  it('takes what it may sell and the lowest price from the person, and the rest of the line from the offer', () => {
    const made = built()
    if (!made.ok) throw new Error('the answers build terms')
    expect(made.terms.limits).toEqual([
      {
        category: SERVICE_CATEGORY,
        item: 'Transcript',
        // The person's lowest price, which is under the $50 the offer lists.
        minUnitPrice: dollars(40),
        maxUnitsPerOrder: 4,
        maxUnitsPerDay: 80,
      },
    ])
    expect(made.terms).toMatchObject({
      signingKey: KEY,
      maxOrderValue: dollars(200),
      maxOutstanding: dollars(2000),
      maxDeliveryHorizon: 48n * HOUR,
      minLateCancellationBps: 2_000,
      minNoShowBps: 5_000,
      maxFreeCancelWindow: 2n * HOUR,
      buyers: [],
      excludedBuyers: [],
      excludedCountries: [],
      requiresBusinessCheck: false,
      approvalRule: { kind: 'never' },
      // Left out, the agent may bargain over nothing.
      negotiable: [],
      expiry: 1_900_000_000n,
    })
    expect(sellerMandateTermsProblem(made.terms)).toBeNull()
  })

  it('writes a line for the whole category when the person says every service', () => {
    const made = built({ item: null })
    if (!made.ok) throw new Error('the answers build terms')
    expect(made.terms.limits).toMatchObject([{ category: SERVICE_CATEGORY, item: null }])
  })

  it('writes the person’s choice of who decides a sale, and named buyers in order, each once', () => {
    const made = built({ approvalRule: { kind: 'always' }, buyers: ['zeta', 'alpha', 'zeta'] })
    if (!made.ok) throw new Error('the answers build terms')
    expect(made.terms.approvalRule).toEqual({ kind: 'always' })
    expect(made.terms.buyers).toEqual(['alpha', 'zeta'])
  })

  it('refuses answers that would stop the agent selling the offer it publishes, with the spec’s reason', () => {
    expect(built({ minUnitPrice: dollars(60) })).toEqual({
      ok: false,
      problem: 'offer_refused',
      reason: 'seller_mandate.under_price_floor',
    })
    expect(built({ maxDeliveryHorizon: 12n * HOUR })).toEqual({
      ok: false,
      problem: 'offer_refused',
      reason: 'seller_mandate.over_delivery_horizon',
    })
    expect(built({ maxOutstanding: dollars(100) })).toEqual({
      ok: false,
      problem: 'outstanding_too_low',
      atLeast: dollars(200),
    })
    expect(built({ buyers: ['not a business id'] })).toEqual({
      ok: false,
      problem: 'terms_invalid',
    })
  })

  it('lets the agent bargain over only the terms the offer opens, and asks rather than assume', () => {
    const bargained: ServiceOfferVersion = {
      ...service,
      negotiation: {
        open: ['unitPrice', 'leadTime'],
        leadTime: { min: 12n * HOUR, max: 48n * HOUR },
      },
    }
    const open = ['unitPrice', 'leadTime']
    expect(built({}, bargained)).toEqual({ ok: false, problem: 'bargain_unanswered', open })
    expect(built({ negotiable: ['quantity'] }, bargained)).toEqual({
      ok: false,
      problem: 'bargain_not_open',
      open,
    })
    // The spec refuses an offer that opens a term its mandate keeps fixed.
    expect(built({ negotiable: ['unitPrice'] }, bargained)).toEqual({
      ok: false,
      problem: 'offer_refused',
      reason: 'seller_mandate.term_not_negotiable',
    })
    const made = built({ negotiable: ['unitPrice', 'leadTime'] }, bargained)
    expect(made).toMatchObject({ ok: true, terms: { negotiable: ['unitPrice', 'leadTime'] } })
    // An offer that opens nothing leaves nothing to move.
    expect(built({ negotiable: ['unitPrice'] })).toEqual({
      ok: false,
      problem: 'bargain_not_open',
      open: [],
    })
  })

  it('covers a folder that sells one thing, and a job sold from no offer', () => {
    expect(
      sellingOf(
        [service, { ...service, item: { ...service.item, name: 'Other' } }],
        SERVICE_CATEGORY,
      ),
    ).toEqual({
      ok: false,
      problem: 'several_offers',
    })
    // An offer of another kind than the sale attempted is more than one thing, too.
    expect(sellingOf([service], JOB_CATEGORY)).toEqual({ ok: false, problem: 'several_offers' })
    expect(sellingOf([], SERVICE_CATEGORY)).toEqual({ ok: false, problem: 'no_offer' })
    expect(sellingOf([], JOB_CATEGORY)).toMatchObject({ category: JOB_CATEGORY, offer: null })
    expect(sellingOf([job], JOB_CATEGORY)).toMatchObject({ offer: job })
  })

  it('asks the person for what an offer would fix, for a job sold from no offer', () => {
    expect(built({ item: null }, null)).toEqual({ ok: false, problem: 'unlisted_unanswered' })
    const made = built(
      {
        item: 'fine-tuning',
        minUnitPrice: dollars(100),
        unlisted: {
          maxUnitsPerDay: 3,
          maxOrderValue: dollars(150),
          minLateCancellationBps: 1_000,
          minNoShowBps: 2_500,
        },
      },
      null,
    )
    if (!made.ok) throw new Error('the answers build terms')
    expect(made.terms.limits).toEqual([
      {
        category: JOB_CATEGORY,
        item: 'fine-tuning',
        minUnitPrice: dollars(100),
        // A job is one unit an order, whoever asks.
        maxUnitsPerOrder: 1,
        maxUnitsPerDay: 3,
      },
    ])
    expect(made.terms).toMatchObject({
      maxOrderValue: dollars(150),
      minLateCancellationBps: 1_000,
      minNoShowBps: 2_500,
      maxFreeCancelWindow: 0n,
    })
  })

  it('refuses a job sold from no offer where a person would decide a sale, as it does a job offer', () => {
    const unlisted = {
      maxUnitsPerDay: 3,
      maxOrderValue: dollars(150),
      minLateCancellationBps: 1_000,
      minNoShowBps: 2_500,
    }
    const job = { item: 'fine-tuning', minUnitPrice: dollars(100), unlisted }
    // No person can approve a job's sale yet, so such a mandate could sell no job.
    for (const approvalRule of [
      { kind: 'always' },
      { kind: 'above', amount: dollars(120) },
    ] as const) {
      expect(built({ ...job, approvalRule }, null)).toEqual({
        ok: false,
        problem: 'offer_refused',
        reason: 'seller_mandate.job_approval_unavailable',
      })
    }
    expect(built({ ...job, approvalRule: { kind: 'never' } }, null)).toMatchObject({ ok: true })
  })

  it('refuses a job offer where a person would decide every sale, since no job is approved that way yet', () => {
    const selling = sellingOf([job], JOB_CATEGORY)
    if ('ok' in selling) throw new Error('the folder sells one thing')
    const made = sellerTermsFor({
      selling,
      signingKey: KEY,
      business,
      answers: {
        ...answers,
        item: 'fine-tuning',
        minUnitPrice: dollars(100),
        approvalRule: { kind: 'always' },
      },
      now: NOW,
    })
    expect(made).toEqual({
      ok: false,
      problem: 'offer_refused',
      reason: 'seller_mandate.job_approval_unavailable',
    })
  })
})

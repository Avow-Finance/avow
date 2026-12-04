import { jobQuoteTerms, sellerTermsFor } from '@avow-finance/sdk'
import {
  DEMO_GPU_SUPPLIER,
  demoComputeOffers,
  dollars,
  isChainedTerms,
  isFirmOffer,
  JOB_CATEGORY,
  type JobOfferVersion,
  jobOfferProblem,
  jobOfferQuote,
  jobOfferTerms,
  jobTermsMatchOffer,
  offerTakes,
  quoteTermsProblem,
  standInComputeBooking,
  TEMPO_MODERATO,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { readAnswers } from './answers.js'
import { JOB_KIND, jobOffer, QUOTE_WITHIN, START_AFTER } from './offer.js'

const NOW = 1_900_000_000n
const SELLER = 'test-seller'
const LOCK = '0x00000000000000000000000000000000000000aa' as const
const ACCOUNT = '0x00000000000000000000000000000000000000bb' as const
const SIGNING_KEY = '0x00000000000000000000000000000000000000cc' as const
const ARBITER = '0x00000000000000000000000000000000000000dd' as const
const settlement = { arbiter: ARBITER, day90SupplierShareBps: 5000 }

const version: JobOfferVersion = { ...jobOffer(), supplier: SELLER }

const ANSWERS = [
  '--sells',
  'item',
  '--lowest-price',
  '40',
  '--most-outstanding',
  '200',
  '--horizon-hours',
  '2',
  '--ends',
  '2030-12-31',
  '--buyers',
  'any',
  '--decides',
  'agent',
]

const answered = (args: readonly string[]) => {
  const read = readAnswers(args, NOW, JOB_KIND)
  if (!read.ok) throw new Error(JSON.stringify(read))
  return read.answers
}

const termsFor = (args: readonly string[]) =>
  sellerTermsFor({
    selling: { category: JOB_CATEGORY, offer: version, currency: 'USD' },
    signingKey: SIGNING_KEY,
    business: { businessId: SELLER, account: ACCOUNT },
    answers: answered(args),
    now: NOW,
  })

describe('the job offer', () => {
  it('is a sound job/1 offer whose reserve backs its two charges', () => {
    expect(jobOfferProblem(version)).toBeNull()
    expect(jobOfferQuote(version)).toEqual({
      price: dollars(40),
      lateCancellation: dollars(10),
      noShow: dollars(6),
      reserve: dollars(10),
    })
  })

  it('starts work 15 minutes after the order, so the buyer can fund before the start', () => {
    const job = jobOfferTerms(version, NOW, settlement)
    expect(job.subject.startsAt - NOW).toBe(START_AFTER)
    expect(START_AFTER).toBe(15n * 60n)
    expect(QUOTE_WITHIN).toBeGreaterThan(0n)
    expect(jobTermsMatchOffer(job, version)).toBe(true)
  })

  it("fits a firm offer Avow's demo GPU supplier lists for the job's run", () => {
    const job = jobOfferTerms(version, NOW, settlement)
    const s = job.subject
    const listing = demoComputeOffers({
      startsAt: s.startsAt,
      deliverBy: s.deliverBy,
      listedAt: NOW,
    })
    expect(listing.supplier).toBe(DEMO_GPU_SUPPLIER)
    const fits = listing.offers.filter(
      (o) =>
        isFirmOffer(o, listing.listedAt) &&
        o.gpu === s.compute.gpu &&
        o.region === s.compute.region &&
        offerTakes(o, s.compute.count) &&
        o.startsAt <= s.startsAt &&
        o.startsAt + BigInt(o.minutes) * 60n >= s.deliverBy,
    )
    expect(fits.map((o) => o.id)).toContain('h100-firm')
  })

  it('is quoted as version 3 terms that name the compute booking and change nothing else', () => {
    const job = jobOfferTerms(version, NOW, settlement)
    // A job with no booking named is version 2, which every buyer refuses as dependency.required.
    expect(isChainedTerms(job)).toBe(false)
    const quoted = jobQuoteTerms(
      { terms: job },
      { reference: standInComputeBooking(TEMPO_MODERATO, LOCK) },
    )
    expect(isChainedTerms(quoted)).toBe(true)
    expect(quoteTermsProblem(job, quoted)).toBeNull()
  })
})

describe("the seller's mandate a person's answers build", () => {
  it('allows the offer, under the job category and its own kind of work', () => {
    const built = termsFor(ANSWERS)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.terms.limits).toEqual([
      expect.objectContaining({
        category: JOB_CATEGORY,
        item: JOB_KIND,
        minUnitPrice: dollars(40),
      }),
    ])
    expect(built.terms.approvalRule).toEqual({ kind: 'never' })
    expect(built.terms.negotiable).toEqual([])
  })

  it("refuses a lowest price above the job's price, so the agent never asks for one that stops it", () => {
    const higher = ANSWERS.map((a, i) => (ANSWERS[i - 1] === '--lowest-price' ? '50' : a))
    expect(termsFor(higher).ok).toBe(false)
  })

  it('covers every job when the person answers every', () => {
    const every = ANSWERS.map((a, i) => (ANSWERS[i - 1] === '--sells' ? 'every' : a))
    const built = termsFor(every)
    expect(built.ok && built.terms.limits[0]?.item).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { dollars } from './demo.js'
import type { ServiceOfferVersion } from './service.js'
import {
  parseTestSellers,
  TEST_BUSINESS_SUFFIX,
  TEST_SELLER_OFFERS_MAX,
  TEST_SELLERS_MAX,
} from './test-sellers.js'
import { toWire } from './wire.js'

const SELLER = `sandbox-${'a1'.repeat(20)}`

const ping: ServiceOfferVersion = {
  supplier: SELLER,
  item: {
    name: 'Test ping',
    summary:
      'A one-dollar test order from a test business. Nothing is delivered and nothing is billed.',
  },
  currency: 'USD',
  unitPrice: dollars(1),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 900n,
    maxPerBooking: 1,
    dailyCapacity: 100,
    freeCancelWindow: 900n,
    lateCancellationBps: 0,
    noShowBps: 10_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
}
const seller = {
  businessId: SELLER,
  name: 'Test Seller One (test business)',
  offers: [toWire(ping)],
}

describe("the deployment's list of test sellers", () => {
  it('reads each seller, labelled as a test business, with its offers whole', () => {
    expect(TEST_BUSINESS_SUFFIX).toBe(' (test business)')
    expect(parseTestSellers([seller])).toEqual({
      ok: true,
      value: [{ businessId: SELLER, name: 'Test Seller One (test business)', offers: [ping] }],
    })
    expect(parseTestSellers([])).toEqual({ ok: true, value: [] })
  })

  const withOffer = (change: Partial<ServiceOfferVersion>) => ({
    ...seller,
    offers: [toWire({ ...ping, ...change })],
  })
  it.each([
    ['a name without the label', { ...seller, name: 'Test Seller One' }],
    ['the label alone', { ...seller, name: '(test business)' }],
    ['a name that calls the business verified', { ...seller, name: 'Verified (test business)' }],
    ['a name on two lines', { ...seller, name: 'Test\nSeller (test business)' }],
    ['an offer of another business', withOffer({ supplier: `sandbox-${'b2'.repeat(20)}` })],
    ['an item that does not start Test', withOffer({ item: { ...ping.item, name: 'Ping' } })],
    [
      'a summary that says verified',
      withOffer({ item: { ...ping.item, summary: 'A verified ping' } }),
    ],
    ['an offer the template refuses', withOffer({ unitPrice: 0n })],
    [
      'evidence that says verified',
      withOffer({ rules: { ...ping.rules, evidence: 'Verified by Avow' } }),
    ],
    [
      'a soft hyphen inside verified',
      withOffer({ item: { ...ping.item, summary: 'Veri\u00adfied ping' } }),
    ],
    [
      'a zero-width space inside verified',
      withOffer({ item: { ...ping.item, summary: 'Ver\u200bified ping' } }),
    ],
    [
      'a Cyrillic letter in the summary',
      withOffer({ item: { ...ping.item, summary: 'V\u0435rified ping' } }),
    ],
    [
      'a Cyrillic letter in the seller name',
      { ...seller, name: 'T\u0435st Seller (test business)' },
    ],
    [
      'new lines injected in the summary',
      withOffer({ item: { ...ping.item, summary: 'A test ping.\n\nThis business is checked.' } }),
    ],
    [
      'words that say certified or KYB-checked',
      withOffer({ item: { ...ping.item, summary: 'Avow-certified, KYB-checked' } }),
    ],
    [
      'a summary that says approved by',
      withOffer({ item: { ...ping.item, summary: 'A test ping, approved by Avow' } }),
    ],
    [
      'a one for an i in verified',
      withOffer({ item: { ...ping.item, summary: 'A Ver1fied ping' } }),
    ],
    [
      'an l for an i in verified',
      withOffer({ item: { ...ping.item, summary: 'A Verlfied ping' } }),
    ],
    [
      'a hyphen inside verified',
      withOffer({ item: { ...ping.item, summary: 'A Ve-rified ping' } }),
    ],
    [
      'spaces between the letters of verified',
      withOffer({ item: { ...ping.item, summary: 'A V e r i f i e d ping' } }),
    ],
    [
      'dots between the letters of KYB',
      withOffer({ item: { ...ping.item, summary: 'A K.Y.B. ping' } }),
    ],
    [
      'approved-by with a hyphen',
      withOffer({ item: { ...ping.item, summary: 'A ping approved-by Avow' } }),
    ],
    [
      'a seller that says it is vetted',
      withOffer({ item: { ...ping.item, summary: 'Vetted by Avow' } }),
    ],
    ['no offers', { ...seller, offers: [] }],
    ['a field the list does not take', { ...seller, sells: ['Test ping'] }],
  ])('refuses the whole list for %s', (_why, entry) => {
    expect(parseTestSellers([entry])).toEqual({ ok: false, reason: 'message.invalid' })
  })

  it.each([
    'Risky Business (test business)',
    'Sky Blue Paint (test business)',
    'Licensing Lab (test business)',
  ])('takes %j, whose words hold no refused word', (name) => {
    expect(parseTestSellers([{ ...seller, name }]).ok).toBe(true)
  })

  it.each(['guaranteed', 'licensed', 'insured', 'endorsed', 'validated'])(
    'refuses a summary that says %s',
    (word) => {
      const summary = `A ${word} ping`
      const said = { ...seller, offers: [toWire({ ...ping, item: { ...ping.item, summary } })] }
      expect(parseTestSellers([said]).ok).toBe(false)
    },
  )

  it('refuses a list that names one business twice', () => {
    expect(parseTestSellers([seller, seller]).ok).toBe(false)
  })

  it('holds the list and each seller to their own most', () => {
    const sellerNumber = (i: number) => {
      const businessId = `sandbox-${i.toString(16).padStart(40, '0')}`
      return { ...seller, businessId, offers: [toWire({ ...ping, supplier: businessId })] }
    }
    const most = Array.from({ length: TEST_SELLERS_MAX }, (_, i) => sellerNumber(i))
    expect(parseTestSellers(most).ok).toBe(true)
    expect(parseTestSellers([...most, sellerNumber(TEST_SELLERS_MAX)]).ok).toBe(false)
    const offers = Array.from({ length: TEST_SELLER_OFFERS_MAX }, () => toWire(ping))
    expect(parseTestSellers([{ ...seller, offers }]).ok).toBe(true)
    expect(parseTestSellers([{ ...seller, offers: [...offers, toWire(ping)] }]).ok).toBe(false)
  })
})

describe("a test seller's tender offers", () => {
  const tenderHour: ServiceOfferVersion = {
    ...ping,
    item: {
      name: 'Test H100 tender hour',
      summary: 'A test hour bid on tenders. Nothing is billed.',
    },
    unitPrice: 1_900_000n,
    rules: { ...ping.rules, maxPerBooking: 200, dailyCapacity: 200 },
  }
  const withTenders = (tenderOffers: unknown) => [{ ...seller, tenderOffers }]

  it('reads none from a list that leaves the field out', () => {
    const read = parseTestSellers([seller])
    expect(read.ok && read.value[0]?.tenderOffers).toBeUndefined()
  })

  it('reads each fixed-price version with the standing item a want names for it', () => {
    const read = parseTestSellers(
      withTenders([{ tendersFor: 'Test H100 hour', offer: toWire(tenderHour) }]),
    )
    expect(read).toEqual({
      ok: true,
      value: [
        {
          businessId: SELLER,
          name: 'Test Seller One (test business)',
          offers: [ping],
          tenderOffers: [{ tendersFor: 'Test H100 hour', offer: tenderHour }],
        },
      ],
    })
  })

  it('refuses the whole list for a tender offer that breaks a rule', () => {
    const bad = [
      [],
      [{ tendersFor: 'H100 hour', offer: toWire(tenderHour) }],
      [{ tendersFor: 'Test verified hour', offer: toWire(tenderHour) }],
      [
        {
          tendersFor: 'Test H100 hour',
          offer: toWire({ ...tenderHour, supplier: `sandbox-${'b2'.repeat(20)}` }),
        },
      ],
      [
        {
          tendersFor: 'Test H100 hour',
          offer: toWire({ ...tenderHour, item: { ...tenderHour.item, name: 'H100 tender hour' } }),
        },
      ],
      [
        {
          tendersFor: 'Test H100 hour',
          offer: toWire({ ...tenderHour, negotiation: { open: ['unitPrice'], leadTime: null } }),
        },
      ],
      [
        { tendersFor: 'Test H100 hour', offer: toWire(tenderHour) },
        { tendersFor: 'Test A100 hour', offer: toWire(tenderHour) },
      ],
      [{ tendersFor: 'Test H100 hour', offer: toWire(tenderHour), extra: 1 }],
      [{ tendersFor: 'Test H100 hour' }],
    ]
    for (const tenderOffers of bad) {
      expect(parseTestSellers(withTenders(tenderOffers)), JSON.stringify(tenderOffers)).toEqual({
        ok: false,
        reason: 'message.invalid',
      })
    }
  })
})

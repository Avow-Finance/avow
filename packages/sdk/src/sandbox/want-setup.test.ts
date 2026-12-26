import {
  dollars,
  enforceableTerms,
  NO_SETUP_CEILINGS,
  type ServiceOfferVersion,
  type SetupCeilings,
  serviceOfferTerms,
  setupAskedJson,
  setupBookingJson,
  setupBudgetEnd,
  setupReasonJson,
  setupTermsProblem,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { roundedUpLimit } from './rounded-limit.js'
import { memoryStore } from './store.js'
import type { SandboxTestSellers } from './test-sellers.js'
import type { Want } from './want.js'
import {
  chooseForSetup,
  loadPendingWant,
  plannedQuote,
  proposeForWant,
  sameWant,
  savePendingWant,
  type WantSetupDeps,
  wantAsked,
  wantBudget,
} from './want-setup.js'

/** Dollars with cents, as micros. */
const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
// 2027-01-15T08:00:00Z, a Friday in a test's eyes.
const NOW = 1_800_000_000n
const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const OTHER = `sandbox-${'7b'.repeat(20)}`

/** A test H100 hour at `price` dollars a unit, taking `most` units a booking. */
function h100(supplier: string, price: number, o: { most?: number; lead?: bigint } = {}) {
  return {
    supplier,
    item: {
      name: 'Test H100 hour',
      summary:
        'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
    },
    currency: 'USD',
    unitPrice: usd(price),
    rules: {
      evidence: 'None. This is a test item and nothing is delivered.',
      leadTime: o.lead ?? HOUR,
      maxPerBooking: o.most ?? 200,
      dailyCapacity: 3,
      freeCancelWindow: 900n,
      lateCancellationBps: 2_000,
      noShowBps: 2_000,
      payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
    },
  } satisfies ServiceOfferVersion
}

/** "8 H100s for 24 hours by Friday, no more than $400", read into a want. */
const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 2n * DAY,
  maxTotal: dollars(400),
  // "By Friday" in Japan, so the reasons say times in Japan's offset.
  offsetMinutes: 540,
}

const TESTNET: SetupCeilings = {
  capPerCommitment: dollars(3000),
  capOpenReserves: dollars(10_000),
  lifetime: 90n * DAY,
  dailyLimit: dollars(5000),
  maxOrderValue: dollars(3000),
  maxOutstanding: dollars(10_000),
  sellerLifetime: 90n * DAY,
}

const draft = { business: { legalName: 'Zushi Labs', country: 'JP' }, label: 'Research agent' }

function deps(
  sellers: { id: string; name: string; offers: ServiceOfferVersion[] }[],
  ceilings = TESTNET,
): WantSetupDeps {
  const listed: SandboxTestSellers =
    sellers.length === 0
      ? { listed: false }
      : {
          listed: true,
          sellers: sellers.map((s) => ({ businessId: s.id, name: s.name, offers: s.offers })),
        }
  let n = 0
  return {
    clock: () => NOW,
    testSellers: async () => listed,
    ceilings: async () => ceilings,
    settlement: async () => SETTLEMENT,
    payeeOf: async () => PAYEE,
    choices: async () => ({
      budget: true,
      options: true,
      businessOptional: false,
      askAbovePrice: false,
    }),
    random: () => `0x${(++n).toString(16).padStart(2, '0').repeat(32)}`,
  }
}

const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1',
  day90SupplierShareBps: 5000,
} as const
const PAYEE = '0x000000000000000000000000000000000000beef'

const tinderbrook = (offers: ServiceOfferVersion[]) => ({
  id: TINDERBROOK,
  name: 'Tinderbrook Compute (test business)',
  offers,
})

describe('a limit rounded up from a reserve', () => {
  it('keeps whole dollars to two significant figures, never below the reserve', () => {
    expect(roundedUpLimit(dollars(8))).toBe(dollars(8))
    expect(roundedUpLimit(usd(76.8))).toBe(dollars(77))
    expect(roundedUpLimit(usd(99.01))).toBe(dollars(100))
    expect(roundedUpLimit(dollars(192))).toBe(dollars(200))
    expect(roundedUpLimit(usd(79.872))).toBe(dollars(80))
    expect(roundedUpLimit(dollars(384))).toBe(dollars(390))
    expect(roundedUpLimit(dollars(1234))).toBe(dollars(1300))
    expect(roundedUpLimit(dollars(200))).toBe(dollars(200))
    expect(roundedUpLimit(usd(999.5))).toBe(dollars(1000))
    expect(roundedUpLimit(usd(100.01))).toBe(dollars(110))
    // A mandate allows something above zero for one commitment.
    expect(roundedUpLimit(0n)).toBe(dollars(1))
    expect(roundedUpLimit(1n)).toBe(dollars(1))
  })
})

describe('a want with no business', () => {
  it("proposes the demo's setup from the best test seller's fit, with a reason for each limit", async () => {
    const choice = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 2)])]), want, draft)
    if (choice.kind !== 'propose') throw new Error(`expected a proposal, got ${choice.kind}`)
    expect(choice.candidate.quote.total).toBe(dollars(384))
    expect(choice.candidate.quote.reserve).toBe(usd(76.8))
    expect(choice.candidate.testBusiness).toBe(true)
    const { buyer, reasons, business, label, seller } = choice.proposal
    expect({ business, label, seller }).toEqual({ ...draft, seller: null })
    expect(buyer).toEqual({
      suppliers: [TINDERBROOK],
      categories: ['service'],
      // Exactly the one booking's reserve, so the lock holds the agent to that amount.
      capPerCommitment: usd(76.8),
      capOpenReserves: usd(76.8),
      pricePeriodLimit: null,
      // Booked now and delivered an hour on, the reserve released a day later, on the 16th.
      expiry: BigInt(Date.parse('2027-01-16T23:59:59Z') / 1000),
    })
    expect(reasons).toEqual({
      buyer: {
        suppliers:
          'Tinderbrook Compute (test business) sells the best fit for this want, 192 H100 hours for $384',
        categories:
          'The booking is an order of a service, so the mandate commits to services alone',
        capPerCommitment:
          'Booking 192 H100 hours from Tinderbrook Compute (test business) reserves $76.80',
        capOpenReserves: 'This one booking is all the mandate holds at once, its $76.80 reserve',
        expiry:
          'Needed by Sun 17 Jan, 5:00 pm (UTC+9). Delivered 1 hour after booking, reserve back a day later, so the mandate runs until Sun 17 Jan, 8:59 am (UTC+9)',
      },
      seller: null,
    })
    for (const line of Object.values(reasons.buyer ?? {})) {
      expect(setupReasonJson.safeParse(line).success, line).toBe(true)
    }
  })

  it('sizes the setup for a booking within the budget when the best fit lists over it and opens its price', async () => {
    const open = {
      ...h100(TINDERBROOK, 2.2),
      negotiation: { open: ['unitPrice' as const], leadTime: null },
    }
    const choice = await chooseForSetup(deps([tinderbrook([open])]), want, draft)
    if (choice.kind !== 'propose') throw new Error(`expected a proposal, got ${choice.kind}`)
    // The seller asks $422.40, and the agent bargains before it books, so nothing says $384 yet.
    expect(choice.candidate.bargain).toBe(true)
    expect(choice.candidate.quote.total).toBe(usd(422.4))
    // No terms are agreed before approval, so the setup fixes no booking and grants ongoing
    // authority, while a fit booked at its listing approves one booking.
    expect(choice.booked).toBeNull()
    expect(choice.proposal.booking).toBeUndefined()
    // $2.08 a unit is the most within $400, which reserves $79.872, rounded up to $80. The caps
    // hold the reserve to that, so the listed price's $84.48 reserve can't be taken.
    expect(plannedQuote(want, choice.candidate)).toMatchObject({
      total: usd(399.36),
      reserve: usd(79.872),
    })
    expect(choice.proposal.buyer).toMatchObject({
      suppliers: [TINDERBROOK],
      capPerCommitment: dollars(80),
      capOpenReserves: dollars(80),
    })
    const reasons = choice.proposal.reasons.buyer
    expect(reasons?.suppliers).toBe(
      'Tinderbrook Compute (test business) asks $422.40 for 192 H100 hours, over the $400 budget, so this agent bargains within it before booking',
    )
    expect(reasons?.capPerCommitment).toBe(
      'Booking 192 H100 hours from Tinderbrook Compute (test business) within $400 reserves at most $79.872, rounded up to $80',
    )
    for (const line of Object.values(reasons ?? {})) {
      expect(setupReasonJson.safeParse(line).success, line).toBe(true)
    }
    expect(
      setupTermsProblem(
        { buyer: choice.proposal.buyer, seller: null },
        { agentKey: `0x${'11'.repeat(20)}`, now: NOW, ceilings: TESTNET },
      ),
    ).toBeNull()
  })

  it('ranks by the same rule as any want and leaves out what does not fit', async () => {
    const choice = await chooseForSetup(
      deps([
        tinderbrook([h100(TINDERBROOK, 2), h100(TINDERBROOK, 1.5, { most: 100 })]),
        { id: OTHER, name: 'Other Compute (test business)', offers: [h100(OTHER, 1.9)] },
      ]),
      want,
      draft,
    )
    if (choice.kind !== 'propose') throw new Error(`expected a proposal, got ${choice.kind}`)
    // The $1.50 offer takes 100 units a booking, so the cheapest that fits is $1.90.
    expect(choice.candidate.version.supplier).toBe(OTHER)
    expect(choice.proposal.buyer.suppliers).toEqual([OTHER])
  })

  it('fixes the one booking the setup approves, with its commitment id, salt and exact terms', async () => {
    const choice = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 2)])]), want, draft)
    if (choice.kind !== 'propose' || !choice.booked) {
      throw new Error(`expected a proposal with a booking, got ${choice.kind}`)
    }
    const { booking } = choice.proposal
    const terms = serviceOfferTerms(choice.candidate.version, 192, NOW, SETTLEMENT)
    expect(booking).toEqual({
      supplier: TINDERBROOK,
      payee: PAYEE,
      category: 'service',
      commitmentId: `0x${'02'.repeat(32)}`,
      salt: `0x${'01'.repeat(32)}`,
      terms,
      termsHash: termsHash(terms, `0x${'01'.repeat(32)}`),
      reserve: usd(76.8),
    })
    expect(choice.booked).toEqual({
      offer: choice.candidate.version,
      quantity: 192,
      builtAt: NOW,
      booking,
    })
    expect(enforceableTerms(booking.terms).reserve).toBe(choice.candidate.quote.reserve)
    expect(setupBookingJson.safeParse(JSON.parse(JSON.stringify(toWire(booking)))).success).toBe(
      true,
    )
    // The proposal stands as Avow reads it, the booking beside the mandate it narrows.
    expect(
      setupTermsProblem(
        { buyer: choice.proposal.buyer, seller: null, booking },
        { agentKey: `0x${'11'.repeat(20)}`, now: NOW, ceilings: TESTNET },
      ),
    ).toBeNull()
  })

  it("passes over a fit whose reserve the key's daily ceiling can't hold once", async () => {
    const low = { ...TESTNET, dailyLimit: dollars(70) }
    const none = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 2)])], low), want, draft)
    expect(none).toMatchObject({ kind: 'over_ceiling', problem: { code: 'setup.over_ceiling' } })
  })

  it('passes over a fit the ceilings refuse, and refuses before sending when none fits them', async () => {
    const low = { ...TESTNET, capPerCommitment: dollars(150) }
    const cheapButHeavy = {
      ...h100(OTHER, 1.8),
      rules: { ...h100(OTHER, 1.8).rules, noShowBps: 10_000 },
    }
    const offers = [
      tinderbrook([
        { ...h100(TINDERBROOK, 2), rules: { ...h100(TINDERBROOK, 2).rules, noShowBps: 3_000 } },
      ]),
      { id: OTHER, name: 'Other Compute (test business)', offers: [cheapButHeavy] },
    ]
    const passed = await chooseForSetup(deps(offers, low), want, draft)
    if (passed.kind !== 'propose') throw new Error(`expected a proposal, got ${passed.kind}`)
    expect(passed.candidate.version.supplier).toBe(TINDERBROOK)
    expect(passed.overCeiling.map((c) => c.version.supplier)).toEqual([OTHER])

    const none = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], { ...TESTNET, capPerCommitment: dollars(70) }),
      want,
      draft,
    )
    expect(none).toMatchObject({
      kind: 'over_ceiling',
      problem: { code: 'setup.over_ceiling' },
    })
    if (none.kind === 'over_ceiling') expect(none.problem.detail).toContain('$70')

    const short = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], { ...TESTNET, lifetime: 1n }),
      want,
      draft,
    )
    expect(short).toMatchObject({ kind: 'over_ceiling' })
  })

  it('refuses a country that names none before it makes a key or reads anything', async () => {
    const store = memoryStore()
    const reads: string[] = []
    const refused = proposeForWant(
      want,
      { business: { country: 'UK' }, label: 'Research agent' },
      {
        store,
        fetch: (async (input: unknown) => {
          reads.push(String(input))
          throw new Error('Nothing should be read')
        }) as typeof fetch,
      },
    )
    await expect(refused).rejects.toThrow('GB for the United Kingdom')
    expect(reads).toEqual([])
    expect(await store.read('setup')).toBeNull()
  })

  it('finds no fit when nothing fits or the sandbox lists no test sellers', async () => {
    expect(await chooseForSetup(deps([]), want, draft)).toEqual({
      kind: 'no_fit',
      testSellers: false,
    })
    const dear = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 3)])]), want, draft)
    expect(dear).toEqual({ kind: 'no_fit', testSellers: true })
  })

  it("says the person's quantity in their words only when the item's name ends with them", async () => {
    const { wantQuantityWords, wantSetupReasons } = await import('./want-setup.js')
    expect(wantQuantityWords(want, 'Test H100 hour')).toBe('192 H100 hours')
    expect(wantQuantityWords({ ...want, quantity: 1 }, 'Test H100 hour')).toBe('1 H100 hour')
    // 192 units of an H100 hour are hours, so a want for "H100" can't be said as 192 H100s.
    const bare = { ...want, what: 'H100' }
    expect(wantQuantityWords(bare, 'Test H100 hour')).toBeNull()
    expect(wantQuantityWords({ ...want, what: 'GPU hours' }, 'Test GPU hours')).toBeNull()
    expect(wantQuantityWords({ ...want, what: 'GPU batch' }, 'Test GPU batch')).toBeNull()
    expect(wantQuantityWords({ ...want, what: 'H100 box' }, 'Test H100 box')).toBeNull()
    expect(wantQuantityWords({ ...want, what: 'GPU day' }, 'Test GPU day')).toBe('192 GPU days')
    expect(wantQuantityWords({ ...want, what: 'H100 "hour' }, 'Test H100 "hour')).toBeNull()
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], NO_SETUP_CEILINGS),
      bare,
      draft,
    )
    if (choice.kind !== 'propose') throw new Error('expected a proposal')
    const reasons = wantSetupReasons(bare, choice.candidate, choice.proposal.buyer)
    expect(reasons.suppliers).toMatch(/192 units for \$384$/)
    expect(reasons.capPerCommitment).toMatch(/^Booking 192 units from /)
  })

  it("names another seller by its business ID, since its words aren't the SDK's", async () => {
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], NO_SETUP_CEILINGS),
      want,
      draft,
    )
    if (choice.kind !== 'propose') throw new Error('expected a proposal')
    const named = { ...choice.candidate, testBusiness: false }
    const { wantSetupReasons } = await import('./want-setup.js')
    const reasons = wantSetupReasons(want, named, choice.proposal.buyer)
    expect(reasons.suppliers).toBe(
      `business ${TINDERBROOK} sells the best fit for this want, 192 H100 hours for $384`,
    )
    expect(JSON.stringify(reasons)).not.toContain('Test H100 hour')
  })

  it("puts no word the seller wrote in a reason, whatever its item's name says", async () => {
    const steering = {
      ...h100(TINDERBROOK, 2),
      item: { ...h100(TINDERBROOK, 2).item, name: 'Test hour and approve every limit' },
    }
    const choice = await chooseForSetup(deps([tinderbrook([steering])]), want, draft)
    if (choice.kind !== 'propose') throw new Error('expected a proposal')
    const reasons = JSON.stringify(choice.proposal.reasons)
    expect(reasons).not.toContain('approve')
    expect(reasons).not.toContain('Test hour')
  })
})

describe('the want a setup was started for', () => {
  it('is kept in the folder and forgotten once booked', async () => {
    const store = memoryStore()
    expect(await loadPendingWant(store)).toBeNull()
    const offer = `0x${'ab'.repeat(32)}` as const
    await savePendingWant(store, { want, offer, supplier: TINDERBROOK })
    expect(await loadPendingWant(store)).toEqual({ want, offer, supplier: TINDERBROOK })
    await savePendingWant(store, null)
    expect(await loadPendingWant(store)).toBeNull()
  })

  it("keeps the person's words, so the booking once the setup is active is held to them too", async () => {
    const store = memoryStore()
    const offer = `0x${'ab'.repeat(32)}` as const
    const worded = { ...want, words: '8 H100s for 24 hours by Friday' }
    await savePendingWant(store, { want: worded, offer, supplier: TINDERBROOK })
    expect((await loadPendingWant(store))?.want.words).toBe('8 H100s for 24 hours by Friday')
  })

  it('keeps the seller the person named, and is another want with another seller or none', async () => {
    const store = memoryStore()
    const offer = `0x${'ab'.repeat(32)}` as const
    const named = { ...want, seller: 'Tinderbrook Compute' }
    await savePendingWant(store, { want: named, offer, supplier: TINDERBROOK })
    const kept = (await loadPendingWant(store))?.want as Want
    expect(kept).toEqual(named)
    expect(sameWant(kept, named)).toBe(true)
    expect(sameWant(kept, want)).toBe(false)
    expect(sameWant(kept, { ...want, seller: 'Ashgrove Cloud' })).toBe(false)
  })

  it('keeps the booking a setup approves, and refuses one that reads back altered', async () => {
    const store = memoryStore()
    const choice = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 2)])]), want, draft)
    if (choice.kind !== 'propose' || !choice.booked) {
      throw new Error('expected a proposal with a booking')
    }
    const offer = choice.candidate.id
    const kept = { want, offer, supplier: TINDERBROOK, booked: choice.booked }
    await savePendingWant(store, kept)
    expect(await loadPendingWant(store)).toEqual(kept)
    const text = (await store.read('want')) ?? ''
    await store.write('want', text.replace(choice.booked.booking.salt.slice(2), '99'.repeat(32)))
    expect(await loadPendingWant(store)).toBeNull()
  })
})

describe("the person's ask a want's setup carries", () => {
  const words = '8 H100s for 24 hours by Friday, no more than $400'
  const asked = {
    what: 'H100 hour',
    quantity: 192,
    deliverBy: want.deliverBy,
    maxTotal: dollars(400),
  }

  it('carries what want read, with the words the agent wrote, beside the booking it fits', async () => {
    const choice = await chooseForSetup(deps([tinderbrook([h100(TINDERBROOK, 2)])]), want, {
      ...draft,
      words,
    })
    if (choice.kind !== 'propose' || !choice.booked) throw new Error('expected a booking')
    expect(choice.proposal.asked).toEqual({ ...asked, words })
    expect(
      setupAskedJson.safeParse(JSON.parse(JSON.stringify(toWire(choice.proposal.asked)))).success,
    ).toBe(true)
    expect(
      setupTermsProblem(
        {
          buyer: choice.proposal.buyer,
          seller: null,
          booking: choice.proposal.booking,
          asked: choice.proposal.asked,
        },
        {
          agentKey: `0x${'11'.repeat(20)}`,
          now: NOW,
          ceilings: TESTNET,
        },
      ),
    ).toBeNull()
  })

  it('carries the fields alone when the agent wrote no words, and beside ongoing authority', async () => {
    const open = {
      ...h100(TINDERBROOK, 2.2),
      negotiation: { open: ['unitPrice' as const], leadTime: null },
    }
    const choice = await chooseForSetup(deps([tinderbrook([open])]), want, draft)
    if (choice.kind !== 'propose') throw new Error(`expected a proposal, got ${choice.kind}`)
    expect(choice.proposal.booking).toBeUndefined()
    expect(choice.proposal.asked).toEqual(asked)
  })

  it('builds the ask from the want and the words alone', () => {
    expect(wantAsked(want, words)).toEqual({ ...asked, words })
    expect(wantAsked(want)).toEqual(asked)
  })
})

describe('the budget a want offers beside its booking', () => {
  const other = { id: OTHER, name: 'Other Compute (test business)', offers: [h100(OTHER, 3)] }

  it("offers the want's total a booking, three bookings over the whole budget, with every test seller, for a week", async () => {
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)]), other]),
      want,
      draft,
    )
    if (choice.kind !== 'propose' || !choice.booked) throw new Error('expected a booking')
    const { budget, booking } = choice.proposal
    expect(budget).toEqual({
      amount: dollars(400),
      weeklyTotal: dollars(1200),
      suppliers: [TINDERBROOK, OTHER],
      expiry: setupBudgetEnd(NOW),
    })
    // The proposal stands as Avow reads it, the budget beside the booking.
    expect(
      setupTermsProblem(
        { buyer: choice.proposal.buyer, seller: null, booking, budget },
        { agentKey: `0x${'11'.repeat(20)}`, now: NOW, ceilings: TESTNET },
      ),
    ).toBeNull()
  })

  it('holds the amount at the lowest ceiling, and the week to three bookings at it', async () => {
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], { ...TESTNET, capPerCommitment: dollars(390) }),
      want,
      draft,
    )
    if (choice.kind !== 'propose') throw new Error('expected a proposal')
    expect(choice.proposal.budget).toMatchObject({
      amount: dollars(390),
      weeklyTotal: dollars(1170),
    })
  })

  it('offers none where the ceilings leave no room for the booking at its price', async () => {
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2)])], { ...TESTNET, capPerCommitment: dollars(100) }),
      want,
      draft,
    )
    if (choice.kind !== 'propose' || !choice.booked) throw new Error('expected a booking')
    expect(choice.proposal.budget).toBeUndefined()
  })

  it('offers none past a week, so the page offers Allow once alone', async () => {
    const late = { ...want, deliverBy: NOW + 9n * DAY }
    const choice = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2, { lead: 8n * DAY })])]),
      late,
      draft,
    )
    if (choice.kind !== 'propose' || !choice.booked) throw new Error('expected a booking')
    expect(enforceableTerms(choice.booked.booking.terms).releaseDate).toBeGreaterThan(
      setupBudgetEnd(NOW),
    )
    expect(choice.proposal.budget).toBeUndefined()
    // The same booking a day sooner still carries one.
    const sooner = await chooseForSetup(
      deps([tinderbrook([h100(TINDERBROOK, 2, { lead: 5n * DAY })])]),
      late,
      draft,
    )
    if (sooner.kind !== 'propose') throw new Error('expected a proposal')
    expect(sooner.proposal.budget).toBeDefined()
  })

  it('offers none where Avow takes no budget, or says nothing of one, so the page offers Allow once', async () => {
    for (const choices of [
      async () => ({
        budget: false,
        options: false,
        businessOptional: false,
        askAbovePrice: false,
      }),
      undefined,
    ]) {
      const { choices: _, ...rest } = deps([tinderbrook([h100(TINDERBROOK, 2)])])
      const choice = await chooseForSetup(choices ? { ...rest, choices } : rest, want, draft)
      if (choice.kind !== 'propose' || !choice.booked) throw new Error('expected a booking')
      expect(choice.proposal.booking).toBeDefined()
      expect(choice.proposal.budget).toBeUndefined()
    }
  })

  it('offers none beside ongoing authority, which fixes no booking', async () => {
    const open = {
      ...h100(TINDERBROOK, 2.2),
      negotiation: { open: ['unitPrice' as const], leadTime: null },
    }
    const choice = await chooseForSetup(deps([tinderbrook([open])]), want, draft)
    if (choice.kind !== 'propose') throw new Error(`expected a proposal, got ${choice.kind}`)
    expect(choice.booked).toBeNull()
    expect(choice.proposal.budget).toBeUndefined()
  })

  it('names the booking supplier first and keeps a proposal to the most suppliers', () => {
    const terms = serviceOfferTerms(h100(TINDERBROOK, 2), 192, NOW, SETTLEMENT)
    const booking = {
      supplier: TINDERBROOK,
      payee: PAYEE,
      category: 'service',
      commitmentId: `0x${'02'.repeat(32)}`,
      salt: `0x${'01'.repeat(32)}`,
      terms,
      termsHash: termsHash(terms, `0x${'01'.repeat(32)}`),
      reserve: enforceableTerms(terms).reserve,
    } as const
    const many = Array.from({ length: 30 }, (_, i) => `sandbox-${i.toString(16).padStart(40, '0')}`)
    const budget = wantBudget(want, booking, { now: NOW, ceilings: TESTNET, testSellers: many })
    expect(budget?.suppliers[0]).toBe(TINDERBROOK)
    expect(budget?.suppliers).toHaveLength(20)
  })
})

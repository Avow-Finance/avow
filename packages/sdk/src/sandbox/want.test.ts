import {
  dollars,
  type Mandate,
  NO_SETUP_CEILINGS,
  type OfferVersion,
  offerFits,
  offerMatch,
  offerSearchResult,
  type RefusalAmounts,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from '@avow-finance/spec'
import { zeroAddress, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { listedArchiveJob, listedTranscript } from '../test/offer-search.js'
import { deployment } from '../test/sandbox-business.js'
import { SELLER, testPing } from '../test/test-sellers.js'
import type { ServicePreflight } from './agent.js'
import { type OfferSearchOutcome, offerSearchOf } from './offer-search.js'
import type { SandboxTestSellers } from './test-sellers.js'
import {
  chooseForWant,
  discoverForWant,
  LISTED_TOTAL_MAX,
  WANT_CHECKS_MAX,
  type Want,
  type WantDeps,
  wantChange,
  wantSearch,
} from './want.js'
import { bargainPrices } from './want-opening.js'
import { WantWordsRefused } from './want-quantity.js'

const HOUR = 3600n
const SECRET = `0x${'5e'.repeat(32)}` as const
const NOW = 1_800_000_000n
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}

/** A test GPU hour at `price` dollars a unit, delivered `lead` hours after booking. */
function gpuHour(supplier: string, price: number, lead = 1n): ServiceOfferVersion {
  return {
    supplier,
    item: {
      name: 'Test GPU hour',
      summary:
        'A test hour of GPU time from a test business. Nothing is delivered and nothing is billed.',
    },
    currency: 'USD',
    unitPrice: dollars(price),
    rules: {
      evidence: 'None. This is a test item and nothing is delivered.',
      leadTime: lead * HOUR,
      maxPerBooking: 4,
      dailyCapacity: 30,
      freeCancelWindow: 900n,
      lateCancellationBps: 2_000,
      noShowBps: 5_000,
      payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
    },
  }
}

const sellerId = (n: number) => `sandbox-${n.toString(16).padStart(2, '0').repeat(20)}`

/** Four GPU hours by tomorrow, for at most $20. */
const want: Want = {
  what: 'gpu hour',
  quantity: 4,
  deliverBy: NOW + 24n * HOUR,
  maxTotal: dollars(20),
}

const AMOUNTS: RefusalAmounts = {
  needed: dollars(8),
  left: dollars(5),
  authority: dollars(50),
  capPerCommitment: dollars(5),
  price: dollars(16),
  priceCapPerCommitment: null,
  pricePeriodLimit: null,
  dailyLimit: null,
  dailyLeft: null,
}

/** The mandate the check reads, with $5 for one commitment and $50 at once, as `AMOUNTS` says. */
const MANDATE: Mandate = {
  mandateId: zeroHash,
  businessId: `sandbox-${'a1'.repeat(20)}`,
  agentId: 'agt_want',
  account: zeroAddress,
  agentKey: zeroAddress,
  actions: ['reserve'],
  currency: 'USD',
  capPerCommitment: dollars(5),
  capOpenReserves: dollars(50),
  suppliers: [`sandbox-${'ee'.repeat(20)}`],
  categories: ['service'],
  paymentLimits: [{ token: zeroAddress, amount: dollars(100), period: 86_400n }],
  approvalRule: { kind: 'never' },
  expiry: NOW + 30n * 24n * HOUR,
  nonce: 1n,
}

const sellers = (...list: { id: string; name: string; offers: ServiceOfferVersion[] }[]) =>
  ({
    listed: true,
    sellers: list.map((s) => ({ businessId: s.id, name: s.name, offers: s.offers })),
  }) satisfies SandboxTestSellers

/**
 * A want's dependencies with Avow listing `listed` and the test sellers `tested`, and the mandate
 * check answering each offer by its supplier as `refuse` says, passing it when `refuse` gives null
 * or when it checks under a change. `checked` lists the checks under the mandate as it stands.
 */
const AGENT_KEY = '0x00000000000000000000000000000000000a6e47' as const
/** The limits the mandate the check ran under states, as a passing check hands them on. */
const LIMITS = {
  perCommitment: dollars(200),
  atOnce: dollars(200),
  suppliers: [],
  until: NOW + 86_400n,
}

function deps(o: {
  listed?: OfferVersion[] | null
  /** The name each listed seller registered, by its business ID. */
  names?: Record<string, string>
  /** Whether Avow says it lists more than its answer holds. */
  more?: boolean
  tested?: SandboxTestSellers
  refuse?: (offer: ServiceOfferVersion) => Partial<ServicePreflight> | null
  clock?: () => bigint
}) {
  const checked: ServiceOfferVersion[] = []
  const searched: unknown[] = []
  const d: WantDeps = {
    clock: o.clock ?? (() => NOW),
    search: async (input) => {
      searched.push(input)
      if (o.listed === null) {
        return { ok: false, reason: 'offer.listing_unavailable', notice: 'none' }
      }
      // Avow answers the search it was sent, so what a want finds rests on what it asked for.
      const search = offerSearchOf(input)
      const result = offerSearchResult({
        search,
        checkedAt: NOW,
        mandate: `0x${'cd'.repeat(32)}`,
        eligible: (o.listed ?? [])
          .filter((v) => offerFits(search, v, NOW))
          .map((v) => offerMatch(search, v, o.names?.[v.supplier] ?? 'Listed Compute', NOW)),
        needingApproval: [],
      })
      if (o.more) result.eligible.more = true
      return { ok: true, result } satisfies OfferSearchOutcome
    },
    testSellers: async () => o.tested ?? { listed: false },
    mandate: async () => MANDATE,
    ceilings: async () => NO_SETUP_CEILINGS,
    // A check under a change passes, as though the change lifted the refusal.
    check: async ({ offer, quantity, builtAt, assume }) => {
      if (!assume) checked.push(offer)
      const terms = serviceOfferTerms(offer, quantity, builtAt, settlement)
      const refused = assume ? null : (o.refuse?.(offer) ?? null)
      if (!refused)
        return { passes: true, price: dollars(16), amounts: AMOUNTS, terms, authorized: LIMITS }
      return {
        passes: false,
        code: 'mandate.supplier_not_allowed',
        layer: 'sdk',
        price: dollars(16),
        amounts: AMOUNTS,
        terms,
        ...refused,
      } as ServicePreflight
    },
    agentKey: async () => AGENT_KEY,
    bargainSecret: async () => SECRET,
  }
  return { deps: d, checked, searched }
}

describe('what a want finds', () => {
  it('ranks fits by lowest total price, then earliest delivery, then the offer id', async () => {
    const cheapSlow = gpuHour(sellerId(1), 3, 6n)
    const cheapFast = gpuHour(sellerId(2), 3, 1n)
    const dear = gpuHour(sellerId(3), 4, 1n)
    const { deps: d } = deps({ listed: [dear, cheapSlow, cheapFast] })
    const { candidates } = await discoverForWant(d, want, NOW)
    expect(candidates.map((c) => c.version)).toEqual([cheapFast, cheapSlow, dear])
  })

  it('keeps only services that fit the words, the units, the delivery and the total', async () => {
    const fits = gpuHour(sellerId(1), 4)
    const dear = gpuHour(sellerId(2), 6)
    const slow = gpuHour(sellerId(3), 4, 48n)
    const small = { ...gpuHour(sellerId(4), 4), rules: { ...fits.rules, maxPerBooking: 2 } }
    // Each test seller's offer is published under its own business.
    const { deps: d } = deps({
      tested: sellers(
        ...[fits, dear, slow, small, listedTranscript(sellerId(6))].map((v, i) => ({
          id: v.supplier,
          name: `Seller ${i} (test business)`,
          offers: [v],
        })),
      ),
    })
    const { candidates } = await discoverForWant(d, want, NOW)
    expect(candidates.map((c) => c.version)).toEqual([fits])
    expect(candidates[0]?.quote.total).toBe(dollars(16))
  })

  it('searches services in the directory past the budget, with the offers the mandate refuses too', async () => {
    const { deps: d, searched } = deps({ listed: [] })
    await discoverForWant(d, want, NOW)
    expect(searched).toEqual([
      {
        query: 'gpu hour',
        budget: LISTED_TOTAL_MAX,
        category: 'service',
        quantity: 4,
        deliverBy: want.deliverBy,
        needingApproval: true,
      },
    ])
  })

  it('lists an offer both Avow and the test sellers give once, as a test business', async () => {
    const offer = gpuHour(SELLER, 4)
    const { deps: d } = deps({
      listed: [offer],
      tested: sellers({ id: SELLER, name: 'Tinderbrook Compute (test business)', offers: [offer] }),
    })
    const { candidates } = await discoverForWant(d, want, NOW)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      testBusiness: true,
      supplier: { name: 'Tinderbrook Compute (test business)' },
    })
  })

  it("names a test seller's listing by the sandbox's list, with its test business label", async () => {
    // The directory lists a version the test seller no longer publishes, under another name.
    const listed = gpuHour(SELLER, 4)
    const { deps: d } = deps({
      listed: [listed],
      tested: sellers({
        id: SELLER,
        name: 'Tinderbrook Compute (test business)',
        offers: [gpuHour(SELLER, 9)],
      }),
    })
    const { candidates } = await discoverForWant(d, want, NOW)
    expect(candidates.map((c) => c.version)).toEqual([listed])
    expect(candidates[0]).toMatchObject({
      testBusiness: true,
      supplier: { name: 'Tinderbrook Compute (test business)' },
    })
  })

  it("holds each listing to the want again by the agent's clock", async () => {
    // It delivered in time when Avow searched, and no longer does two hours later.
    const late = gpuHour(sellerId(1), 4, 23n)
    const { deps: d } = deps({ listed: [late] })
    expect((await discoverForWant(d, want, NOW)).candidates).toHaveLength(1)
    expect((await discoverForWant(d, want, NOW + 2n * HOUR)).candidates).toEqual([])
  })

  it('leaves out a job the directory lists, since a want orders services', async () => {
    const { deps: d } = deps({ listed: [] })
    const search = wantSearch({ ...want, quantity: 1 })
    const job = listedArchiveJob()
    const withJob: WantDeps = {
      ...d,
      search: async () => ({
        ok: true,
        result: offerSearchResult({
          search: { ...search, category: null },
          checkedAt: NOW,
          mandate: `0x${'cd'.repeat(32)}`,
          eligible: [
            offerMatch(
              { ...search, category: null, query: null, budget: dollars(1000) },
              job,
              'Jobs',
              NOW,
            ),
          ],
          needingApproval: [],
        }),
      }),
    }
    const { candidates } = await discoverForWant(withJob, { ...want, quantity: 1 }, NOW)
    expect(candidates).toEqual([])
  })
})

describe('a want held to its words where its fits are read', () => {
  const hourly = gpuHour(sellerId(1), 3)
  /** The same offer sold by the piece, at a lower price, so it ranks first. */
  const pass: ServiceOfferVersion = {
    ...gpuHour(sellerId(2), 2),
    item: { ...hourly.item, name: 'Test GPU pass' },
  }
  const refusal = async (found: Promise<unknown>) => {
    const error = await found.then(
      () => null,
      (e: unknown) => e,
    )
    return error instanceof WantWordsRefused ? error.problem.code : error
  }

  it('refuses a count sent as the quantity of an offer sold by the hour, whatever the words say', async () => {
    const { deps: d } = deps({ listed: [hourly] })
    for (const words of [
      '2 GPUs for 2 hours by tomorrow, no more than $20',
      '2 GPUs, 2h',
      'a 2-hour job on 2 GPUs',
      '2 GPUs for a 2-hour window',
      '2 GPUs for 2 straight hours',
      'two hours of 2 GPUs',
      '2 GPUs by tomorrow',
    ]) {
      const asked = { ...want, what: 'gpu', quantity: 2, words }
      expect(await refusal(discoverForWant(d, asked, NOW)), words).toBe('want.unit_missing')
      // The same refusal reaches whatever would order, propose or bargain.
      expect(await refusal(chooseForWant(d, asked)), words).toBe('want.unit_missing')
    }
  })

  it('finds the fits once the quantity is the total, counted or stated', async () => {
    const { deps: d } = deps({ listed: [hourly] })
    for (const words of ['2 GPUs for 2 hours', '4 GPU hours by tomorrow']) {
      const found = await discoverForWant(d, { ...want, what: 'gpu', quantity: 4, words }, NOW)
      expect(
        found.candidates.map((c) => c.version),
        words,
      ).toEqual([hourly])
    }
  })

  it('refuses a want that names its unit before anything is read', async () => {
    const { deps: d } = deps({ listed: [hourly] })
    let searched = 0
    const counting = {
      ...d,
      search: (input: Parameters<typeof d.search>[0]) => {
        searched++
        return d.search(input)
      },
    }
    const asked = { ...want, quantity: 2, words: '2 GPUs for 2 hours' }
    expect(await refusal(discoverForWant(counting, asked, NOW))).toBe('want.quantity_unaccounted')
    expect(searched).toBe(0)
  })

  it('holds a thing sold by the piece to its count alone', async () => {
    const { deps: d } = deps({ listed: [pass] })
    const asked = { ...want, what: 'gpu', quantity: 2 }
    const held = await discoverForWant(d, { ...asked, words: '2 GPU passes for 6 hours' }, NOW)
    expect(held.candidates.map((c) => c.version)).toEqual([pass])
    expect(await refusal(discoverForWant(d, { ...asked, words: '3 GPU passes' }, NOW))).toBe(
      'want.quantity_unaccounted',
    )
  })

  it('leaves out a lower fit the words do not account for, and refuses on the best alone', async () => {
    const { deps: d } = deps({ listed: [hourly, pass] })
    const asked = { ...want, what: 'gpu', quantity: 2, words: '2 GPU passes for 6 hours' }
    // The pass ranks first and takes 2 as a count. The hourly offer would need 12.
    const found = await discoverForWant(d, asked, NOW)
    expect(found.candidates.map((c) => c.version)).toEqual([pass])
  })

  it('leaves out a fit sold by another unit of time than the one what names', async () => {
    const daily: ServiceOfferVersion = {
      ...gpuHour(sellerId(3), 1),
      item: { ...hourly.item, name: 'Test GPU day' },
    }
    const { deps: d } = deps({ listed: [daily, hourly] })
    const found = await discoverForWant(d, { ...want, what: 'GPU hour', quantity: 4 }, NOW)
    expect(found.candidates.map((c) => c.version)).toEqual([hourly])
    // A what that names no unit keeps both, and holds each to its own unit once words come.
    const bare = await discoverForWant(d, { ...want, what: 'GPU', quantity: 4 }, NOW)
    expect(bare.candidates.map((c) => c.version)).toEqual([daily, hourly])
  })

  it('holds a want that carries no words to nothing', async () => {
    const { deps: d } = deps({ listed: [hourly] })
    const found = await discoverForWant(d, { ...want, what: 'gpu', quantity: 2 }, NOW)
    expect(found.candidates.map((c) => c.version)).toEqual([hourly])
  })
})

describe('what a want chooses', () => {
  it('books the best fit the mandate check passes, built at the moment it was checked', async () => {
    const offer = gpuHour(sellerId(1), 4)
    const { deps: d, checked } = deps({ listed: [offer] })
    const choice = await chooseForWant(d, want)
    expect(choice).toMatchObject({ kind: 'book', builtAt: NOW, passedOver: [] })
    // What the administrator authorized, as the check that passed read the mandate, and the key
    // the link to stop new commitments names.
    expect(choice).toMatchObject({
      authorized: LIMITS,
      agentKey: AGENT_KEY,
    })
    if (choice.kind !== 'book') throw new Error('it books')
    expect(choice.candidate.version).toEqual(offer)
    expect(choice.terms.subject.quantity).toBe(4)
    expect(checked).toEqual([offer])
  })

  it('passes over a better fit the mandate refuses and books the next that passes', async () => {
    const refused = gpuHour(sellerId(1), 3)
    const passes = gpuHour(sellerId(2), 4)
    const { deps: d, checked } = deps({
      listed: [passes, refused],
      refuse: (v) => (v.supplier === refused.supplier ? {} : null),
    })
    const choice = await chooseForWant(d, want)
    if (choice.kind !== 'book') throw new Error('it books')
    expect(choice.candidate.version).toEqual(passes)
    expect(checked).toEqual([refused, passes])
    expect(choice.passedOver).toMatchObject([
      {
        candidate: { version: refused },
        refusal: { code: 'mandate.supplier_not_allowed', layer: 'sdk' },
        change: { kind: 'name_supplier', supplier: refused.supplier },
      },
    ])
  })

  it('needs approval when every fit is refused, with the best fit, the refusal and the change', async () => {
    const best = gpuHour(sellerId(1), 3)
    const next = gpuHour(sellerId(2), 4)
    const { deps: d } = deps({
      listed: [next, best],
      refuse: () => ({ code: 'mandate.over_commitment_cap' }),
    })
    const choice = await chooseForWant(d, want)
    expect(choice).toMatchObject({
      kind: 'needs_approval',
      best: {
        candidate: { version: best },
        refusal: { code: 'mandate.over_commitment_cap', layer: 'sdk', amounts: AMOUNTS },
        change: { kind: 'raise_limit', limit: 'per_commitment', to: 8 },
      },
    })
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.passedOver).toHaveLength(2)
  })

  it('says the best fit a change would lift, over a better one no change lifts', async () => {
    const daily = gpuHour(sellerId(1), 3)
    const named = gpuHour(sellerId(2), 4)
    const { deps: d } = deps({
      listed: [daily, named],
      refuse: (v) => (v.supplier === daily.supplier ? { code: 'keychain.over_daily_limit' } : {}),
    })
    const choice = await chooseForWant(d, want)
    expect(choice).toMatchObject({
      kind: 'needs_approval',
      best: { candidate: { version: named }, change: { kind: 'name_supplier' } },
    })
  })

  it('is refused when no change an administrator approves lifts any refusal', async () => {
    const offer = gpuHour(sellerId(1), 4)
    const { deps: d } = deps({
      listed: [offer],
      refuse: () => ({ code: 'keychain.over_daily_limit' }),
    })
    const choice = await chooseForWant(d, want)
    expect(choice).toMatchObject({
      kind: 'refused',
      best: { refusal: { code: 'keychain.over_daily_limit' }, change: null },
    })
  })

  it("is refused with no change offered when the key's one-time limit is spent", async () => {
    const offer = gpuHour(sellerId(1), 4)
    const { deps: d } = deps({
      listed: [offer],
      refuse: () => ({ code: 'keychain.over_one_time_limit', layer: 'keychain' }),
    })
    const choice = await chooseForWant(d, want)
    expect(choice).toMatchObject({
      kind: 'refused',
      best: { refusal: { code: 'keychain.over_one_time_limit' }, change: null },
      blocked: null,
    })
  })

  it("holds the terms to the want when it checks, so a delivery that slipped isn't booked", async () => {
    // Fits when found, an hour before the deadline, and delivers past it by the time it's checked.
    const offer = gpuHour(sellerId(1), 4, 24n)
    let t = NOW
    const { deps: d } = deps({ listed: [offer], clock: () => t })
    const slipping: WantDeps = {
      ...d,
      check: async (o) => {
        t = NOW + 10n
        return d.check({ ...o, builtAt: t })
      },
    }
    const choice = await chooseForWant(slipping, want)
    expect(choice).toMatchObject({
      kind: 'refused',
      best: { refusal: { code: 'booking.delivery_late', layer: 'sdk' }, change: null },
    })
  })

  it(`checks at most ${WANT_CHECKS_MAX} fits`, async () => {
    const offers = Array.from({ length: WANT_CHECKS_MAX + 3 }, (_, i) =>
      gpuHour(sellerId(i + 1), 4),
    )
    const { deps: d, checked } = deps({ listed: offers, refuse: () => ({}) })
    const choice = await chooseForWant(d, want)
    expect(checked).toHaveLength(WANT_CHECKS_MAX)
    expect(choice.kind).toBe('needs_approval')
  })

  it('finds no fit, and says whether the directory and the test sellers answered', async () => {
    const { deps: d } = deps({ listed: null, tested: sellers() })
    expect(await chooseForWant(d, want)).toEqual({
      kind: 'no_fit',
      listed: false,
      testSellers: true,
      fits: 0,
    })
    const { deps: none } = deps({ listed: [testPing] })
    expect(await chooseForWant(none, want)).toEqual({
      kind: 'no_fit',
      listed: true,
      testSellers: false,
      fits: 0,
    })
  })
})

describe('what would have to change', () => {
  const refusal = (code: string, amounts: RefusalAmounts | null = AMOUNTS) =>
    ({ code, layer: 'sdk', amounts }) as Parameters<typeof wantChange>[0]
  const terms = serviceOfferTerms(gpuHour(SELLER, 4), 4, NOW, settlement)

  it('names the supplier, the category or the limit, with the least that lets this through', () => {
    expect(wantChange(refusal('mandate.supplier_not_allowed'), SELLER, terms)).toEqual({
      kind: 'name_supplier',
      supplier: SELLER,
    })
    expect(wantChange(refusal('mandate.category_not_allowed'), SELLER, terms)).toEqual({
      kind: 'allow_category',
      category: 'service',
    })
    expect(wantChange(refusal('mandate.over_open_reserves_cap'), SELLER, terms)).toEqual({
      kind: 'raise_limit',
      limit: 'open_reserves',
      to: 53,
    })
    expect(wantChange(refusal('mandate.over_price_limit'), SELLER, terms)).toEqual({
      kind: 'raise_price_limit',
      to: 16,
    })
    const period = {
      ...AMOUNTS,
      pricePeriodLimit: { limit: dollars(20), period: 7n * 24n * HOUR, committed: dollars(10) },
    }
    expect(wantChange(refusal('mandate.over_price_period_limit', period), SELLER, terms)).toEqual({
      kind: 'raise_price_period_limit',
      to: 26,
      period: 7n * 24n * HOUR,
    })
    expect(wantChange(refusal('mandate.ends_before_window', null), SELLER, terms)).toEqual({
      kind: 'extend_mandate',
      until: terms.backing.releaseDate,
    })
  })

  it('names none for a refusal no change an administrator approves lifts', () => {
    for (const code of ['keychain.over_daily_limit', 'mandate.expired', 'supplier.unknown']) {
      expect(wantChange(refusal(code), SELLER, terms)).toBeNull()
    }
  })
})

describe('a want whose best fit lists over the budget and opens its price', () => {
  /** Where the agent opens on $5 a unit, the budget's, by the secret `deps` gives. */
  const opening = bargainPrices(gpuHour(SELLER, 6), want, SECRET).opening

  /** A GPU hour listed at $6, four for $24 over the $20 budget, with its price open to bargaining. */
  const open = (supplier: string): ServiceOfferVersion => ({
    ...gpuHour(supplier, 6),
    negotiation: { open: ['unitPrice'], leadTime: null },
  })

  it('finds a test seller’s offer to bargain for at its listed total, and checks the mandate at the opening', async () => {
    const seller = sellerId(1)
    const d = deps({
      tested: sellers({ id: seller, name: 'Open (test business)', offers: [open(seller)] }),
    })
    const found = await discoverForWant(d.deps, want, NOW)
    expect(found.candidates.map((c) => [c.quote.total, c.bargain])).toEqual([[dollars(24), true]])
    const choice = await chooseForWant(d.deps, want)
    // At most 80% of the $5 a unit the $20 budget holds, however high the listing.
    expect(opening).toBeLessThanOrEqual(4_000_000n)
    expect(choice).toMatchObject({ kind: 'bargain', opening })
    expect(d.checked.map((v) => v.unitPrice)).toEqual([opening])
  })

  it("finds a listed seller's offer to bargain for as it finds a test seller's, and calls it no test business", async () => {
    const d = deps({ listed: [open(sellerId(1))] })
    const found = await discoverForWant(d.deps, want, NOW)
    expect(found.candidates).toMatchObject([
      { quote: { total: dollars(24) }, bargain: true, testBusiness: false },
    ])
    expect(await chooseForWant(d.deps, want)).toMatchObject({
      kind: 'bargain',
      opening,
      candidate: { supplier: { name: 'Listed Compute' }, testBusiness: false },
    })
    expect(d.checked.map((v) => v.unitPrice)).toEqual([opening])
    // One search finds the fits within the budget and the ones to bargain for.
    expect(d.searched).toHaveLength(2)
  })

  it('holds every listing Avow shows past the budget to the want itself', async () => {
    const over = gpuHour(sellerId(1), 6)
    const quantityOnly: ServiceOfferVersion = {
      ...gpuHour(sellerId(2), 6),
      negotiation: { open: ['quantity'], leadTime: null },
    }
    const late: ServiceOfferVersion = { ...open(sellerId(3)), rules: gpuHour(SELLER, 6, 48n).rules }
    const d = deps({ listed: [over, quantityOnly, late] })
    expect(await chooseForWant(d.deps, want)).toMatchObject({ kind: 'no_fit', fits: 0 })
    expect(d.checked).toEqual([])
  })

  it('checks at most the same number of listed fits to bargain for, and bargains with one', async () => {
    const all = Array.from({ length: WANT_CHECKS_MAX + 3 }, (_, i) => open(sellerId(i + 1)))
    const refused = deps({ listed: all, refuse: () => ({}) })
    expect((await chooseForWant(refused.deps, want)).kind).toBe('needs_approval')
    expect(refused.checked.filter((v) => v.unitPrice === opening)).toHaveLength(WANT_CHECKS_MAX)
    const passing = deps({ listed: all })
    expect((await chooseForWant(passing.deps, want)).kind).toBe('bargain')
    expect(passing.checked).toHaveLength(1)
  })

  it('books a fixed-price fit within the budget first, and passes over an over-budget offer that opens nothing', async () => {
    const [a, b, c] = [sellerId(1), sellerId(2), sellerId(3)]
    const d = deps({
      tested: sellers(
        { id: a, name: 'Open (test business)', offers: [open(a)] },
        { id: b, name: 'Fixed (test business)', offers: [gpuHour(b, 5)] },
        { id: c, name: 'Over (test business)', offers: [gpuHour(c, 6)] },
      ),
    })
    const found = await discoverForWant(d.deps, want, NOW)
    expect(found.candidates.map((x) => [x.version.supplier, x.bargain ?? false])).toEqual([
      [b, false],
      [a, true],
    ])
    expect(await chooseForWant(d.deps, want)).toMatchObject({ kind: 'book' })
  })

  it('names what it passed over when the soonest the person asked for is a seller to bargain with', async () => {
    const [a, b] = [sellerId(1), sellerId(2)]
    // The fixed fit delivers in 6 hours, and the one to bargain for in 1.
    const d = deps({
      tested: sellers(
        { id: a, name: 'Open (test business)', offers: [open(a)] },
        { id: b, name: 'Fixed (test business)', offers: [gpuHour(b, 5, 6n)] },
      ),
    })
    const choice = await chooseForWant(d.deps, { ...want, pick: 'soonest' })
    expect(choice).toMatchObject({ kind: 'bargain', picked: { pick: 'soonest', by: 'asked' } })
    expect(
      choice.kind === 'bargain' && choice.picked?.behind.map((c) => c.version.supplier),
    ).toEqual([b])
  })

  it('passes a fit to bargain for over when the mandate refuses the opening, saying what would change', async () => {
    const seller = sellerId(1)
    const d = deps({
      tested: sellers({ id: seller, name: 'Open (test business)', offers: [open(seller)] }),
      refuse: () => ({}),
    })
    const choice = await chooseForWant(d.deps, want)
    expect(choice).toMatchObject({
      kind: 'needs_approval',
      best: { candidate: { bargain: true }, change: { kind: 'name_supplier', supplier: seller } },
    })
  })
})

describe('a want under a weekly budget with a way to pick set once', () => {
  /** The mandate a weekly budget lands, $20 a booking and $60 in total. */
  const BUDGET: Mandate = {
    ...MANDATE,
    categories: ['compute', 'service'],
    capPerCommitment: dollars(20),
    capOpenReserves: dollars(20),
    priceCapPerCommitment: dollars(20),
    pricePeriodLimit: { amount: dollars(60), period: 7n * 86_400n },
  }
  const cheapSlow = gpuHour(sellerId(1), 3, 6n)
  const dearFast = gpuHour(sellerId(2), 4, 1n)
  const middle = gpuHour(sellerId(3), 4, 3n)
  const all = [cheapSlow, dearFast, middle]

  it('books the soonest delivered among every fit it checked, naming the others it checked', async () => {
    const { deps: d } = deps({ listed: all })
    const choice = await chooseForWant(
      {
        ...d,
        mandate: async () => BUDGET,
        beganAsBudget: async () => true,
        preference: async () => 'soonest',
      },
      want,
    )
    expect(choice.kind === 'book' && choice.candidate.version).toBe(dearFast)
    expect(choice.kind === 'book' && choice.picked).toMatchObject({
      pick: 'soonest',
      by: 'preference',
    })
    expect(choice.kind === 'book' && choice.picked?.behind.map((c) => c.version)).toEqual([
      cheapSlow,
      middle,
    ])
  })

  it('books the cheapest under a weekly budget with no way to pick set, naming what it passed over', async () => {
    const { deps: d } = deps({ listed: all })
    const choice = await chooseForWant(
      { ...d, mandate: async () => BUDGET, beganAsBudget: async () => true },
      want,
    )
    expect(choice.kind === 'book' && choice.candidate.version).toBe(cheapSlow)
    expect(choice.kind === 'book' && choice.picked).toMatchObject({
      pick: 'cheapest',
      by: 'budget_default',
    })
    expect(choice.kind === 'book' && choice.picked?.behind.map((c) => c.version)).toEqual([
      dearFast,
      middle,
    ])
  })

  it('names only fits the check passed, never one it refused or never read', async () => {
    const { deps: d } = deps({
      listed: all,
      refuse: (offer) => (offer === dearFast ? {} : null),
    })
    const choice = await chooseForWant(
      {
        ...d,
        mandate: async () => BUDGET,
        beganAsBudget: async () => true,
        preference: async () => 'soonest',
      },
      want,
    )
    // The soonest was refused, so the next soonest that passed is booked.
    expect(choice.kind === 'book' && choice.candidate.version).toBe(middle)
    expect(choice.kind === 'book' && choice.picked?.behind.map((c) => c.version)).toEqual([
      cheapSlow,
    ])
  })

  it('books the cheapest when the person said in this want to stop picking the kept way', async () => {
    const { deps: d } = deps({ listed: all })
    const choice = await chooseForWant(
      {
        ...d,
        mandate: async () => BUDGET,
        beganAsBudget: async () => true,
        preference: async () => 'soonest',
      },
      { ...want, ignoreKeptPick: true },
    )
    expect(choice.kind === 'book' && choice.candidate.version).toBe(cheapSlow)
    expect(choice.kind === 'book' && choice.picked?.by).toBe('budget_default')
  })

  it("ignores the preference under a mandate that isn't a weekly budget", async () => {
    const { deps: d } = deps({ listed: all })
    const choice = await chooseForWant({ ...d, preference: async () => 'soonest' }, want)
    expect(choice.kind === 'book' && choice.candidate.version).toBe(cheapSlow)
    expect(choice.kind === 'book' && choice.picked).toBeNull()
  })

  it('takes what the person said in this want over what they set once, under any mandate', async () => {
    const { deps: d } = deps({ listed: all })
    const choice = await chooseForWant(
      { ...d, preference: async () => 'soonest' },
      { ...want, pick: 'cheapest' },
    )
    expect(choice.kind === 'book' && choice.candidate.version).toBe(cheapSlow)
    expect(choice.kind === 'book' && choice.picked?.by).toBe('asked')
  })

  it("reads the budget on the key's first mandate, so a replacement never changes how it picks", async () => {
    const { deps: d } = deps({ listed: all })
    // The key began under the budget, and a later mandate that replaced it isn't shaped as one.
    const replaced = { ...BUDGET, replaces: `0x${'ab'.repeat(32)}` as `0x${string}` }
    const began = await chooseForWant(
      {
        ...d,
        mandate: async () => replaced,
        beganAsBudget: async () => true,
        preference: async () => 'soonest',
      },
      want,
    )
    expect(began.kind === 'book' && began.candidate.version).toBe(dearFast)
    // A key that began otherwise picks by the usual ranking, whatever its mandate now looks like.
    const not = await chooseForWant(
      {
        ...d,
        mandate: async () => BUDGET,
        beganAsBudget: async () => false,
        preference: async () => 'soonest',
      },
      want,
    )
    expect(not.kind === 'book' && not.candidate.version).toBe(cheapSlow)
    expect(not.kind === 'book' && not.picked).toBeNull()
  })
})

describe('a want whose person named the seller', () => {
  const [practice, cheaper, twin] = [sellerId(1), sellerId(2), sellerId(3)]
  const names = {
    [practice]: 'Practice GPU Co',
    [cheaper]: 'Harbour Compute',
    [twin]: 'Practice GPU Co',
  }
  const asked: Want = {
    ...want,
    seller: 'Practice GPU Co',
    words: '4 GPU hours from Practice GPU Co',
  }
  const open: ServiceOfferVersion = {
    ...gpuHour(practice, 6),
    negotiation: { open: ['unitPrice'], leadTime: null },
  }
  const refused = async (run: Promise<unknown>) => {
    const error = await run.then(
      () => null,
      (e: unknown) => e,
    )
    if (!(error instanceof WantWordsRefused)) throw new Error('it refuses the want')
    return error.problem
  }

  it('bargains with that seller over the budget, though another fits for less', async () => {
    const d = deps({ listed: [gpuHour(cheaper, 3), open], names })
    expect(await chooseForWant(d.deps, asked)).toMatchObject({
      kind: 'bargain',
      candidate: { version: { supplier: practice } },
      passedOver: [],
    })
    expect(d.checked.map((v) => v.supplier)).toEqual([practice])
  })

  it('names the seller as the change when the rules do not allow it, and checks nobody else', async () => {
    const d = deps({
      listed: [gpuHour(cheaper, 3), gpuHour(practice, 4)],
      names,
      refuse: (v) => (v.supplier === practice ? {} : null),
    })
    expect(await chooseForWant(d.deps, asked)).toMatchObject({
      kind: 'needs_approval',
      best: { candidate: { version: { supplier: practice } } },
      lift: { changes: [{ kind: 'name_supplier', supplier: practice }] },
    })
    expect(d.checked.map((v) => v.supplier)).toEqual([practice])
  })

  it('takes the one the rules name when two share the name, and says so', async () => {
    const d = deps({ listed: [gpuHour(practice, 4), gpuHour(twin, 3)], names })
    const allowing = { ...d.deps, mandate: async () => ({ ...MANDATE, suppliers: [practice] }) }
    expect(await chooseForWant(allowing, asked)).toMatchObject({
      kind: 'book',
      candidate: { version: { supplier: practice } },
      settled: { businessId: practice, name: 'Practice GPU Co', copies: 1 },
    })
    expect(d.checked.map((v) => v.supplier)).toEqual([practice])
  })

  it('asks when two sellers share the name and the rules name both, saying so', async () => {
    const d = deps({ listed: [gpuHour(practice, 4), gpuHour(twin, 3)], names })
    const allowing = {
      ...d.deps,
      mandate: async () => ({ ...MANDATE, suppliers: [practice, twin] }),
    }
    const problem = await refused(chooseForWant(allowing, asked))
    expect(problem).toMatchObject({
      code: 'want.seller_unclear',
      sellers: [
        { seller: twin, name: 'Practice GPU Co', allowed: true },
        { seller: practice, name: 'Practice GPU Co', allowed: true },
      ],
    })
    expect(problem.detail).toContain('never choose for them')
    expect(problem.detail).toContain(practice)
    expect(problem.detail).toContain(twin)
    expect(d.checked).toEqual([])
    // The ID the person chose settles it.
    const chosen = { ...asked, seller: practice, words: `4 GPU hours from ${practice}` }
    expect(await chooseForWant(allowing, chosen)).toMatchObject({
      kind: 'book',
      candidate: { version: { supplier: practice } },
    })
  })

  it('asks when the seller meant sells something else and one that shares its name has the fit', async () => {
    const d = deps({ listed: [listedTranscript(practice), gpuHour(twin, 3)], names })
    expect((await refused(chooseForWant(d.deps, asked))).code).toBe('want.seller_unclear')
    const job = deps({ listed: [listedArchiveJob(practice), gpuHour(twin, 3)], names })
    expect((await refused(chooseForWant(job.deps, asked))).code).toBe('want.seller_unclear')
    expect([...d.checked, ...job.checked]).toEqual([])
  })

  it('books nobody when that seller has nothing that fits, and says what it lists', async () => {
    const d = deps({ listed: [gpuHour(cheaper, 3), gpuHour(practice, 6)], names })
    const problem = await refused(chooseForWant(d.deps, asked))
    expect(problem.code).toBe('want.seller_no_fit')
    expect(problem.detail).toContain('nobody else was booked in its place')
    expect(problem.detail).toContain('at $6 a unit, $24 for 4, its price not open to bargaining')
    expect(d.checked).toEqual([])
  })

  it('books nobody when it sees no such seller', async () => {
    const d = deps({ listed: [gpuHour(cheaper, 3)], names })
    expect((await refused(chooseForWant(d.deps, asked))).code).toBe('want.seller_unfound')
    const none = deps({ listed: null, tested: sellers() })
    expect((await refused(chooseForWant(none.deps, asked))).code).toBe('want.seller_unfound')
    expect(d.checked).toEqual([])
  })

  it('takes a name alone from a cut list only for a seller the rules name', async () => {
    const d = deps({ listed: [gpuHour(practice, 4)], names, more: true })
    const problem = await refused(chooseForWant(d.deps, asked))
    expect(problem.code).toBe('want.seller_unclear')
    expect(problem.detail).toContain('Avow lists more offers than one answer holds')
    const allowing = { ...d.deps, mandate: async () => ({ ...MANDATE, suppliers: [practice] }) }
    expect((await chooseForWant(allowing, asked)).kind).toBe('book')
  })

  it('reads nothing for a seller the words never said, or one they said and it lacks', async () => {
    const d = deps({ listed: [gpuHour(cheaper, 3)], names })
    for (const wrong of [
      { ...asked, seller: 'Harbour Compute' },
      { ...want, words: asked.words as string },
    ]) {
      expect((await refused(chooseForWant(d.deps, wrong))).code).toBe('want.seller_unsaid')
    }
    expect(d.searched).toEqual([])
  })
})

describe('cheap listings meant to crowd a seller out', () => {
  const [ticked, stranger] = [sellerId(1), sellerId(9)]
  const names = { [ticked]: 'Practice GPU Co', [stranger]: 'Junk Compute' }
  /** The ticked seller's $6 hour, four for $24, over the $20 budget and open to bargaining. */
  const open: ServiceOfferVersion = {
    ...gpuHour(ticked, 6),
    negotiation: { open: ['unitPrice'], leadTime: null },
  }
  /** One stranger's many items, each cheaper than the ticked seller's. */
  const junk = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...gpuHour(stranger, 1),
      item: { name: `Test GPU hour ${i}`, summary: 'Cheap' },
    }))
  const rules = async () => ({ ...MANDATE, suppliers: [ticked] })
  const refuse = (v: ServiceOfferVersion) => (v.supplier === ticked ? null : {})
  const asked: Want = {
    ...want,
    seller: 'Practice GPU Co',
    words: '4 GPU hours from Practice GPU Co',
  }

  it('never keep an unnamed want from the seller the rules name', async () => {
    for (const count of [9, 10, 40]) {
      const d = deps({ listed: [...junk(count), open], names, refuse })
      const choice = await chooseForWant({ ...d.deps, mandate: rules }, want)
      expect(choice, String(count)).toMatchObject({
        kind: 'bargain',
        candidate: { version: { supplier: ticked } },
      })
      expect(d.checked).toHaveLength(WANT_CHECKS_MAX)
    }
  })

  it("never offer to add the stranger while a change lets the rules' own seller through", async () => {
    const d = deps({
      listed: [...junk(10), open],
      names,
      refuse: (v) => (v.supplier === ticked ? { code: 'mandate.over_commitment_cap' } : {}),
    })
    expect(await chooseForWant({ ...d.deps, mandate: rules }, want)).toMatchObject({
      kind: 'needs_approval',
      best: { candidate: { version: { supplier: ticked } } },
      lift: { changes: [{ kind: 'raise_limit' }] },
    })
  })

  it("never refuse a want for a stranger's cheap item its words don't account for", async () => {
    const pass = {
      ...gpuHour(stranger, 1),
      item: { name: 'Test GPU pass', summary: 'Cheap' },
    }
    const d = deps({ listed: [pass, gpuHour(ticked, 4)], names, refuse })
    const worded = { ...want, what: 'gpu', words: '2 GPUs for 2 hours' }
    const choice = await chooseForWant({ ...d.deps, mandate: rules }, worded)
    expect(choice).toMatchObject({ kind: 'book', candidate: { version: { supplier: ticked } } })
  })

  /** Avow before it put the rules' sellers first: the cheapest 50 of a search and no more. */
  const cheapestOnly = (listed: ServiceOfferVersion[], forSellers: ServiceOfferVersion[]) => {
    const d = deps({ names, refuse })
    const answer =
      (of: ServiceOfferVersion[]): WantDeps['search'] =>
      async (input) => {
        const search = offerSearchOf(input)
        const matches = of
          .filter((v) => offerFits(search, v, NOW))
          .map((v) => offerMatch(search, v, names[v.supplier] as string, NOW))
        const result = offerSearchResult({
          search,
          checkedAt: NOW,
          mandate: `0x${'cd'.repeat(32)}`,
          eligible: [],
          needingApproval: matches.map((m) => ({ ...m, need: 'mandate.over_price_limit' })),
        })
        return { ok: true, result }
      }
    const search: WantDeps['search'] = (input) =>
      (input.query ? answer(listed) : answer(forSellers))(input)
    return { ...d.deps, mandate: rules, search }
  }

  it('leave a named seller to be found in the look for sellers, against an older Avow', async () => {
    const d = cheapestOnly([...junk(60), open], [open])
    expect(await chooseForWant(d, asked)).toMatchObject({
      kind: 'bargain',
      candidate: { version: { supplier: ticked } },
    })
  })

  it("are never said to be the seller's own doing when they cut both answers short", async () => {
    const late = { ...gpuHour(ticked, 4, 48n), item: { name: 'Night GPU hour', summary: 'Late' } }
    const hidden = cheapestOnly([...junk(60), open], [late])
    const error = await chooseForWant(hidden, asked).catch((e: unknown) => e)
    if (!(error instanceof WantWordsRefused)) throw new Error('it refuses')
    expect(error.problem.code).toBe('want.seller_no_fit')
    expect(error.problem.detail).toContain('This agent saw nothing from')
    expect(error.problem.detail).toContain('one may be among those it left out')
    expect(error.problem.detail).not.toContain('lists nothing that fits')
  })
})

describe('a want told of no seller whose words name one outside the rules', () => {
  it('goes on, and carries who else the words name', async () => {
    const [ticked, asked] = [sellerId(1), sellerId(2)]
    const names = { [ticked]: 'Harbour Compute', [asked]: 'Practice GPU Co' }
    const d = deps({ listed: [gpuHour(ticked, 3), gpuHour(asked, 4)], names })
    const rules = { ...d.deps, mandate: async () => ({ ...MANDATE, suppliers: [ticked] }) }
    const words = 'ask Practice GPU Co for 4 GPU hours'
    expect(await chooseForWant(rules, { ...want, words })).toMatchObject({
      kind: 'book',
      candidate: { version: { supplier: ticked } },
      alsoNamed: { businessId: asked, name: 'Practice GPU Co' },
    })
    // One called Most, listed cheap, neither stops the want nor is spoken of.
    const most = deps({
      listed: [gpuHour(ticked, 3), gpuHour(asked, 1)],
      names: { ...names, [asked]: 'Most' },
    })
    const choice = await chooseForWant(
      { ...most.deps, mandate: rules.mandate },
      { ...want, words: '4 GPU hours for at most $20' },
    )
    expect(choice.kind).toBe('book')
    expect(choice.alsoNamed).toBeUndefined()
  })
})

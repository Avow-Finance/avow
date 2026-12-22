import { afterEach, describe, expect, it, vi } from 'vitest'
// Through the package's entry, since these modules import each other in a circle that loads only
// in its order.
import {
  dollars,
  enforceableTerms,
  SETUP_BUDGET_JUST_OVER,
  type ServiceOfferVersion,
  type SetupBooking,
  type SetupBudget,
  type SetupBudgetCase,
  type SetupBudgetCaseKind,
  type SetupBudgetChoice,
  serviceOfferTerms,
  setupBookingJson,
  setupBudgetEnd,
  setupBudgetPreview,
  setupBudgetProblem,
  TESTNET_DEMO_PROFILE,
  type Terms,
  termsHash,
  termsPrice,
  toWire,
} from './index.js'
import * as mandates from './mandate.js'
import { ARBITER, demoRequest, id, NOW, newKey, PAYEE, SALT, TOKEN } from './test-helpers.js'

const SELLER = 'biz_tinderbrook'
const OTHERS = ['biz_ashgrove', 'biz_seller_one']

/** Avow's demo want, 192 test hours at the unit price given, with a 20% reserve unless told. */
function serviceBooking(unitPrice: bigint, quantity = 192, reserveBps = 2_000): SetupBooking {
  const offer: ServiceOfferVersion = {
    supplier: SELLER,
    item: { name: 'Test H100 hour', summary: 'A test hour of H100 time from a test business.' },
    currency: 'USD',
    unitPrice,
    rules: {
      evidence: 'None. This is a test item and nothing is delivered.',
      leadTime: 3_600n,
      maxPerBooking: 200,
      dailyCapacity: 3,
      freeCancelWindow: 900n,
      lateCancellationBps: reserveBps,
      noShowBps: reserveBps,
      payment: { route: 'invoice', dueAfterDelivery: 86_400n },
    },
  }
  const terms = serviceOfferTerms(offer, quantity, NOW, {
    arbiter: ARBITER,
    day90SupplierShareBps: 5000,
  })
  return bookingOf(terms, SELLER, 'service')
}

const bookingOf = (terms: Terms, supplier: string, category: string): SetupBooking => ({
  supplier,
  payee: PAYEE,
  category,
  commitmentId: id('the setup booking'),
  salt: SALT,
  terms,
  termsHash: termsHash(terms, SALT),
  reserve: enforceableTerms(terms).reserve,
})

/** $384 with a $76.80 reserve. */
const booking = serviceBooking(dollars(2))

const budgetOf = (choice: SetupBudgetChoice, suppliers = [SELLER, ...OTHERS]): SetupBudget => ({
  ...choice,
  suppliers,
  expiry: setupBudgetEnd(NOW),
})

function preview(
  choice: SetupBudgetChoice,
  own: SetupBooking = booking,
  suppliers?: string[],
): SetupBudgetCase[] {
  const budget = budgetOf(choice, suppliers)
  // Every case here is a choice a person could make.
  expect(setupBudgetProblem(budget, choice, own, NOW)).toBeNull()
  return setupBudgetPreview({
    budget,
    choice,
    booking: own,
    token: TOKEN,
    profile: TESTNET_DEMO_PROFILE,
    now: NOW,
  })
}

/** The verdict each case is there to show. The check's answer has to be exactly this one. */
const EXPECTED: Record<SetupBudgetCaseKind, 'allowed' | string> = {
  'at-amount': 'allowed',
  'own-booking': 'allowed',
  'over-amount': 'mandate.over_price_limit',
  'over-week': 'mandate.over_price_period_limit',
  job: 'mandate.category_not_allowed',
  'other-seller': 'mandate.supplier_not_allowed',
}
const said = (c: SetupBudgetCase) => (c.allowed ? 'allowed' : c.reason)

const find = (cases: SetupBudgetCase[], kind: SetupBudgetCaseKind) => {
  const found = cases.find((c) => c.kind === kind)
  if (!found) throw new Error(`No ${kind} case`)
  return found
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a budget's cases", () => {
  it('shows a $400 budget with $1,200 a week beside a $384 booking', () => {
    const after = { count: 1, committed: dollars(384) }
    expect(preview({ amount: dollars(400), weeklyTotal: dollars(1200) })).toEqual([
      {
        kind: 'at-amount',
        price: dollars(400),
        category: 'service',
        before: after,
        allowed: true,
        needsReservesBack: false,
      },
      {
        kind: 'over-amount',
        price: dollars(400) + SETUP_BUDGET_JUST_OVER,
        category: 'service',
        before: after,
        allowed: false,
        reason: 'mandate.over_price_limit',
      },
      {
        kind: 'over-week',
        price: dollars(400),
        category: 'service',
        before: { count: 3, committed: dollars(1184) },
        allowed: false,
        reason: 'mandate.over_price_period_limit',
      },
      {
        kind: 'job',
        price: dollars(400),
        category: 'compute-job',
        before: after,
        allowed: false,
        reason: 'mandate.category_not_allowed',
      },
    ])
  })

  const prices = [dollars(2), dollars(1), 2_083_333n]
  const amounts = [400n, 401n, 750n, 3000n].map((n) => n * 1_000_000n)
  const totals: [string, (a: bigint) => bigint][] = [
    ['1x', (a) => a],
    ['1x and a cent', (a) => a + 10_000n],
    ['2x', (a) => a * 2n],
    ['2.5x', (a) => (a * 5n) / 2n],
    ['3x', (a) => a * 3n],
    ['7x less a micro', (a) => a * 7n - 1n],
    ['7x', (a) => a * 7n],
  ]
  const grid = prices.flatMap((p) =>
    amounts.flatMap((a) => totals.map(([name, total]) => [p, a, name, total(a)] as const)),
  )

  it.each(grid)(
    'gets the verdict each case is there to show, unit price %s, amount %s, total %s',
    (unitPrice, amount, _name, weeklyTotal) => {
      const own = serviceBooking(unitPrice)
      const ownPrice = termsPrice(own.terms)
      for (const suppliers of [[SELLER], [SELLER, ...OTHERS]]) {
        const cases = preview({ amount, weeklyTotal }, own, suppliers)
        expect(cases.map((c) => [c.kind, said(c)])).toEqual(
          cases.map((c) => [c.kind, EXPECTED[c.kind]]),
        )
        const roomForAnother = ownPrice + amount <= weeklyTotal
        expect(cases.map((c) => c.kind)).toEqual([
          roomForAnother ? 'at-amount' : 'own-booking',
          'over-amount',
          'over-week',
          suppliers.length > 1 ? 'job' : 'other-seller',
        ])
        // The ones before it fit the week, and one more at the amount doesn't.
        const last = find(cases, 'over-week')
        const more = (weeklyTotal - ownPrice) / amount
        expect(last.before).toEqual({
          count: 1 + Number(more),
          committed: ownPrice + amount * more,
        })
        expect(last.before.committed).toBeLessThanOrEqual(weeklyTotal)
        expect(last.before.committed + last.price).toBeGreaterThan(weeklyTotal)
        expect(find(cases, 'over-amount').price).toBe(amount + SETUP_BUDGET_JUST_OVER)
      }
    },
  )

  it("shows the setup's own booking when the least total leaves no room for another", () => {
    const [first, , overWeek] = preview({ amount: dollars(400), weeklyTotal: dollars(400) })
    expect(first).toEqual({
      kind: 'own-booking',
      price: dollars(384),
      category: 'service',
      before: { count: 0, committed: 0n },
      allowed: true,
      needsReservesBack: false,
    })
    expect(overWeek?.before).toEqual({ count: 1, committed: dollars(384) })
  })

  it('allows seven bookings at the amount and no eighth at the most total', () => {
    const cases = preview({ amount: dollars(384), weeklyTotal: dollars(384 * 7) })
    expect(find(cases, 'over-week').before).toEqual({ count: 7, committed: dollars(384 * 7) })
  })

  it('follows the amount and the total as the person changes them', () => {
    const seen = [
      [400, 1200],
      [500, 1200],
      [400, 2000],
    ].map(([a, t]) => {
      const cases = preview({ amount: dollars(a as number), weeklyTotal: dollars(t as number) })
      return [find(cases, 'over-amount').price, find(cases, 'over-week').before.count]
    })
    expect(seen).toEqual([
      [400_010_000n, 3],
      [500_010_000n, 2],
      [400_010_000n, 5],
    ])
  })

  it('says when a booking is allowed only once the reserve before it is back', () => {
    const whole = serviceBooking(dollars(2), 192, 10_000)
    const [first] = preview({ amount: dollars(400), weeklyTotal: dollars(1200) }, whole)
    expect(first).toMatchObject({ kind: 'at-amount', allowed: true, needsReservesBack: true })
  })

  it('reads a GPU booking, whose reserve can be over its price', () => {
    const r = demoRequest(newKey().address)
    const gpu = bookingOf(r.terms, r.supplier, r.category)
    const cases = preview({ amount: dollars(500), weeklyTotal: dollars(500) }, gpu, [
      r.supplier,
      SELLER,
    ])
    // $12 of the week is spent, so no $500 booking fits after it.
    expect(cases[0]).toMatchObject({ kind: 'own-booking', price: dollars(12), category: 'compute' })
    expect(cases.map(said)).toEqual(cases.map((c) => EXPECTED[c.kind]))
  })

  it('names a seller outside the budget whatever the budget calls its one seller', () => {
    const own = { ...booking, supplier: 'other-seller' }
    const cases = preview({ amount: dollars(400), weeklyTotal: dollars(1200) }, own, [own.supplier])
    expect(said(find(cases, 'other-seller'))).toBe('mandate.supplier_not_allowed')
  })

  it('leaves the budget and the booking as they were', () => {
    const wire = JSON.stringify(toWire(booking))
    preview({ amount: dollars(400), weeklyTotal: dollars(1200) })
    expect(JSON.stringify(toWire(booking))).toBe(wire)
    expect(setupBookingJson.safeParse(JSON.parse(wire)).success).toBe(true)
  })
})

describe('whose answer a case carries', () => {
  const choice = { amount: dollars(400), weeklyTotal: dollars(1200) }

  it("is the check's when it refuses everything", () => {
    vi.spyOn(mandates, 'checkMandate').mockReturnValue({
      result: 'denied',
      reason: 'mandate.revoked',
    })
    const cases = preview(choice)
    expect(cases.map((c) => c.kind)).toEqual(['at-amount', 'over-amount', 'over-week', 'job'])
    expect(cases.map(said)).toEqual(cases.map(() => 'mandate.revoked'))
    // A refused booking was never made, so none counts as coming before.
    expect(cases.every((c) => c.before.count === 0)).toBe(true)
  })

  it("is the check's when it allows everything, and the week's walk still ends", () => {
    vi.spyOn(mandates, 'checkMandate').mockReturnValue({ result: 'approved', reason: 'approved' })
    const cases = preview(choice)
    expect(cases.map(said)).toEqual(['allowed', 'allowed', 'allowed', 'allowed'])
  })

  it('is a refusal when the check hands the booking to a person', () => {
    vi.spyOn(mandates, 'checkMandate').mockReturnValue({
      result: 'needs_human',
      reason: 'approval.human_required',
    })
    expect(preview(choice).map(said)).toEqual(Array(4).fill('approval.human_required'))
  })

  it("is the check's for a budget that already ended", () => {
    const cases = setupBudgetPreview({
      budget: { ...budgetOf(choice), expiry: NOW },
      choice,
      booking,
      token: TOKEN,
      profile: TESTNET_DEMO_PROFILE,
      now: NOW,
    })
    expect(cases.map(said)).toEqual(Array(4).fill('mandate.expired'))
  })
})

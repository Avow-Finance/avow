import { zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { formatUsd } from './amount-words.js'
import { approvalBasisHash, approvalTermsHash } from './approval-request.js'
import { defaultBusinessName } from './business-name.js'
import { digestOf, humanApprovalTypedData, mandateHash } from './eip712.js'
import {
  budgetDependenciesProblem,
  periodLimitProblem,
  periodStart,
  validateMandate,
} from './mandate.js'
import { termsPrice } from './price.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import {
  mandateCarriesSetupBuyer,
  SETUP_APPROVAL_BOOKING_TYPES,
  SETUP_APPROVAL_TYPES,
  type SetupApproval,
  type SetupBookingProof,
  type SetupCompletion,
  type SetupRequest,
  setupApprovalDigest,
  setupApprovalJson,
  setupApprovalProblem,
  setupApprovalRuleKind,
  setupApprovalTypedData,
  setupBookingAnswerJson,
  setupBookingApprovalDigest,
  setupCompletionBookingProblem,
  setupCompletionJson,
  setupCompletionJsonWith,
} from './setup-approval.js'
import {
  BOUND_SIGNATURE,
  isBoundBookingApproval,
  type SetupBooking,
  setupBookingApprovalExpiry,
  setupBookingApprovalOf,
  setupBookingLapse,
  setupBookingProblem,
} from './setup-booking.js'
import {
  budgetBuyer,
  isBudgetBuyer,
  isSetupBudgetMandate,
  isWeeklyBudgetEnd,
  NO_SETUP_CHOICES,
  parseSetupChoices,
  SETUP_BUDGET_CATEGORIES,
  SETUP_BUDGET_DAYS,
  SETUP_BUDGET_DEFAULT,
  SETUP_BUDGET_WEEK,
  SETUP_BUDGET_WEEKLY_BOOKINGS,
  SETUP_BUDGET_WEEKLY_MOST_BOOKINGS,
  type SetupBudget,
  type SetupBudgetChoice,
  setupAllowedJson,
  setupBudgetBounds,
  setupBudgetEnd,
  setupBudgetJson,
  setupBudgetMandateProblem,
  setupBudgetProblem,
  setupBudgetWeeklyDefault,
  setupBudgetWeeklyMost,
  setupChoiceMandateProblem,
  setupWeeklyTotalBounds,
} from './setup-budget.js'
import { reasonsFit, type SetupBuyer, TRIAL_CATEGORIES } from './setup-proposal.js'
import {
  NO_SETUP_CEILINGS,
  SETUP_LIFETIME,
  type SetupApproved,
  type SetupCeilings,
  type SetupTerms,
  setupApprovedHash,
  setupApprovedJson,
  setupApprovedProblem,
  setupAskJson,
  setupTermsJson,
  setupTermsProblem,
} from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import {
  DOMAIN,
  demoMandate,
  demoRequest,
  id,
  NOW,
  newKey,
  OTHER_LOCK,
  SALT,
  TOKEN,
} from './test-helpers.js'
import { CHAINED_TERMS_VERSION, type Mandate } from './types.js'
import { endOfUtcDay, DAY as UTC_DAY } from './utc-day.js'
import { isSupportedMessageVersion, SETUP_APPROVAL_BOOKING_VERSION } from './version.js'
import { toWire } from './wire.js'

const agent = newKey()
const account = newKey()
const reserveRequest = demoRequest(agent.address)
const enforced = enforceableTerms(reserveRequest.terms)
const REQUEST_ID = 'ab'.repeat(16)
const DAY = 86_400n
const endOfDay = (t: bigint) => (t / DAY + 1n) * DAY - 1n
const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))

const booking: SetupBooking = {
  supplier: reserveRequest.supplier,
  payee: reserveRequest.payee,
  category: reserveRequest.category,
  commitmentId: reserveRequest.commitmentId,
  salt: SALT,
  terms: reserveRequest.terms,
  termsHash: termsHash(reserveRequest.terms, SALT),
  reserve: enforced.reserve,
}
const PRICE = termsPrice(booking.terms)
const LAPSE = setupBookingLapse(booking)
/** The least a budget may be beside this booking, its price or its reserve, whichever is more. */
const LEAST = PRICE > booking.reserve ? PRICE : booking.reserve

/** The narrow mandate Allow once approves. */
const once: SetupBuyer = {
  suppliers: [booking.supplier],
  capPerCommitment: booking.reserve,
  capOpenReserves: booking.reserve,
  pricePeriodLimit: null,
  expiry: endOfDay(enforced.releaseDate),
}
/** A budget set to `amount`, with the total for the week left at its default. */
const pick = (amount: bigint): SetupBudgetChoice => ({
  amount,
  weeklyTotal: setupBudgetWeeklyDefault(amount),
})
const budget: SetupBudget = {
  ...pick(LEAST * 2n),
  suppliers: [booking.supplier, 'biz_other_seller'],
  expiry: setupBudgetEnd(NOW),
}
const business = { legalName: 'Acme Robotics', country: 'JP' }
const terms: SetupTerms = {
  business,
  label: 'Research agent',
  chainId: 42431,
  buyer: once,
  seller: null,
  reasons: {
    buyer: {
      suppliers: 'It sells the booking',
      capPerCommitment: 'The booking reserves this much',
      capOpenReserves: 'This one booking is all it holds',
      expiry: 'Until the reserve comes back',
    },
    seller: null,
  },
  booking,
  budget,
}
const checks = { agentKey: agent.address, now: NOW, ceilings: NO_SETUP_CEILINGS }
const ceilings = (c: Partial<SetupCeilings>) => ({
  ...checks,
  ceilings: { ...NO_SETUP_CEILINGS, ...c },
})

describe("a budget's shape", () => {
  it('is services and GPU time for about a week, $100 when the person named none', () => {
    expect(SETUP_BUDGET_CATEGORIES).toEqual(TRIAL_CATEGORIES)
    expect(SETUP_BUDGET_CATEGORIES).not.toContain('compute-job')
    expect(SETUP_BUDGET_DAYS).toBe(7n)
    expect(SETUP_BUDGET_DEFAULT).toBe(100_000_000n)
  })

  it('reads an amount, its suppliers once each and an end, and nothing else', () => {
    expect(setupBudgetJson.safeParse(wire(budget)).success).toBe(true)
    expect(setupBudgetJson.safeParse({ ...wire(budget), categories: ['job'] }).success).toBe(false)
    expect(
      setupBudgetJson.safeParse({ ...wire(budget), suppliers: ['biz_a', 'biz_a'] }).success,
    ).toBe(false)
    expect(setupBudgetJson.safeParse({ ...wire(budget), suppliers: [] }).success).toBe(false)
    expect(setupBudgetJson.safeParse({ ...wire(budget), amount: '-1' }).success).toBe(false)
    const { weeklyTotal: _w, ...untotalled } = wire(budget)
    expect(setupBudgetJson.safeParse(untotalled).success).toBe(false)
  })

  it('reads a choice as once, or a budget with its amount', () => {
    expect(setupAllowedJson.safeParse({ kind: 'once' }).success).toBe(true)
    expect(
      setupAllowedJson.safeParse({
        kind: 'budget',
        amount: '400000000',
        weeklyTotal: '1200000000',
      }).success,
    ).toBe(true)
    expect(setupAllowedJson.safeParse({ kind: 'budget' }).success).toBe(false)
    expect(setupAllowedJson.safeParse({ kind: 'budget', amount: '400000000' }).success).toBe(false)
    expect(setupAllowedJson.safeParse({ kind: 'once', amount: '1' }).success).toBe(false)
    expect(setupAllowedJson.safeParse({ kind: 'always' }).success).toBe(false)
  })

  it('ends seven days on, at the end of that UTC day, and never later for a booking', () => {
    const release = enforced.releaseDate
    expect(setupBudgetEnd(release - DAY)).toBe(endOfDay(release - DAY + 7n * DAY))
    expect(setupBudgetEnd(release - 30n * DAY)).toBe(endOfDay(release - 23n * DAY))
    expect(setupBudgetEnd(release - 30n * DAY)).toBeLessThan(release)
    expect(setupBudgetEnd(NOW)).toBeGreaterThanOrEqual(release)
  })

  it('grants one mandate at an amount, the same price and reserve figure', () => {
    const b = budgetBuyer(budget, pick(400_000_000n))
    expect(b).toEqual({
      suppliers: budget.suppliers,
      categories: [...SETUP_BUDGET_CATEGORIES],
      capPerCommitment: 400_000_000n,
      capOpenReserves: 400_000_000n,
      priceLimit: 400_000_000n,
      pricePeriodLimit: { amount: 1_200_000_000n, period: SETUP_BUDGET_WEEK },
      expiry: budget.expiry,
    })
    expect(isBudgetBuyer(b, budget, pick(400_000_000n))).toBe(true)
    expect(isBudgetBuyer(b, budget, pick(500_000_000n))).toBe(false)
    expect(
      isBudgetBuyer(
        { ...b, categories: ['compute', 'compute-job', 'service'] },
        budget,
        pick(400_000_000n),
      ),
    ).toBe(false)
    expect(isBudgetBuyer(null, budget, pick(400_000_000n))).toBe(false)
  })
})

describe('a budget beside its booking', () => {
  it('stands at any amount from the booking price up', () => {
    expect(setupBudgetProblem(budget, budget, booking, NOW)).toBeNull()
    expect(setupBudgetProblem(budget, pick(LEAST), booking, NOW)).toBeNull()
  })

  it.each([
    ['an amount of zero', budget, 0n, booking, NOW, 'The budget is above zero'],
    [
      "a budget without the booking's supplier",
      { ...budget, suppliers: ['biz_other_seller'] },
      LEAST,
      booking,
      NOW,
      "The budget names the booking's supplier",
    ],
    [
      'a job',
      budget,
      LEAST,
      { ...booking, category: 'compute-job' },
      NOW,
      'The budget covers services and GPU time, and the booking is neither',
    ],
    [
      'an amount under the price',
      budget,
      PRICE - 1n,
      { ...booking, reserve: 1n },
      NOW,
      "The budget is at least the booking's price",
    ],
    [
      'an amount under the reserve',
      budget,
      PRICE,
      { ...booking, reserve: PRICE + 1n },
      NOW,
      "The budget holds at least the booking's reserve",
    ],
    [
      'an end already past',
      { ...budget, expiry: NOW },
      LEAST,
      booking,
      NOW,
      'The budget ends after now',
    ],
    [
      'an end before the release',
      { ...budget, expiry: enforced.releaseDate - 1n },
      LEAST,
      booking,
      NOW,
      "The budget lasts until the booking's reserve is released",
    ],
    [
      'an end past the week',
      { ...budget, expiry: setupBudgetEnd(NOW) + 1n },
      LEAST,
      booking,
      NOW,
      'The budget runs 7 days, to the end of that UTC day',
    ],
    [
      'an end short of the week',
      { ...budget, expiry: setupBudgetEnd(NOW) - DAY },
      LEAST,
      booking,
      NOW,
      'The budget runs 7 days, to the end of that UTC day',
    ],
    [
      'a booking past its lapse',
      budget,
      LEAST,
      booking,
      LAPSE,
      "The booking's terms can no longer be accepted",
    ],
  ])('refuses %s', (_, b, amount, bk, now, detail) => {
    expect(setupBudgetProblem(b, pick(amount), bk, now)).toEqual({
      code: 'setup.terms_invalid',
      detail,
    })
  })

  it('refuses a booking that relies on another commitment, even GPU time', () => {
    const chained = {
      ...booking,
      terms: {
        ...booking.terms,
        version: CHAINED_TERMS_VERSION,
        dependencyCheck: 'buyer',
        dependencies: [],
      },
    } as unknown as SetupBooking
    expect(setupBudgetProblem(budget, pick(LEAST), chained, NOW)).toEqual({
      code: 'setup.terms_invalid',
      detail: 'The budget books nothing that relies on another commitment',
    })
  })

  it('takes bounds from the price, the reserve and the lowest ceiling', () => {
    expect(setupBudgetBounds(booking, NO_SETUP_CEILINGS)).toEqual({ least: LEAST, most: null })
    expect(
      setupBudgetBounds(booking, { capPerCommitment: 9n, capOpenReserves: 7n, dailyLimit: 8n }),
    ).toEqual({ least: LEAST, most: 7n })
    expect(
      setupBudgetBounds(booking, { capPerCommitment: null, capOpenReserves: null, dailyLimit: 8n }),
    ).toEqual({ least: LEAST, most: 8n })
    const dear = { ...booking, reserve: LEAST + 5n }
    expect(setupBudgetBounds(dear, NO_SETUP_CEILINGS).least).toBe(LEAST + 5n)
  })
})

describe("a weekly budget's end", () => {
  const GRACE = SETUP_LIFETIME + SERVICE_ORDER_CLOCK_SKEW
  /** A moment just after midnight in UTC, a day's worth of seconds in. */
  const midnight = (endOfDay(NOW) + 1n) as bigint

  it('is exactly a week on at the moment it is checked', () => {
    expect(isWeeklyBudgetEnd(setupBudgetEnd(NOW), NOW)).toBe(true)
    expect(isWeeklyBudgetEnd(setupBudgetEnd(NOW) - DAY, NOW)).toBe(false)
    expect(isWeeklyBudgetEnd(setupBudgetEnd(NOW) + DAY, NOW)).toBe(false)
    expect(isWeeklyBudgetEnd(setupBudgetEnd(NOW) - 1n, NOW)).toBe(false)
  })

  it("keeps the previous day's end only while a setup proposed before midnight can still be approved", () => {
    const before = setupBudgetEnd(midnight - 1n)
    expect(before).toBe(setupBudgetEnd(midnight) - DAY)
    expect(isWeeklyBudgetEnd(before, midnight)).toBe(true)
    expect(isWeeklyBudgetEnd(before, midnight + GRACE - 1n)).toBe(true)
    expect(isWeeklyBudgetEnd(before, midnight + GRACE)).toBe(false)
  })
})

describe('a booking released right at the end of the week', () => {
  const now = NOW
  const end = setupBudgetEnd(now)
  /** The booking with its reserve released at `release`, every other term as it was. */
  const releasedAt = (release: bigint): SetupBooking => ({
    ...booking,
    terms: {
      ...booking.terms,
      backing: { ...booking.terms.backing, releaseDate: release },
    } as SetupBooking['terms'],
  })

  it('can carry a budget when released at the last second of the seventh day', () => {
    expect(end).toBe(endOfUtcDay(now + 7n * UTC_DAY))
    expect(
      setupBudgetProblem({ ...budget, expiry: end }, pick(LEAST), releasedAt(end), now),
    ).toBeNull()
  })

  it('is allowed once only when released one second later', () => {
    expect(
      setupBudgetProblem({ ...budget, expiry: end }, pick(LEAST), releasedAt(end + 1n), now)?.code,
    ).toBe('setup.budget_past_week')
  })
})

describe('a booking released past the week', () => {
  const release = enforced.releaseDate
  /** The moment `days` days before the booking's reserve is released. */
  const daysBefore = (days: bigint) => release - days * DAY
  const budgetAt = (now: bigint): SetupBudget => ({ ...budget, expiry: setupBudgetEnd(now) })
  const termsAt = (now: bigint): SetupTerms => ({ ...terms, budget: budgetAt(now) })
  const at = (now: bigint) => ({ ...checks, now })
  const pastWeek = {
    code: 'setup.budget_past_week',
    detail:
      "The booking's reserve is released after the budget's 7 days, so it can be allowed once only",
  }

  it('can carry a budget when it is released on day 6', () => {
    const now = daysBefore(6n)
    expect(setupBudgetProblem(budgetAt(now), pick(LEAST), booking, now)).toBeNull()
    expect(setupTermsProblem(termsAt(now), at(now))).toBeNull()
  })

  it("can't carry one when it is released on day 8, so the SDK never offers it", () => {
    const now = daysBefore(8n)
    expect(setupBudgetProblem(budgetAt(now), pick(LEAST), booking, now)).toEqual(pastWeek)
    expect(setupTermsProblem(termsAt(now), at(now))).toEqual(pastWeek)
  })

  it('is allowed once only, and a budget chosen for it is refused', () => {
    const now = daysBefore(8n)
    const { budget: _g, ...offeredNone } = termsAt(now)
    const allowedOnce: SetupApproved = {
      business,
      buyer: once,
      seller: null,
      booking,
      allowed: { kind: 'once' },
    }
    expect(setupApprovedProblem(offeredNone, allowedOnce, at(now))).toBeNull()
    const chosen: SetupApproved = {
      ...allowedOnce,
      buyer: budgetBuyer(budgetAt(now), pick(LEAST)),
      allowed: { kind: 'budget', ...pick(LEAST) },
    }
    expect(setupApprovedProblem(termsAt(now), chosen, at(now))).toEqual(pastWeek)
  })
})

describe("a setup's terms with a budget", () => {
  const ask = (t: unknown) => ({
    terms: { ...wire(t), business, label: terms.label },
    reason: 'new_business',
    signingKeyProof: null,
  })

  it('read a budget beside a booking, and never without one', () => {
    expect(setupTermsJson.safeParse(wire(terms)).success).toBe(true)
    expect(setupAskJson.safeParse(ask(terms)).success).toBe(true)
    const { booking: _b, ...alone } = terms
    expect(setupTermsJson.safeParse(wire(alone)).success).toBe(false)
    expect(setupAskJson.safeParse(ask(alone)).success).toBe(false)
  })

  it('stand when the booking and the budget both can', () => {
    expect(setupTermsProblem(terms, checks)).toBeNull()
  })

  it('refuse a budget that could not carry the booking', () => {
    expect(
      setupTermsProblem({ ...terms, budget: { ...budget, ...pick(PRICE - 1n) } }, checks),
    ).toEqual({ code: 'setup.terms_invalid', detail: "The budget is at least the booking's price" })
  })

  it('refuse a budget or a choice with no booking', () => {
    const { booking: _b, ...alone } = terms
    expect(setupTermsProblem(alone, checks)).toEqual({
      code: 'setup.terms_invalid',
      detail: 'A budget comes with a booking',
    })
    const { budget: _g, ...bare } = alone
    expect(setupTermsProblem({ ...bare, allowed: { kind: 'once' } }, checks)).toEqual({
      code: 'setup.terms_invalid',
      detail: 'A choice comes with a booking',
    })
  })

  it("hold the budget offered to the ceilings, so an agent can't offer what nobody could approve", () => {
    const over = (c: Partial<SetupCeilings>) => setupTermsProblem(terms, ceilings(c))?.code
    expect(over({ capPerCommitment: budget.amount - 1n })).toBe('setup.over_ceiling')
    expect(over({ capOpenReserves: budget.amount - 1n })).toBe('setup.over_ceiling')
    expect(over({ dailyLimit: budget.amount - 1n })).toBe('setup.over_ceiling')
    expect(over({ lifetime: 2n * DAY })).toBe('setup.over_ceiling')
    expect(over({ capPerCommitment: budget.amount, dailyLimit: budget.amount })).toBeUndefined()
  })

  it('hash as before with no budget, and apart with one', () => {
    const { budget: _g, ...plain } = terms
    expect(Object.keys(wire(plain))).not.toContain('budget')
    expect(setupTermsJson.parse(wire(plain))).not.toHaveProperty('budget')
  })
})

describe('what the person approves for a booking with a budget', () => {
  const approvedOnce: SetupApproved = {
    business,
    buyer: once,
    seller: null,
    booking,
    allowed: { kind: 'once' },
  }
  const approvedBudget = (
    amount: bigint,
    weeklyTotal = setupBudgetWeeklyDefault(amount),
  ): SetupApproved => ({
    business,
    buyer: budgetBuyer(budget, { amount, weeklyTotal }),
    seller: null,
    booking,
    allowed: { kind: 'budget', amount, weeklyTotal },
  })

  it('allows the booking once with its narrow mandate, as an approval from before choices did', () => {
    expect(setupApprovedProblem(terms, approvedOnce, checks)).toBeNull()
    const { allowed: _a, ...before } = approvedOnce
    expect(setupApprovedProblem(terms, before, checks)).toBeNull()
  })

  it('allows the budget at the amount offered, or the amount the person changed it to', () => {
    expect(setupApprovedProblem(terms, approvedBudget(budget.amount), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approvedBudget(LEAST), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approvedBudget(budget.amount * 3n), checks)).toBeNull()
  })

  it('holds a chosen budget to the booking, not the narrow mandate', () => {
    expect(setupApprovedProblem(terms, approvedBudget(PRICE - 1n), checks)).toEqual({
      code: 'setup.terms_invalid',
      detail: "The budget is at least the booking's price",
    })
  })

  it('refuses a mandate other than the budget at the chosen amount', () => {
    const shifted = { ...approvedBudget(LEAST), buyer: budgetBuyer(budget, pick(LEAST * 2n)) }
    expect(setupApprovedProblem(terms, shifted, checks)).toEqual({
      code: 'setup.approval_mismatch',
      detail:
        "The buyer's mandate is the budget the person chose, at their amount and total for the week",
    })
    const wider = {
      ...approvedBudget(LEAST),
      buyer: { ...budgetBuyer(budget, pick(LEAST)), suppliers: ['biz_anyone'] },
    }
    expect(setupApprovedProblem(terms, wider, checks)?.code).toBe('setup.approval_mismatch')
    const narrowOnce = { ...approvedOnce, buyer: budgetBuyer(budget, pick(LEAST)) }
    expect(setupApprovedProblem(terms, narrowOnce, checks)?.code).toBe('setup.terms_invalid')
  })

  it('refuses a budget nobody offered', () => {
    const { budget: _g, ...offeredNone } = terms
    expect(setupApprovedProblem(offeredNone, approvedBudget(LEAST), checks)).toEqual({
      code: 'setup.approval_mismatch',
      detail: 'The agent offered no budget',
    })
    expect(setupTermsProblem({ ...approvedBudget(LEAST), budget: undefined }, checks)).toEqual({
      code: 'setup.approval_mismatch',
      detail: 'The agent offered no budget',
    })
  })

  it('holds a chosen budget to the ceilings, and leaves Allow once alone when they fell', () => {
    const fell = ceilings({ capPerCommitment: LEAST, dailyLimit: LEAST })
    expect(setupApprovedProblem(terms, approvedOnce, fell)).toBeNull()
    expect(setupApprovedProblem(terms, approvedBudget(LEAST), fell)).toBeNull()
    expect(setupApprovedProblem(terms, approvedBudget(LEAST + 1n), fell)?.code).toBe(
      'setup.over_ceiling',
    )
    const daily = ceilings({ dailyLimit: LEAST })
    expect(setupApprovedProblem(terms, approvedBudget(LEAST + 1n), daily)?.code).toBe(
      'setup.over_ceiling',
    )
  })

  it('reads a choice only beside a booking', () => {
    expect(setupApprovedJson.safeParse(wire(approvedBudget(LEAST))).success).toBe(true)
    const { booking: _b, ...unbooked } = approvedBudget(LEAST)
    expect(setupApprovedJson.safeParse(wire(unbooked)).success).toBe(false)
  })

  it('hashes an approval with no choice as before, and a choice apart', () => {
    const { allowed: _a, ...before } = approvedOnce
    expect(setupApprovedHash(before)).not.toBe(setupApprovedHash(approvedOnce))
    expect(setupApprovedHash(approvedBudget(LEAST))).not.toBe(
      setupApprovedHash(approvedBudget(LEAST + 1n)),
    )
  })
})

describe('a price limit a setup proposes', () => {
  const reasons = {
    buyer: {
      suppliers: 'It sells the booking',
      capPerCommitment: 'The booking reserves this much',
      capOpenReserves: 'This one booking is all it holds',
      priceLimit: 'No booking above this',
      expiry: 'Until the reserve comes back',
    },
    seller: null,
  }

  it('comes with a reason of its own, and no reason comes without it', () => {
    expect(reasonsFit({ buyer: { ...once, priceLimit: PRICE }, seller: null, reasons })).toBe(true)
    expect(reasonsFit({ buyer: once, seller: null, reasons })).toBe(false)
    expect(
      reasonsFit({ buyer: { ...once, priceLimit: PRICE }, seller: null, reasons: terms.reasons }),
    ).toBe(false)
  })

  it('is above zero', () => {
    const { booking: _b, budget: _g, ...plain } = terms
    expect(setupTermsProblem({ ...plain, buyer: { ...once, priceLimit: 0n } }, checks)).toEqual({
      code: 'setup.terms_invalid',
      detail: "The most for one commitment's price is above zero",
    })
  })
})

describe('the mandate a choice lands', () => {
  const base: Mandate = {
    ...demoMandate(account.address, agent.address),
    suppliers: budget.suppliers,
    categories: [...SETUP_BUDGET_CATEGORIES],
    capPerCommitment: LEAST,
    capOpenReserves: LEAST,
    priceCapPerCommitment: LEAST,
    pricePeriodLimit: { amount: setupBudgetWeeklyDefault(LEAST), period: SETUP_BUDGET_WEEK },
    approvalRule: { kind: 'never' },
    paymentLimits: [{ token: TOKEN.token, amount: LEAST, period: DAY }],
    expiry: budget.expiry,
  }
  const chosen = { booking, allowed: { kind: 'budget' as const, ...pick(LEAST) } }

  it('takes its approval rule from the choice', () => {
    expect(setupApprovalRuleKind({})).toBeNull()
    expect(setupApprovalRuleKind({ booking })).toBe('always')
    expect(setupApprovalRuleKind({ booking, allowed: { kind: 'once' } })).toBe('always')
    expect(setupApprovalRuleKind(chosen)).toBe('never')
  })

  it('carries out the budget only with its price limit and rule', () => {
    const b = budgetBuyer(budget, pick(LEAST))
    expect(mandateCarriesSetupBuyer(base, b, chosen)).toBe(true)
    expect(
      mandateCarriesSetupBuyer({ ...base, priceCapPerCommitment: LEAST + 1n }, b, chosen),
    ).toBe(false)
    const { priceCapPerCommitment: _p, ...unpriced } = base
    expect(mandateCarriesSetupBuyer(unpriced, b, chosen)).toBe(false)
    expect(mandateCarriesSetupBuyer({ ...base, approvalRule: { kind: 'always' } }, b, chosen)).toBe(
      false,
    )
    expect(
      mandateCarriesSetupBuyer({ ...base, approvalRule: { kind: 'above', amount: 1n } }, b, chosen),
    ).toBe(false)
  })

  it('carries out Allow once only with every reserve handed to a person', () => {
    const { pricePeriodLimit: _week, ...unlimited } = base
    const narrow: Mandate = {
      ...unlimited,
      suppliers: once.suppliers,
      capPerCommitment: once.capPerCommitment,
      capOpenReserves: once.capOpenReserves,
      expiry: once.expiry,
      approvalRule: { kind: 'always' },
    }
    expect(mandateCarriesSetupBuyer(narrow, once, { booking })).toBe(true)
    expect(
      mandateCarriesSetupBuyer({ ...narrow, approvalRule: { kind: 'never' } }, once, { booking }),
    ).toBe(false)
    // With no booking the rule is the page's, as before.
    expect(mandateCarriesSetupBuyer({ ...narrow, approvalRule: { kind: 'never' } }, once, {})).toBe(
      true,
    )
  })

  it("gives the agent's key the budget a day, and the mandate no person to ask", () => {
    expect(setupBudgetMandateProblem(base, LEAST, TOKEN)).toBeNull()
    expect(
      setupBudgetMandateProblem({ ...base, approvalRule: { kind: 'always' } }, LEAST, TOKEN),
    ).toBe('The mandate lets the agent book within the budget without asking')
    const key = "The agent's key holds one limit of the budget a day"
    const limit = { token: TOKEN.token, amount: LEAST, period: DAY }
    for (const paymentLimits of [
      [],
      [limit, limit],
      [{ ...limit, token: OTHER_LOCK }],
      [{ ...limit, period: 0n }],
      [{ ...limit, period: 2n * DAY }],
      [{ ...limit, amount: LEAST + 1n }],
    ]) {
      expect(setupBudgetMandateProblem({ ...base, paymentLimits }, LEAST, TOKEN)).toBe(key)
    }
  })

  it('checks the key by the choice, once by its one-time limit and a budget by its day', () => {
    const narrowKey = {
      approvalRule: { kind: 'always' as const },
      paymentLimits: [{ token: TOKEN.token, amount: booking.reserve, period: 0n }],
    }
    expect(setupChoiceMandateProblem(base, {}, TOKEN)).toBeNull()
    expect(setupChoiceMandateProblem(narrowKey, { booking }, TOKEN)).toBeNull()
    expect(
      setupChoiceMandateProblem(narrowKey, { booking, allowed: { kind: 'once' } }, TOKEN),
    ).toBeNull()
    expect(setupChoiceMandateProblem(base, chosen, TOKEN)).toBeNull()
    expect(setupChoiceMandateProblem(narrowKey, chosen, TOKEN)).not.toBeNull()
    expect(setupChoiceMandateProblem(base, { booking }, TOKEN)).not.toBeNull()
  })
})

describe("a setup's approval that binds its booking's approval", () => {
  const request: SetupRequest = {
    id: REQUEST_ID,
    kind: 'setup',
    businessId: null,
    agentKey: agent.address.toLowerCase() as `0x${string}`,
    terms,
    reason: 'new_business',
    basis: { mandate: null },
    requestedAt: NOW,
    expiresAt: NOW + SETUP_LIFETIME,
    status: { state: 'waiting' },
  }
  const MANDATE_HASH = mandateHash(demoMandate(account.address, agent.address), DOMAIN)
  const source = { requestId: REQUEST_ID, booking, mandateHash: MANDATE_HASH }
  const human = setupBookingApprovalOf(source, setupBookingApprovalExpiry(booking, NOW))
  const bound = setupBookingApprovalDigest(human, DOMAIN)
  const approved: SetupApproved = {
    business,
    buyer: once,
    seller: null,
    booking,
    allowed: { kind: 'once' },
  }
  const approval: SetupApproval = {
    requestId: `0x${REQUEST_ID}`,
    agentKey: agent.address,
    account: account.address,
    legalName: 'Acme Robotics',
    country: 'JP',
    proposal: id('proposal'),
    basis: id('basis'),
    approved: setupApprovedHash(approved),
    buyerMandate: MANDATE_HASH,
    sellerMandate: zeroHash,
    challenge: id('challenge'),
    session: id('session'),
    expiry: NOW + 600n,
  }
  const binding = { ...approval, bookingApproval: bound }

  it("signs at version 2 with the booking's digest last, and leaves version 1 as it was", () => {
    const plain = setupApprovalTypedData(approval, DOMAIN)
    const two = setupApprovalTypedData(binding, DOMAIN)
    expect(plain.domain.version).toBe('1')
    expect(plain.types).toBe(SETUP_APPROVAL_TYPES)
    expect('bookingApproval' in plain.message).toBe(false)
    expect(two.domain.version).toBe(SETUP_APPROVAL_BOOKING_VERSION)
    expect(two.types).toBe(SETUP_APPROVAL_BOOKING_TYPES)
    expect(two.types.SetupApproval.at(-1)).toEqual({ name: 'bookingApproval', type: 'bytes32' })
    expect(two.types.SetupApproval.slice(0, -1)).toEqual(SETUP_APPROVAL_TYPES.SetupApproval)
    expect(isSupportedMessageVersion('SetupApproval', '1')).toBe(true)
    expect(isSupportedMessageVersion('SetupApproval', '2')).toBe(true)
    expect(isSupportedMessageVersion('SetupApproval', '3')).toBe(false)
  })

  it('has a digest of its own, which moves with the booking it binds', () => {
    const plain = setupApprovalDigest(approval, DOMAIN)
    const two = setupApprovalDigest(binding, DOMAIN)
    expect(two).not.toBe(plain)
    expect(setupApprovalDigest({ ...approval, bookingApproval: id('other') }, DOMAIN)).not.toBe(two)
    expect(digestOf(setupApprovalTypedData(binding, DOMAIN))).toBe(two)
    // The bound digest is the one a signature over the booking's approval would sign.
    expect(bound).toBe(digestOf(humanApprovalTypedData(human, DOMAIN)))
  })

  it('names a booking approval only by a digest in lower case, never the zero hash', () => {
    expect(() =>
      setupApprovalTypedData({ ...approval, bookingApproval: zeroHash }, DOMAIN),
    ).toThrow()
    expect(() =>
      setupApprovalTypedData(
        { ...approval, bookingApproval: bound.toUpperCase().replace('0X', '0x') as `0x${string}` },
        DOMAIN,
      ),
    ).toThrow()
    const json = wire(binding)
    expect(setupApprovalJson.safeParse(json).success).toBe(true)
    expect(setupApprovalJson.safeParse({ ...json, bookingApproval: zeroHash }).success).toBe(false)
  })

  it('reads as a SetupApproval, so a parsed one goes straight to its digest', () => {
    const read: SetupApproval = setupApprovalJson.parse(wire(binding))
    expect(setupApprovalDigest(read, DOMAIN)).toBe(setupApprovalDigest(binding, DOMAIN))
    // One that binds no booking leaves the field out, and keeps its version 1 digest.
    const plain: SetupApproval = setupApprovalJson.parse(wire(approval))
    expect(Object.keys(plain)).not.toContain('bookingApproval')
    expect(setupApprovalDigest(plain, DOMAIN)).toBe(setupApprovalDigest(approval, DOMAIN))
  })

  it('binds a booking approval only when it approves a booking', () => {
    const c = { now: NOW, ceilings: NO_SETUP_CEILINGS }
    const held = { ...request, terms: { ...terms } }
    const { booking: _b, budget: _g, ...plainTerms } = terms
    const plainApproved = { business, buyer: once, seller: null }
    const plainRequest = { ...held, terms: plainTerms }
    const mismatch = setupApprovalProblem(
      plainRequest,
      {
        ...binding,
        proposal: approvalTermsHash(plainRequest),
        basis: approvalBasisHash(plainRequest),
        approved: setupApprovedHash(plainApproved),
      },
      plainApproved,
      c,
    )
    expect(mismatch).toEqual({
      code: 'setup.approval_mismatch',
      detail: "It binds a booking's approval only when it approves a booking",
    })
  })

  describe('in a completion', () => {
    const at = { requestId: REQUEST_ID, domain: DOMAIN, now: NOW }
    type Kept = Pick<SetupCompletion, 'approval' | 'approved'> & SetupBookingProof
    const kept: Kept = { approval: binding, approved, boundBooking: human }
    const signed = {
      type: 'HumanApproval' as const,
      schemaVersion: '1',
      chainId: DOMAIN.chainId,
      lock: DOMAIN.verifyingContract,
      message: human,
      signature: '0x00' as const,
    }

    it('takes the bound approval with the setup proof as its proof', () => {
      expect(setupCompletionBookingProblem(kept, at)).toBeNull()
    })

    it.each([
      [
        'no bound approval',
        { ...kept, boundBooking: undefined },
        "An approval that binds a booking's approval comes with the booking and it alone",
      ],
      [
        'a signed approval beside the bound one',
        { ...kept, booking: signed },
        "An approval that binds a booking's approval comes with the booking and it alone",
      ],
      [
        'no booking approved',
        { ...kept, approved: { business, buyer: once, seller: null } },
        "An approval that binds a booking's approval comes with the booking and it alone",
      ],
      [
        'another booking approval than the one bound',
        { ...kept, boundBooking: { ...human, expiry: human.expiry - 1n } },
        "The approval binds another booking's approval than the one carried",
      ],
      [
        'a bound approval the approval never named',
        { ...kept, approval },
        "A booking's approval is bound only by an approval that names it",
      ],
    ])('refuses %s', (_, c, detail) => {
      // Some of these are states the type can't hold, so they're cast, to show the check refuses
      // them too where a caller's type is looser.
      expect(setupCompletionBookingProblem(c as never, at)).toEqual({
        code: 'setup.approval_mismatch',
        detail,
      })
    })

    it("refuses one bound for another setup's mandate or lock", () => {
      const other = setupBookingApprovalOf(
        { ...source, mandateHash: id('other mandate') },
        human.expiry,
      )
      const c: Kept = {
        approval: { ...binding, bookingApproval: setupBookingApprovalDigest(other, DOMAIN) },
        approved,
        boundBooking: other,
      }
      expect(setupCompletionBookingProblem(c, at)?.code).toBe('setup.approval_mismatch')
      const elsewhere = { ...DOMAIN, verifyingContract: OTHER_LOCK }
      expect(setupCompletionBookingProblem(kept, { ...at, domain: elsewhere })?.code).toBe(
        'setup.approval_mismatch',
      )
    })

    it('refuses a bound approval past its expiry', () => {
      expect(setupCompletionBookingProblem(kept, { ...at, now: human.expiry })?.code).toBe(
        'setup.approval_mismatch',
      )
    })

    it('reads a completion with one or the other, never both', () => {
      const body = {
        approval: wire(binding),
        proof: { kind: 'signature', signature: '0x00' },
        approved: wire(approved),
        buyer: null,
        seller: null,
      }
      const reads = (extra: object) => setupCompletionJson.safeParse({ ...body, ...extra }).success
      expect(reads({})).toBe(true)
      expect(reads({ boundBooking: wire(human) })).toBe(true)
      expect(reads({ booking: wire(signed) })).toBe(true)
      expect(reads({ boundBooking: wire(human), booking: wire(signed) })).toBe(false)
      // An extra field that names one of the completion's own would replace its check, so the
      // type refuses it and so does the reader, for a caller that casts past the type.
      // @ts-expect-error the completion reads `booking` itself
      expect(() => setupCompletionJsonWith({ booking: z.unknown() })).toThrow(RangeError)
      for (const key of ['approval', 'proof', 'approved', 'buyer', 'seller', 'boundBooking']) {
        expect(() => setupCompletionJsonWith({ [key]: z.unknown() } as never)).toThrow(RangeError)
      }
      const withSession = setupCompletionJsonWith({ session: z.string() })
      expect(withSession.safeParse({ ...body, session: 's' }).success).toBe(true)
      expect(withSession.safeParse(body).success).toBe(false)
      expect(
        withSession.safeParse({
          ...body,
          session: 's',
          boundBooking: wire(human),
          booking: wire(signed),
        }).success,
      ).toBe(false)
      expect(withSession.parse({ ...body, session: 's', boundBooking: wire(human) }).session).toBe(
        's',
      )
      const read = setupCompletionJson.parse({ ...body, boundBooking: wire(human) })
      expect(read.boundBooking).toEqual(human)
      expect(read.booking).toBeUndefined()
    })
  })
})

describe('the end of a UTC day', () => {
  it('is the last second of the day a moment falls on, the same for every moment in it', () => {
    const midnight = 20_000n * UTC_DAY
    expect(endOfUtcDay(midnight)).toBe(midnight + UTC_DAY - 1n)
    expect(endOfUtcDay(midnight + UTC_DAY - 1n)).toBe(midnight + UTC_DAY - 1n)
    expect(endOfUtcDay(midnight + UTC_DAY)).toBe(midnight + 2n * UTC_DAY - 1n)
  })
})

describe('a booking beside a mandate with a price limit', () => {
  it("is refused when its price is over the limit, so nobody approves what can't be funded", () => {
    expect(
      setupBookingProblem(booking, { buyer: { ...once, priceLimit: PRICE }, seller: null }, NOW),
    ).toBeNull()
    expect(
      setupBookingProblem(
        booking,
        { buyer: { ...once, priceLimit: PRICE - 1n }, seller: null },
        NOW,
      ),
    ).toEqual({
      code: 'setup.terms_invalid',
      detail: "The booking's price is within the buyer's mandate's price limit",
    })
  })
})

describe("a default business's name", () => {
  it('is Test business and the first four of the request id, in capitals', () => {
    expect(defaultBusinessName('4f2a'.repeat(8))).toBe('Test business 4F2A')
    expect(defaultBusinessName(REQUEST_ID)).toBe('Test business ABAB')
  })

  it('refuses anything but a request id', () => {
    expect(() => defaultBusinessName('4F2A'.repeat(8))).toThrow()
    expect(() => defaultBusinessName('4f2a')).toThrow()
  })

  it('reads as a new business name', () => {
    const ask = {
      terms: {
        ...wire(terms),
        business: { legalName: defaultBusinessName(REQUEST_ID), country: 'JP' },
        label: terms.label,
      },
      reason: 'new_business',
      signingKeyProof: null,
    }
    expect(setupAskJson.safeParse(ask).success).toBe(true)
  })
})

describe("a budget's total for the week", () => {
  const AMOUNT = 400_000_000n
  const weekly = (weeklyTotal: bigint): SetupBudget => ({ ...budget, weeklyTotal })
  const approved = (amount: bigint, weeklyTotal: bigint): SetupApproved => ({
    business,
    buyer: budgetBuyer(budget, { amount, weeklyTotal }),
    seller: null,
    booking,
    allowed: { kind: 'budget', amount, weeklyTotal },
  })

  it('defaults to three bookings at the amount, counted over eight days, the longest a budget lasts', () => {
    expect(SETUP_BUDGET_WEEKLY_BOOKINGS).toBe(3n)
    expect(setupBudgetWeeklyDefault(AMOUNT)).toBe(1_200_000_000n)
    expect(SETUP_BUDGET_WEEK).toBe(8n * DAY)
    expect(budget.weeklyTotal).toBe(budget.amount * 3n)
  })

  it('is the limit over a period of the mandate budgetBuyer builds', () => {
    const b = budgetBuyer(budget, { amount: AMOUNT, weeklyTotal: 2_000_000_000n })
    expect(b.pricePeriodLimit).toEqual({ amount: 2_000_000_000n, period: SETUP_BUDGET_WEEK })
    expect(isBudgetBuyer(b, budget, { amount: AMOUNT, weeklyTotal: 2_000_000_000n })).toBe(true)
    expect(isBudgetBuyer(b, budget, pick(AMOUNT))).toBe(false)
    expect(isBudgetBuyer({ ...b, pricePeriodLimit: null }, budget, pick(AMOUNT))).toBe(false)
  })

  it("still counts at the budget's last second a commitment made the moment it was approved", () => {
    const GRACE = SETUP_LIFETIME + SERVICE_ORDER_CLOCK_SKEW
    const midnight = endOfDay(NOW) + 1n
    // Each hour of a UTC day, its first and last seconds, and the seconds around the grace that
    // keeps the day before's end.
    const seconds = [
      ...Array.from({ length: 24 }, (_, h) => BigInt(h) * 3_600n),
      1n,
      GRACE - 1n,
      GRACE,
      GRACE + 1n,
      DAY - 1n,
    ]
    let longest = 0n
    for (const s of seconds) {
      const now = midnight + s
      // Every end a budget approved at this second can have.
      const ends = [setupBudgetEnd(now) - DAY, setupBudgetEnd(now), setupBudgetEnd(now) + DAY]
      const standing = ends.filter((end) => isWeeklyBudgetEnd(end, now))
      expect(standing.length, `${s}`).toBe(s < GRACE ? 2 : 1)
      for (const expiry of standing) {
        const period = budgetBuyer({ ...budget, expiry }, pick(LEAST)).pricePeriodLimit?.period
        if (period === undefined) throw new Error('A budget holds a total for the week')
        // A commitment counts when it was made after the window opens, and none is made before the
        // approval, so when one made at the approval counts, every later one does.
        expect(now, `approved at second ${s}, ending ${expiry}`).toBeGreaterThan(
          periodStart(expiry, period),
        )
        if (expiry - now > longest) longest = expiry - now
      }
    }
    // The longest budget is a second short of the window, so no shorter whole day would do.
    expect(longest).toBe(8n * DAY - 1n)
  })

  it('stops the fourth booking at the amount within the budget, in the SDK and Avow alike', () => {
    const week = budgetBuyer(budget, pick(PRICE)).pricePeriodLimit
    if (week === null) throw new Error('A budget holds a total for the week')
    const m = { pricePeriodLimit: week }
    expect(periodLimitProblem(m, booking.terms, 2n * PRICE)).toBeNull()
    expect(periodLimitProblem(m, booking.terms, 3n * PRICE)).toBe('mandate.over_price_period_limit')
    // A supplier's verifier holds no count, so the week's total is the SDK's and Avow's to hold.
    expect(periodLimitProblem(m, booking.terms, 'not_counted')).toBeNull()
  })

  it('stands from the amount up, and never under it', () => {
    expect(
      setupBudgetProblem(budget, { ...pick(LEAST), weeklyTotal: LEAST }, booking, NOW),
    ).toBeNull()
    expect(
      setupBudgetProblem(budget, { amount: LEAST, weeklyTotal: LEAST * 7n }, booking, NOW),
    ).toBeNull()
    expect(
      setupBudgetProblem(budget, { amount: LEAST, weeklyTotal: LEAST - 1n }, booking, NOW),
    ).toEqual({
      code: 'setup.terms_invalid',
      detail: "The week's total is at least the budget for one booking",
    })
  })

  it('reads no total under the amount, in a budget or a choice', () => {
    expect(setupBudgetJson.safeParse(wire(weekly(budget.amount))).success).toBe(true)
    expect(setupBudgetJson.safeParse(wire(weekly(budget.amount - 1n))).success).toBe(false)
    const choice = (weeklyTotal: bigint) => ({
      kind: 'budget',
      amount: String(LEAST),
      weeklyTotal: String(weeklyTotal),
    })
    expect(setupAllowedJson.safeParse(choice(LEAST)).success).toBe(true)
    expect(setupAllowedJson.safeParse(choice(LEAST - 1n)).success).toBe(false)
    expect(setupTermsJson.safeParse(wire({ ...terms, budget: weekly(1n) })).success).toBe(false)
  })

  it('takes from the agent only the default total, so only the person changes it', () => {
    const own = {
      code: 'setup.terms_invalid',
      detail: "The agent proposes the week's total as three bookings at the budget's amount",
    }
    expect(setupTermsProblem({ ...terms, budget: weekly(budget.amount * 3n) }, checks)).toBeNull()
    expect(
      setupTermsProblem({ ...terms, budget: weekly(budget.amount * 3n + 1n) }, checks),
    ).toEqual(own)
    expect(setupTermsProblem({ ...terms, budget: weekly(budget.amount * 2n) }, checks)).toEqual(own)
    expect(setupTermsProblem({ ...terms, budget: weekly(budget.amount - 1n) }, checks)).toEqual(own)
    // An approval of a budget the agent proposed with its own total is refused too.
    const proposedOwn = { ...terms, budget: weekly(budget.amount * 5n) }
    expect(setupApprovedProblem(proposedOwn, approved(LEAST, LEAST * 3n), checks)).toEqual(own)
  })

  it('goes up to seven bookings at the amount, one a day, and no further', () => {
    expect(SETUP_BUDGET_WEEKLY_MOST_BOOKINGS).toBe(7n)
    expect(setupBudgetWeeklyMost(AMOUNT)).toBe(2_800_000_000n)
    const most = setupBudgetWeeklyMost(LEAST)
    const over = {
      code: 'setup.terms_invalid',
      detail: `The week's total is at most 7 bookings at the budget's amount, one a day, ${formatUsd(most)} here`,
    }
    expect(
      setupBudgetProblem(budget, { amount: LEAST, weeklyTotal: most }, booking, NOW),
    ).toBeNull()
    expect(
      setupBudgetProblem(budget, { amount: LEAST, weeklyTotal: most + 1n }, booking, NOW),
    ).toEqual(over)
    expect(setupApprovedProblem(terms, approved(LEAST, most), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approved(LEAST, most + 1n), checks)).toEqual(over)
    // Neither reader takes a total above it.
    const choice = (weeklyTotal: bigint) => ({
      kind: 'budget',
      amount: String(LEAST),
      weeklyTotal: String(weeklyTotal),
    })
    expect(setupAllowedJson.safeParse(choice(most)).success).toBe(true)
    expect(setupAllowedJson.safeParse(choice(most + 1n)).success).toBe(false)
    const at = (weeklyTotal: bigint) => wire({ ...budget, weeklyTotal })
    expect(setupBudgetJson.safeParse(at(setupBudgetWeeklyMost(budget.amount))).success).toBe(true)
    expect(setupBudgetJson.safeParse(at(setupBudgetWeeklyMost(budget.amount) + 1n)).success).toBe(
      false,
    )
  })

  it('refuses a malformed amount or total without throwing', () => {
    const malformed: [string, unknown][] = [
      ['amount', '-1'],
      ['amount', 'abc'],
      ['amount', 12],
      ['amount', null],
      ['weeklyTotal', '-1'],
      ['weeklyTotal', '1.5'],
      ['weeklyTotal', {}],
    ]
    for (const [field, value] of malformed) {
      const budgetJson = { ...wire(budget), [field]: value }
      expect(() => setupBudgetJson.safeParse(budgetJson)).not.toThrow()
      expect(setupBudgetJson.safeParse(budgetJson).success).toBe(false)
      const choiceJson = { kind: 'budget', amount: '400000000', weeklyTotal: '1200000000' }
      const bad = { ...choiceJson, [field]: value }
      expect(() => setupAllowedJson.safeParse(bad)).not.toThrow()
      expect(setupAllowedJson.safeParse(bad).success).toBe(false)
    }
  })

  it('gives the page its least, its most and the default that follows the amount', () => {
    expect(setupWeeklyTotalBounds(AMOUNT)).toEqual({
      least: AMOUNT,
      most: 2_800_000_000n,
      default: 1_200_000_000n,
    })
    expect(setupWeeklyTotalBounds(500_000_000n).default).toBe(1_500_000_000n)
  })

  it('takes the total the person changed it to, and holds the mandate to it', () => {
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST * 7n), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST - 1n), checks)).toEqual({
      code: 'setup.terms_invalid',
      detail: "The week's total is at least the budget for one booking",
    })
    const drifted = { ...approved(LEAST, LEAST * 2n), buyer: budgetBuyer(budget, pick(LEAST)) }
    expect(setupApprovedProblem(terms, drifted, checks)?.code).toBe('setup.approval_mismatch')
  })

  it('meets no deployment ceiling up to its most, since every ceiling on money counts reserves', () => {
    const tight = ceilings({
      capPerCommitment: LEAST,
      capOpenReserves: LEAST,
      dailyLimit: LEAST,
    })
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST * 7n), tight)).toBeNull()
  })

  it("runs no longer than the lifetime ceiling, as the budget's own end is held", () => {
    const short = ceilings({ lifetime: 6n * DAY })
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST * 3n), short)?.code).toBe(
      'setup.over_ceiling',
    )
    expect(setupTermsProblem(terms, short)?.code).toBe('setup.over_ceiling')
    const week = ceilings({ lifetime: 7n * DAY })
    expect(setupApprovedProblem(terms, approved(LEAST, LEAST * 3n), week)).toBeNull()
  })

  it('makes a mandate that stands, and a lander must carry the total exactly', () => {
    const b = budgetBuyer(budget, pick(LEAST))
    const m: Mandate = {
      ...demoMandate(account.address, agent.address),
      suppliers: budget.suppliers,
      categories: [...SETUP_BUDGET_CATEGORIES],
      capPerCommitment: LEAST,
      capOpenReserves: LEAST,
      priceCapPerCommitment: LEAST,
      pricePeriodLimit: { amount: setupBudgetWeeklyDefault(LEAST), period: SETUP_BUDGET_WEEK },
      approvalRule: { kind: 'never' },
      paymentLimits: [{ token: TOKEN.token, amount: LEAST, period: DAY }],
      expiry: budget.expiry,
    }
    const chosen = { booking, allowed: { kind: 'budget' as const, ...pick(LEAST) } }
    expect(validateMandate(m)).toBeNull()
    expect(mandateCarriesSetupBuyer(m, b, chosen)).toBe(true)
    const { pricePeriodLimit: _p, ...unlimited } = m
    expect(mandateCarriesSetupBuyer(unlimited, b, chosen)).toBe(false)
    expect(
      mandateCarriesSetupBuyer(
        { ...m, pricePeriodLimit: { amount: LEAST * 4n, period: SETUP_BUDGET_WEEK } },
        b,
        chosen,
      ),
    ).toBe(false)
    expect(
      mandateCarriesSetupBuyer(
        { ...m, pricePeriodLimit: { amount: LEAST * 3n, period: DAY } },
        b,
        chosen,
      ),
    ).toBe(false)
  })
})

describe('a mandate that is a weekly budget', () => {
  const m: Mandate = {
    ...demoMandate(account.address, agent.address),
    suppliers: budget.suppliers,
    categories: [...SETUP_BUDGET_CATEGORIES],
    capPerCommitment: LEAST,
    capOpenReserves: LEAST,
    priceCapPerCommitment: LEAST,
    pricePeriodLimit: { amount: setupBudgetWeeklyDefault(LEAST), period: SETUP_BUDGET_WEEK },
    approvalRule: { kind: 'never' },
    paymentLimits: [{ token: TOKEN.token, amount: LEAST, period: DAY }],
    expiry: budget.expiry,
  }
  const chained = {
    ...booking.terms,
    version: CHAINED_TERMS_VERSION,
    dependencyCheck: 'buyer',
    dependencies: [],
  }

  it('reads as one exactly when it has the shape budgetBuyer builds', () => {
    expect(isSetupBudgetMandate(m)).toBe(true)
    expect(isSetupBudgetMandate({ ...m, categories: ['service', 'compute'] })).toBe(true)
    expect(isSetupBudgetMandate({ ...m, approvalRule: { kind: 'always' } })).toBe(false)
    expect(isSetupBudgetMandate({ ...m, categories: ['service'] })).toBe(false)
    expect(isSetupBudgetMandate({ ...m, capOpenReserves: LEAST * 2n })).toBe(false)
    expect(isSetupBudgetMandate({ ...m, replaces: id('earlier') })).toBe(false)
    const { pricePeriodLimit: _p, ...unlimited } = m
    expect(isSetupBudgetMandate(unlimited)).toBe(false)
    const { priceCapPerCommitment: _c, ...unpriced } = m
    expect(isSetupBudgetMandate(unpriced)).toBe(false)
  })

  it('books nothing that relies on another commitment, and plain terms as before', () => {
    expect(budgetDependenciesProblem(isSetupBudgetMandate(m), chained)).toBe(
      'mandate.budget_dependencies',
    )
    expect(budgetDependenciesProblem(isSetupBudgetMandate(m), booking.terms)).toBeNull()
    expect(budgetDependenciesProblem(false, chained)).toBeNull()
  })

  it('reads only on the first mandate, so a replacement never lifts the rule', () => {
    // A replacement names what it replaces, so it never reads as a budget itself, and the rule
    // goes by the first mandate in the key's chain.
    const replaced = { ...m, replaces: id('the first mandate'), approvalRule: { kind: 'always' } }
    expect(isSetupBudgetMandate(replaced as Mandate)).toBe(false)
    expect(budgetDependenciesProblem(isSetupBudgetMandate(m), chained)).toBe(
      'mandate.budget_dependencies',
    )
  })
})

describe("a setup's booking approval as Avow serves it", () => {
  const approval = setupBookingApprovalOf(
    { requestId: REQUEST_ID, booking, mandateHash: id('mandate') },
    setupBookingApprovalExpiry(booking, NOW),
  )

  it('reads a bound one in its envelope with the empty signature, unchanged', () => {
    expect(setupBookingAnswerJson.safeParse({ booking: null }).success).toBe(true)
    const envelope = {
      type: 'HumanApproval' as const,
      schemaVersion: '1',
      chainId: DOMAIN.chainId,
      lock: DOMAIN.verifyingContract,
      message: approval,
      signature: BOUND_SIGNATURE,
    }
    const read = setupBookingAnswerJson.safeParse({ booking: wire(envelope) })
    expect(read.success && read.data.booking).toEqual(envelope)
    expect(read.success && read.data.booking && isBoundBookingApproval(read.data.booking)).toBe(
      true,
    )
    expect(isBoundBookingApproval({ signature: '0xabcdef' })).toBe(false)
    // An answer in any other shape is refused, so nothing funds from it.
    expect(setupBookingAnswerJson.safeParse({ boundBooking: wire(approval) }).success).toBe(false)
  })
})

describe('the setup choices a deployment publishes', () => {
  it('reads budget true or false, ignoring fields it does not know', () => {
    expect(parseSetupChoices({ budget: true })).toEqual({
      budget: true,
      options: false,
      businessOptional: false,
      askAbovePrice: false,
    })
    expect(parseSetupChoices({ budget: false })).toEqual({
      budget: false,
      options: false,
      businessOptional: false,
      askAbovePrice: false,
    })
    expect(parseSetupChoices({ budget: true, later: 'a choice from a newer deployment' })).toEqual({
      budget: true,
      options: false,
      businessOptional: false,
      askAbovePrice: false,
    })
  })

  it('reads options only where a deployment says so, so one from before takes one booking a setup', () => {
    expect(parseSetupChoices({ budget: true, options: true, businessOptional: false })).toEqual({
      budget: true,
      options: true,
      businessOptional: false,
      askAbovePrice: false,
    })
    expect(parseSetupChoices({ budget: false, options: false, businessOptional: false })).toEqual({
      budget: false,
      options: false,
      businessOptional: false,
      askAbovePrice: false,
    })
    expect(parseSetupChoices({ budget: true, options: 'yes' })).toEqual(NO_SETUP_CHOICES)
  })

  it('takes a setup with no name or country only where a deployment says so', () => {
    const read = parseSetupChoices({ budget: true, businessOptional: true })
    expect(read).toEqual({
      budget: true,
      options: false,
      businessOptional: true,
      askAbovePrice: false,
    })
    expect(parseSetupChoices({ budget: true, businessOptional: 'yes' })).toEqual(NO_SETUP_CHOICES)
  })

  it('takes an agent that only sells only where a deployment says so', () => {
    expect(parseSetupChoices({ budget: true, sellerOnly: true }).sellerOnly).toBe(true)
    expect(parseSetupChoices({ budget: true, sellerOnly: false })).not.toHaveProperty('sellerOnly')
    expect(parseSetupChoices({ budget: true })).not.toHaveProperty('sellerOnly')
  })

  it('reads anything else as no budgets and no options, so a setup offers one booking allowed once', () => {
    for (const json of [null, {}, { budget: 'yes' }, [], 'true']) {
      expect(parseSetupChoices(json)).toEqual(NO_SETUP_CHOICES)
    }
    expect(NO_SETUP_CHOICES).toEqual({
      budget: false,
      options: false,
      businessOptional: false,
      askAbovePrice: false,
    })
  })
})

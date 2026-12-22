import { zeroAddress, zeroHash } from 'viem'
import type { CheckedChainedTerms } from './dependencies.js'
import { chainedJobTerms, JOB_CATEGORY, jobTerms, standInComputeBooking } from './job.js'
import { checkMandate, type MandateCheck, type MandateCheckInput } from './mandate.js'
import { termsPrice } from './price.js'
import type { TermsProfile } from './profiles.js'
import { type RailToken, toTokenUnits } from './rail.js'
import type { ReasonCode } from './reasons.js'
import { SERVICE_CATEGORY, serviceTerms } from './service.js'
import type { SetupBooking } from './setup-booking.js'
import {
  budgetBuyer,
  isSetupBudgetMandate,
  SETUP_BUDGET_WEEKLY_MOST_BOOKINGS,
  type SetupBudget,
  type SetupBudgetChoice,
} from './setup-budget.js'
import { enforceableTerms } from './terms.js'
import type { FirstMandate } from './types.js'
import { DAY } from './utc-day.js'

/**
 * What a setup's weekly budget would allow and block, as cases a page can show beside the budget
 * before the person approves it. The function builds the budget's mandate with `budgetBuyer`, makes
 * up a few bookings and puts each to `checkMandate`, so every verdict is the mandate check's own
 * answer. It writes no words, signs nothing and grants nothing.
 *
 * The setup's own booking counts toward the week, since either choice approves it, so every other
 * case comes after it. Bookings before a case count toward the week's total, and their reserves are
 * taken as back in the lock. `needsReservesBack` says when a case is allowed only because of that.
 * The made-up bookings take the setup's booking's dates, reserve and way of settling a dispute.
 */

/** How far over the budget's price the booking just over it is, one cent in micros. */
export const SETUP_BUDGET_JUST_OVER = 10_000n

/**
 * Which booking a case is about.
 *
 * - `at-amount` is a booking at the budget's price, after the setup's own.
 * - `own-booking` is the setup's own booking, shown in place of `at-amount` when the week's total
 *   leaves no room for a booking at the budget's price after it.
 * - `over-amount` is priced `SETUP_BUDGET_JUST_OVER` above the budget for one booking.
 * - `over-week` is the booking at the budget's price that would take the week past its total.
 * - `job` is a job, which relies on the commitment for the compute it runs on.
 * - `other-seller` is with a seller the budget doesn't name.
 */
export type SetupBudgetCaseKind =
  | 'at-amount'
  | 'own-booking'
  | 'over-amount'
  | 'over-week'
  | 'job'
  | 'other-seller'

/** The bookings that came before a case's in the same seven days, each allowed by the check. */
export interface SetupBudgetCaseBefore {
  /** How many, the setup's own booking among them. */
  count: number
  /** What their prices come to, in micros. */
  committed: bigint
}

/** What the mandate check answered for a case's booking. */
export type SetupBudgetCaseVerdict =
  | {
      allowed: true
      /** Whether the check refuses it while the reserves of the bookings before it are still held. */
      needsReservesBack: boolean
    }
  | { allowed: false; reason: ReasonCode }

/** One case: the booking, what came before it and what the mandate check said. */
export type SetupBudgetCase = {
  kind: SetupBudgetCaseKind
  /** The booking's price, in micros. */
  price: bigint
  /** The mandate category the booking falls under, such as `service` or `compute-job`. */
  category: string
  before: SetupBudgetCaseBefore
} & SetupBudgetCaseVerdict

export interface SetupBudgetPreviewInput {
  /** The budget the agent offered. */
  budget: SetupBudget
  /** What the person has set it to. */
  choice: SetupBudgetChoice
  /** The setup's own booking. */
  booking: SetupBooking
  /** The token the new business's lock will hold reserves in. */
  token: RailToken
  profile: TermsProfile
  now: bigint
}

const NOTHING_BEFORE: SetupBudgetCaseBefore = { count: 0, committed: 0n }

/** The mandate a budget lands at `choice`, for a business, lock and key that don't exist yet. */
function previewMandate(i: SetupBudgetPreviewInput): FirstMandate {
  const b = budgetBuyer(i.budget, i.choice)
  return {
    mandateId: zeroHash,
    businessId: 'preview',
    agentId: 'preview',
    account: zeroAddress,
    agentKey: zeroAddress,
    actions: ['reserve'],
    currency: i.token.currency,
    capPerCommitment: b.capPerCommitment,
    capOpenReserves: b.capOpenReserves,
    suppliers: b.suppliers,
    categories: b.categories ?? [],
    ...(b.priceLimit === undefined ? {} : { priceCapPerCommitment: b.priceLimit }),
    ...(b.pricePeriodLimit === null ? {} : { pricePeriodLimit: b.pricePeriodLimit }),
    paymentLimits: [
      {
        token: i.token.token,
        amount: toTokenUnits(i.choice.amount, i.token.decimals),
        period: DAY,
      },
    ],
    approvalRule: { kind: 'never' },
    expiry: b.expiry,
    nonce: 1n,
  }
}

type MadeUpBooking = Pick<MandateCheckInput['request'], 'supplier' | 'category' | 'terms'>

/** A made-up booking of one unit of a service at `price`, on the setup's booking's own dates. */
function serviceAt(price: bigint, supplier: string, own: SetupBooking): MadeUpBooking {
  const e = enforceableTerms(own.terms)
  const { acceptBy, freeCancelBy, chargeDeadline } = own.terms.remedies
  return {
    supplier,
    category: SERVICE_CATEGORY,
    terms: serviceTerms({
      offer: zeroHash,
      item: { name: 'Example', summary: 'An example booking' },
      quantity: 1,
      currency: e.currency,
      unitPrice: price,
      deliverBy: chargeDeadline,
      evidence: 'None',
      payment: { route: 'invoice', dueBy: chargeDeadline },
      acceptBy,
      freeCancelBy,
      lateCancellation: own.reserve,
      noShow: 0n,
      chargeDeadline,
      releaseDate: e.releaseDate,
      ...own.terms.resolution,
    }),
  }
}

/** A made-up job at `price`, which relies on a stand-in for the compute it runs on. */
function jobAt(price: bigint, own: SetupBooking, token: RailToken): MadeUpBooking {
  const e = enforceableTerms(own.terms)
  const { chargeDeadline } = own.terms.remedies
  const terms = chainedJobTerms(
    jobTerms({
      work: { kind: 'example', summary: 'An example job' },
      compute: { gpu: 'example', count: 1, region: 'example' },
      currency: e.currency,
      startsAt: chargeDeadline - 1n,
      deliverBy: chargeDeadline,
      price,
      lateCancellation: own.reserve,
      noShow: 0n,
      gracePeriod: 0n,
      chargeDeadline,
      releaseDate: e.releaseDate,
      ...own.terms.resolution,
    }),
    [
      {
        on: standInComputeBooking(token.chainId, zeroAddress),
        condition: 'accepted',
        disclosed: 'subject',
      },
    ],
  )
  return {
    supplier: own.supplier,
    category: JOB_CATEGORY,
    // Nothing read a lock for the stand-in. The cast is safe only because the verdict is shown and
    // never acted on, and taking the compute as sound leaves the budget's own rules to answer.
    terms: terms as CheckedChainedTerms,
  }
}

/** A business id the budget doesn't name. */
function outsideSeller(suppliers: readonly string[]): string {
  let id = 'other-seller'
  while (suppliers.includes(id)) id += '-'
  return id
}

/**
 * The four cases that say the most about a budget set to `choice`, in the order a page shows them.
 *
 * 1. A booking the budget allows, at its price, or the setup's own when the week has room for no
 *    other at that price.
 * 2. One just over the price for one booking.
 * 3. The one that would take the week past its total, after as many at the budget's price as the
 *    check allowed.
 * 4. A job, or a seller outside the budget when the budget names one seller alone, since then the
 *    seller is the narrower limit.
 *
 * The page runs it again whenever the person changes a figure. It takes a choice
 * `setupBudgetProblem` passes. For any other, each case still carries whatever the check answers.
 */
export function setupBudgetPreview(i: SetupBudgetPreviewInput): SetupBudgetCase[] {
  const mandate = previewMandate(i)
  const { amount } = i.choice
  const own = i.booking

  const check = (b: MadeUpBooking, committed: bigint, openReserves: bigint): MandateCheck =>
    checkMandate({
      mandate,
      request: {
        ...b,
        commitmentId: zeroHash,
        agentKey: mandate.agentKey,
        payee: own.payee,
      },
      token: i.token,
      openReserves,
      committedInPeriod: committed,
      beganAsBudget: isSetupBudgetMandate(mandate),
      revoked: false,
      now: i.now,
      profile: i.profile,
    })

  const decide = (
    kind: SetupBudgetCaseKind,
    b: MadeUpBooking,
    before: SetupBudgetCaseBefore,
  ): SetupBudgetCase => {
    const answer = check(b, before.committed, 0n)
    const held = own.reserve * BigInt(before.count)
    const verdict: SetupBudgetCaseVerdict =
      answer.result === 'approved'
        ? {
            allowed: true,
            needsReservesBack: check(b, before.committed, held).result !== 'approved',
          }
        : { allowed: false, reason: answer.reason }
    const price = termsPrice(b.terms)
    return { kind, price, category: b.category, before, ...verdict }
  }

  /** What came before the next booking, once this one was made. A refused one never was. */
  const after = (c: SetupBudgetCase): SetupBudgetCaseBefore =>
    c.allowed ? { count: c.before.count + 1, committed: c.before.committed + c.price } : c.before

  const ownCase = decide('own-booking', own, NOTHING_BEFORE)
  const afterOwn = after(ownCase)
  const atAmount = serviceAt(amount, own.supplier, own)

  const next = decide('at-amount', atAmount, afterOwn)
  // Only a full week swaps the case for the setup's own booking. Any other refusal is shown.
  const weekIsFull = !next.allowed && next.reason === 'mandate.over_price_period_limit'

  // A week never holds more than its most bookings at the amount, so the walk ends there even if
  // the check stopped refusing, and the case then shows the check allowing it.
  let overWeek = decide('over-week', atAmount, afterOwn)
  while (overWeek.allowed && overWeek.before.count <= SETUP_BUDGET_WEEKLY_MOST_BOOKINGS) {
    overWeek = decide('over-week', atAmount, after(overWeek))
  }

  return [
    weekIsFull ? ownCase : next,
    decide('over-amount', serviceAt(amount + SETUP_BUDGET_JUST_OVER, own.supplier, own), afterOwn),
    overWeek,
    i.budget.suppliers.length > 1
      ? decide('job', jobAt(amount, own, i.token), afterOwn)
      : decide('other-seller', serviceAt(amount, outsideSeller(i.budget.suppliers), own), afterOwn),
  ]
}

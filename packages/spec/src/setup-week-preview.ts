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
 * The setup's own booking is the one the person approves with the setup, the option they picked when
 * the setup offers several. It counts toward the week, so every other case comes after it. The
 * made-up bookings take its dates, its way of settling a dispute and its reserve as a share of the
 * price, so a dearer booking holds more.
 *
 * Bookings before a case count toward the week's total. Their reserves are taken as back in the
 * lock, and the key's daily limit as renewed since, because a reserve that comes back doesn't
 * restore what the key moved that day. `needsReservesBack` says when a case is allowed only because
 * of both.
 */

/** How far over the budget's price the booking just over it is, one cent in micros. */
export const SETUP_BUDGET_JUST_OVER = 10_000n

/**
 * Which booking a case is about.
 *
 * - `at-amount` is a booking at the budget's price, after the setup's own.
 * - `own-booking` is the setup's own booking, shown in place of `at-amount` when the check refuses a
 *   booking at the budget's price after it, because the week has no room or the reserve is too large.
 * - `over-amount` is priced `SETUP_BUDGET_JUST_OVER` above the budget for one booking.
 * - `over-week` is the first booking at the budget's price the check refuses, the one that would take
 *   the week past its total unless its reserve is already too large.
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

/** The bookings that came before a case's under the same budget, each allowed by the check. */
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
      /**
       * Whether the check refuses it while the reserves of the bookings before it are still held.
       * When it does, it takes those reserves back in the lock and the key's daily limit renewed.
       * The limit is the budget's amount, the same as the most held at once, and a reserve that
       * comes back doesn't restore it that day.
       */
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

/** The bookings before a case's, with what their reserves come to. */
interface Standing extends SetupBudgetCaseBefore {
  reserved: bigint
}

const NOTHING_BEFORE: Standing = { count: 0, committed: 0n, reserved: 0n }

/**
 * What a made-up booking at `price` reserves: the share of its price the setup's booking reserves,
 * rounded up to a micro. A booking priced at nothing has no share, so its reserve is taken as it is.
 */
function reserveAt(price: bigint, own: SetupBooking): bigint {
  const ownPrice = termsPrice(own.terms)
  if (ownPrice === 0n) return own.reserve
  return (own.reserve * price + ownPrice - 1n) / ownPrice
}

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
      lateCancellation: reserveAt(price, own),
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
      lateCancellation: reserveAt(price, own),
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
 * 1. A booking the budget allows, at its price, or the setup's own when the check refuses that.
 * 2. One just over the price for one booking.
 * 3. The one that would take the week past its total, after as many at the budget's price as the
 *    check allowed.
 * 4. A job, or a seller outside the budget when the budget names one seller alone, since then the
 *    seller is the narrower limit.
 *
 * A blocked case's reason is the first the check meets. A booking that reserves most of its price or
 * more can be refused for its reserve, as `mandate.over_payment_limit`, before the check reads its
 * price or the week, so the page words each case from its reason.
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
      sameItem: 'not_read',
      beganAsBudget: isSetupBudgetMandate(mandate),
      revoked: false,
      now: i.now,
      profile: i.profile,
    })

  const decide = (
    kind: SetupBudgetCaseKind,
    b: MadeUpBooking,
    { reserved, ...before }: Standing,
  ): SetupBudgetCase => {
    const answer = check(b, before.committed, 0n)
    const verdict: SetupBudgetCaseVerdict =
      answer.result === 'approved'
        ? {
            allowed: true,
            needsReservesBack: check(b, before.committed, reserved).result !== 'approved',
          }
        : { allowed: false, reason: answer.reason }
    return { kind, price: termsPrice(b.terms), category: b.category, before, ...verdict }
  }

  /** What stands before the next booking once this one was made. A refused one never was. */
  const after = (c: SetupBudgetCase, b: MadeUpBooking, before: Standing): Standing =>
    c.allowed
      ? {
          count: before.count + 1,
          committed: before.committed + c.price,
          reserved: before.reserved + enforceableTerms(b.terms).reserve,
        }
      : before

  const ownCase = decide('own-booking', own, NOTHING_BEFORE)
  const afterOwn = after(ownCase, own, NOTHING_BEFORE)
  const atAmount = serviceAt(amount, own.supplier, own)
  const next = decide('at-amount', atAmount, afterOwn)

  // A week never holds more than its most bookings at the amount, so the walk ends there even if
  // the check stopped refusing, and the case then shows the check allowing it.
  let standing = afterOwn
  let overWeek = decide('over-week', atAmount, standing)
  while (overWeek.allowed && standing.count <= SETUP_BUDGET_WEEKLY_MOST_BOOKINGS) {
    standing = after(overWeek, atAmount, standing)
    overWeek = decide('over-week', atAmount, standing)
  }

  return [
    // A refusal at the amount isn't lost, since the walk's first booking is the same one.
    next.allowed ? next : ownCase,
    decide('over-amount', serviceAt(amount + SETUP_BUDGET_JUST_OVER, own.supplier, own), afterOwn),
    overWeek,
    i.budget.suppliers.length > 1
      ? decide('job', jobAt(amount, own, i.token), afterOwn)
      : decide('other-seller', serviceAt(amount, outsideSeller(i.budget.suppliers), own), afterOwn),
  ]
}

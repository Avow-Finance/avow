import { isAddressEqual } from 'viem'
import { z } from 'zod'
import { formatUsd } from './amount-words.js'
import { canonicalJson } from './canonical.js'
import { isChainedTerms } from './dependencies.js'
import { u64, u256 } from './json-fields.js'
import { termsPrice } from './price.js'
import { toTokenUnits } from './rail.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import {
  type SetupBooking,
  type SetupBookingToken,
  setupBookingLapse,
  setupBookingMandateProblem,
} from './setup-booking.js'
import { SETUP_LIFETIME } from './setup-lifetime.js'
import {
  type SetupBuyer,
  type SetupCategory,
  setupBuyerJson,
  TRIAL_CATEGORIES,
} from './setup-proposal.js'
import { type SuggestedLimits, suggestedLimitsJson } from './suggested-limits.js'
import { enforceableTerms } from './terms.js'
import type { Mandate } from './types.js'
import { DAY, endOfUtcDay } from './utc-day.js'
import { toWire } from './wire.js'

/**
 * A budget a setup offers beside its one booking. The person who reviews a setup that approves a
 * booking chooses between two things. Allow once approves that booking and nothing more, with the
 * narrow buyer's mandate `setupBookingProblem` reads. Allow a budget approves the same booking and
 * an ongoing buyer's mandate beside it: any of the suppliers the agent named, services and GPU
 * time, up to one amount a booking, for about a week. The agent proposes both and never picks. The
 * person picks, may change the amount first, and the approval names their choice.
 *
 * The amount is a price, the most one booking may come to, and the same figure is the most reserved
 * for one commitment and at once. Beside it the budget holds a total for the week, the most the
 * agent's bookings may come to over the whole budget until it ends, three bookings' worth unless
 * the person changes it. Without that total the key's daily limit, which counts reserves, would let the agent book
 * about five times the amount a day at a 20% reserve. `budgetBuyer` builds the mandate from the
 * two, so the page, the SDK and Avow's API build the same one, and a person's edit can move only
 * the amount and the week's total.
 *
 * The field rides in a setup's terms without a new version, as `booking` did: canonical JSON leaves
 * out an absent field, so a setup with no budget hashes byte for byte as before, and every reader
 * is strict, so a server built before the field refuses a setup that carries one.
 */

/**
 * How many days a budget runs, to the end of that day in UTC, unless the booking's reserve is
 * released later.
 */
export const SETUP_BUDGET_DAYS = 7n

/** The budget an agent proposes when the person named none, $100 a booking in micros. */
export const SETUP_BUDGET_DEFAULT = 100_000_000n

/**
 * The rolling window a budget's total for the week counts back over, in seconds, which the mandate
 * carries as its limit over a period. It's a day more than `SETUP_BUDGET_DAYS`, since a budget runs
 * to the end of its last UTC day: one approved in the first second of a day lasts a second short of
 * eight days. Over that window every commitment under the budget still counts at its last second,
 * so the total holds for the budget's whole life. A window of seven days would drop the first
 * hours' commitments before the end and let the agent commit the total twice.
 */
export const SETUP_BUDGET_WEEK = (SETUP_BUDGET_DAYS + 1n) * DAY

/**
 * How many bookings at the budget's amount its total for the week comes to unless the person
 * changes it.
 */
export const SETUP_BUDGET_WEEKLY_BOOKINGS = 3n

/**
 * The total for the week beside a budget of `amount`: three bookings' worth. An agent proposes
 * exactly this, and only the person changes it, on the page.
 */
export const setupBudgetWeeklyDefault = (amount: bigint): bigint =>
  amount * SETUP_BUDGET_WEEKLY_BOOKINGS

/**
 * How many bookings at the budget's amount its total for the week may come to at most, one a day.
 */
export const SETUP_BUDGET_WEEKLY_MOST_BOOKINGS = 7n

/**
 * The most a person may set the total for the week to beside a budget of `amount`: seven bookings'
 * worth, one a day. It's a rule of the spec, the same on every deployment, and no deployment
 * ceiling, so a total above it is refused as `setup.terms_invalid`.
 */
export const setupBudgetWeeklyMost = (amount: bigint): bigint =>
  amount * SETUP_BUDGET_WEEKLY_MOST_BOOKINGS

/**
 * What a budget may book: services and GPU time. A job relies on the compute it runs on, so it is
 * left out, and `setupBudgetProblem` refuses a first booking whose terms rely on another
 * commitment. The budget's mandate names these categories, which hold every later booking to them.
 * A mandate has no field that refuses version 3 GPU terms, so this file claims that only of the
 * first booking.
 */
export const SETUP_BUDGET_CATEGORIES: readonly SetupCategory[] = TRIAL_CATEGORIES

/** What a total for the week holds, in the words a reader hears when one doesn't. */
const WEEKLY_TOTAL_RULE =
  "a week's total of at least the budget for one booking and at most seven bookings' worth"

/** Whether a total for the week holds at least one booking at the amount. */
const totalHoldsAmount = (b: { amount: bigint; weeklyTotal: bigint }) => b.weeklyTotal >= b.amount

/** Whether a total for the week comes to no more than `setupBudgetWeeklyMost` of the amount. */
const totalWithinMost = (b: { amount: bigint; weeklyTotal: bigint }) =>
  b.weeklyTotal <= setupBudgetWeeklyMost(b.amount)

/**
 * Whether a total for the week is within its bounds, the one rule both readers hold it to. Zod runs
 * a refinement even when a field failed, so a figure that didn't read as an amount is left to that
 * field's own refusal.
 */
const totalInBounds = (b: { amount: unknown; weeklyTotal: unknown }) =>
  typeof b.amount !== 'bigint' ||
  typeof b.weeklyTotal !== 'bigint' ||
  (totalHoldsAmount({ amount: b.amount, weeklyTotal: b.weeklyTotal }) &&
    totalWithinMost({ amount: b.amount, weeklyTotal: b.weeklyTotal }))

/**
 * The budget an agent proposes: its amount, its total for the week, the suppliers it may book
 * with, and when it ends. Its categories are always `SETUP_BUDGET_CATEGORIES`, so the agent names
 * none. Nothing here checks who the suppliers are, and the SDK names the deployment's test sellers.
 *
 * `weeklyTotal` is required. It joined after budgets did, before any reader took a budget, so no
 * setup or approval anyone signed carries a budget without it. It's at least the amount where it
 * enters and at most `setupBudgetWeeklyMost`, and `setupTermsProblem` holds a proposed one to
 * `setupBudgetWeeklyDefault`.
 */
export const setupBudgetJson = z
  .strictObject({
    amount: u256,
    /** The most the agent's bookings may come to over the whole budget until it ends, in micros. */
    weeklyTotal: u256,
    suppliers: setupBuyerJson.shape.suppliers,
    expiry: u64,
  })
  .refine(totalInBounds, WEEKLY_TOTAL_RULE)
export type SetupBudget = z.infer<typeof setupBudgetJson>

/**
 * What a person sets a budget to: the most one booking may come to and the most its bookings may
 * come to over the whole budget until it ends. A proposed budget carries the agent's figures, and a budget chosen
 * carries the person's.
 */
export type SetupBudgetChoice = Pick<SetupBudget, 'amount' | 'weeklyTotal'>

/**
 * Which of a setup's two choices the person approved. Allow once approves the booking alone, and
 * a budget approves it with the budget's mandate at the amount and the total for the week the
 * person left it at, both named, so no reader fills in a figure the person never saw.
 */
export const setupAllowedJson = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once') }),
  z
    .strictObject({ kind: z.literal('budget'), amount: u256, weeklyTotal: u256 })
    .refine(totalInBounds, WEEKLY_TOTAL_RULE),
])
export type SetupAllowed = z.infer<typeof setupAllowedJson>

/**
 * When a budget proposed at `now` ends: the last second of the seventh day on, in UTC. A weekly
 * budget always means seven days, so a booking whose reserve is released later can be allowed
 * once only, as `setupBudgetProblem` refuses it.
 */
export const setupBudgetEnd = (now: bigint): bigint => endOfUtcDay(now + SETUP_BUDGET_DAYS * DAY)

/**
 * Whether a budget's end is the one a weekly budget has at `now`: `setupBudgetEnd(now)`, or the
 * end a budget proposed a little earlier has, when midnight in UTC fell in between. A budget is
 * checked when the agent proposes it and again when the person approves, up to `SETUP_LIFETIME`
 * later, so the end it had when it was proposed still stands then. The grace also covers an agent
 * whose clock runs up to `SERVICE_ORDER_CLOCK_SKEW` behind Avow's, which builds the end of the day
 * before when Avow has passed midnight. An agent whose clock runs ahead and proposes in the last
 * minute before midnight builds the next day's end, which Avow refuses, the safe direction, since
 * that budget would run longer than a week. No other end stands, so a budget is never shorter than
 * a week.
 */
export function isWeeklyBudgetEnd(expiry: bigint, now: bigint): boolean {
  const grace = SETUP_LIFETIME + SERVICE_ORDER_CLOCK_SKEW
  return expiry === setupBudgetEnd(now) || expiry === setupBudgetEnd(now - grace)
}

/** Why a budget can't stand beside a setup's booking, with the words for it. */
export interface SetupBudgetProblem {
  code: 'setup.terms_invalid' | 'setup.budget_past_week'
  detail: string
}

/**
 * The buyer's mandate a budget grants at `choice`: its suppliers, services and GPU time, the amount
 * as the most for one commitment, the most held at once and the most one commitment's price may
 * come to, the total for the week as its limit over a period of `SETUP_BUDGET_WEEK`, and its end.
 * The lock never reads a price, so the SDK's check and Avow's API are the two layers that hold an
 * agent to the price limit and to the week's total.
 */
export function budgetBuyer(budget: SetupBudget, choice: SetupBudgetChoice): SetupBuyer {
  return {
    suppliers: [...budget.suppliers],
    categories: [...SETUP_BUDGET_CATEGORIES],
    capPerCommitment: choice.amount,
    capOpenReserves: choice.amount,
    priceLimit: choice.amount,
    pricePeriodLimit: { amount: choice.weeklyTotal, period: SETUP_BUDGET_WEEK },
    expiry: budget.expiry,
  }
}

/** Whether a buyer's mandate is exactly the one a budget grants at `choice`. */
export const isBudgetBuyer = (
  b: SetupBuyer | null,
  budget: SetupBudget,
  choice: SetupBudgetChoice,
) => b !== null && canonicalJson(toWire(b)) === canonicalJson(toWire(budgetBuyer(budget, choice)))

/**
 * Why a budget set to `choice` can't stand beside a setup's booking at `now`, or null when it can.
 * The amount is above zero and at least the booking's price and its reserve, so the booking fits
 * the budget's own limits, and the total for the week is at least the amount, so one booking at the
 * amount fits in it, and at most `setupBudgetWeeklyMost` of it, one booking a day. The booking is
 * with one of the budget's suppliers, in one of its categories, and relies on no other commitment.
 * Its reserve is released within the week `setupBudgetEnd` gives, or the booking can be allowed
 * once only, refused as `setup.budget_past_week`. The budget lasts until the booking's reserve is
 * released, ends after `now` exactly a week on, as `isWeeklyBudgetEnd` reads it, and the booking
 * can still be approved. The ceilings are `setupTermsProblem`'s to read.
 */
export function setupBudgetProblem(
  budget: SetupBudget,
  choice: SetupBudgetChoice,
  booking: SetupBooking,
  now: bigint,
): SetupBudgetProblem | null {
  const no = (detail: string): SetupBudgetProblem => ({ code: 'setup.terms_invalid', detail })
  const { amount } = choice
  if (amount <= 0n) return no('The budget is above zero')
  if (!totalHoldsAmount(choice)) {
    return no("The week's total is at least the budget for one booking")
  }
  if (!totalWithinMost(choice)) {
    return no(
      `The week's total is at most ${SETUP_BUDGET_WEEKLY_MOST_BOOKINGS} bookings at the budget's amount, one a day, ${formatUsd(setupBudgetWeeklyMost(amount))} here`,
    )
  }
  if (!budget.suppliers.includes(booking.supplier)) {
    return no("The budget names the booking's supplier")
  }
  if (!(SETUP_BUDGET_CATEGORIES as readonly string[]).includes(booking.category)) {
    return no('The budget covers services and GPU time, and the booking is neither')
  }
  if (isChainedTerms(booking.terms)) {
    return no('The budget books nothing that relies on another commitment')
  }
  const release = enforceableTerms(booking.terms).releaseDate
  if (release > setupBudgetEnd(now)) {
    return {
      code: 'setup.budget_past_week',
      detail: `The booking's reserve is released after the budget's ${SETUP_BUDGET_DAYS} days, so it can be allowed once only`,
    }
  }
  if (amount < termsPrice(booking.terms)) return no("The budget is at least the booking's price")
  if (amount < booking.reserve) return no("The budget holds at least the booking's reserve")
  if (budget.expiry <= now) return no('The budget ends after now')
  if (budget.expiry < release) {
    return no("The budget lasts until the booking's reserve is released")
  }
  if (!isWeeklyBudgetEnd(budget.expiry, now)) {
    return no(`The budget runs ${SETUP_BUDGET_DAYS} days, to the end of that UTC day`)
  }
  if (setupBookingLapse(booking) <= now) return no("The booking's terms can no longer be accepted")
  return null
}

/**
 * Whether a buyer's mandate is shaped as `budgetBuyer` builds one: a first mandate, replacing
 * none, that hands no booking to a person, names exactly `SETUP_BUDGET_CATEGORIES`, holds one
 * figure as its price limit, its most for one commitment and its most held at once, and counts a
 * total over `SETUP_BUDGET_WEEK`. It reads the mandate alone, so the SDK, which holds nothing of
 * the setup but the mandate, reads it the same way anywhere. Read it on the first mandate in a
 * key's chain, the one the key was put on with, and pass what it says to `checkMandate` as
 * `beganAsBudget`, so a replacement never lifts what a key began under. A mandate an administrator
 * signed by hand in that exact shape reads as a budget too, which only refuses more.
 */
export function isSetupBudgetMandate(
  m: Pick<
    Mandate,
    | 'approvalRule'
    | 'categories'
    | 'capPerCommitment'
    | 'capOpenReserves'
    | 'priceCapPerCommitment'
    | 'pricePeriodLimit'
  > & { replaces?: unknown },
): boolean {
  const categories = [...m.categories].sort()
  const budget = [...SETUP_BUDGET_CATEGORIES].sort()
  return (
    m.replaces === undefined &&
    m.approvalRule.kind === 'never' &&
    categories.length === budget.length &&
    categories.every((c, i) => c === budget[i]) &&
    m.priceCapPerCommitment !== undefined &&
    m.priceCapPerCommitment === m.capPerCommitment &&
    m.capPerCommitment === m.capOpenReserves &&
    m.pricePeriodLimit?.period === SETUP_BUDGET_WEEK
  )
}

/**
 * Why the buyer's mandate a budget lands doesn't hold the agent to it, or null when it does. Beside
 * the limits `mandateCarriesSetupBuyer` checks, the mandate lets the agent book within them without
 * asking, and the agent's key holds one payment limit, in the token, of `amount` a day. Whether
 * that daily limit fits the deployment's ceiling is `setupKeyLimitProblem`'s to read.
 */
export function setupBudgetMandateProblem(
  m: Pick<Mandate, 'approvalRule' | 'paymentLimits'>,
  amount: bigint,
  token: SetupBookingToken,
): string | null {
  if (m.approvalRule.kind !== 'never') {
    return 'The mandate lets the agent book within the budget without asking'
  }
  const [limit, ...more] = m.paymentLimits
  if (
    limit === undefined ||
    more.length > 0 ||
    !isAddressEqual(limit.token, token.token) ||
    limit.period !== DAY ||
    limit.amount !== toTokenUnits(amount, token.decimals)
  ) {
    return "The agent's key holds one limit of the budget a day"
  }
  return null
}

/**
 * Why the buyer's mandate a setup lands doesn't carry out the person's choice for its booking, or
 * null when it does: the narrow mandate and one-time limit of `setupBookingMandateProblem` for
 * Allow once, or a choice left out by an approval from before choices, and the budget's for a
 * budget. A setup with no booking has no choice to carry out.
 */
export function setupChoiceMandateProblem(
  m: Pick<Mandate, 'approvalRule' | 'paymentLimits'>,
  approved: { booking?: SetupBooking | undefined; allowed?: SetupAllowed | undefined },
  token: SetupBookingToken,
): string | null {
  if (approved.booking === undefined) return null
  return approved.allowed?.kind === 'budget'
    ? setupBudgetMandateProblem(m, approved.allowed.amount, token)
    : setupBookingMandateProblem(m, approved.booking, token)
}

/**
 * The bounds a person may set a budget's amount to beside `booking`: at least the booking's price
 * and its reserve, and at most the lowest of the deployment's ceilings for one commitment, at once
 * and a day, or null for no upper bound. The setup page holds its field to them, and
 * `setupTermsProblem` refuses an amount outside them.
 *
 * The bounds of the total for the week are read from the amount the person sets, with
 * `setupWeeklyTotalBounds`.
 */
export function setupBudgetBounds(
  booking: SetupBooking,
  ceilings: {
    capPerCommitment: bigint | null
    capOpenReserves: bigint | null
    dailyLimit: bigint | null
  },
): { least: bigint; most: bigint | null } {
  const price = termsPrice(booking.terms)
  const least = price > booking.reserve ? price : booking.reserve
  const most = [ceilings.capPerCommitment, ceilings.capOpenReserves, ceilings.dailyLimit].reduce<
    bigint | null
  >((low, c) => (c === null ? low : low === null || c < low ? c : low), null)
  return { least, most }
}

/**
 * The bounds a person may set a budget's total for the week to, at `amount`: at least the amount,
 * at most seven bookings at it, one a day, as `setupBudgetWeeklyMost` gives it, and the default the
 * page shows, three bookings at the amount, which the total follows while the person hasn't
 * changed it. No deployment ceiling bounds it. Each of a deployment's ceilings on money counts
 * reserves, one commitment's, those held at once or those the key moves in a day, and the total
 * counts prices, so none of them measures it, and the most is the spec's own rule.
 */
export function setupWeeklyTotalBounds(amount: bigint): {
  least: bigint
  most: bigint
  default: bigint
} {
  return {
    least: amount,
    most: setupBudgetWeeklyMost(amount),
    default: setupBudgetWeeklyDefault(amount),
  }
}

/**
 * Which choices a deployment's setups may offer beside a booking. `budget` says whether Avow takes
 * a setup that offers a budget, and `options` whether it takes one that offers several bookings to
 * pick from, as `alternatives`. `businessOptional` says whether it takes one whose agent left out the
 * business's name or country, which its setup page then fills in. `askAbovePrice` says whether its
 * pages show the price a mandate asks above, so whether an agent may propose one in a setup or a
 * connect request, or ask to change one. `suggested` holds the figures it suggests for a person who
 * gave none, and is absent where it suggests none, so the agent asks its person for every limit
 * there. The figures ask a person above a price, so they're absent wherever `askAbovePrice` is
 * false. A deployment that serves no such
 * answer, or one that can't be read, takes none of them, so the SDK offers one booking, allowed
 * once, there, and asks its person for the name and country before it proposes.
 */
export interface SetupChoices {
  readonly budget: boolean
  readonly options: boolean
  readonly businessOptional: boolean
  readonly askAbovePrice: boolean
  /** That it takes an agent that only sells, in a setup or a connect request. Absent, it takes none. */
  readonly sellerOnly?: true
  readonly suggested?: SuggestedLimits
}

/** What a deployment takes when it says nothing: one booking, allowed once, for a business named. */
export const NO_SETUP_CHOICES: SetupChoices = {
  budget: false,
  options: false,
  businessOptional: false,
  askAbovePrice: false,
}

/**
 * The choices as a deployment publishes them at `SANDBOX_PATHS.setupChoices`. The reader is
 * lenient, leaving out any field it doesn't know, so a deployment can add a choice later without
 * an SDK from before it reading the answer as unreadable. `options`, `businessOptional` and
 * `askAbovePrice` joined after `budget`, so a deployment from before one says nothing of it, which
 * reads as false. `suggested` joined after them. One that doesn't read is left out by itself, so a
 * deployment that words its suggestion a new way loses that alone and none of its other choices.
 */
export const setupChoicesJson = z.object({
  budget: z.boolean(),
  options: z.boolean().optional(),
  businessOptional: z.boolean().optional(),
  askAbovePrice: z.boolean().optional(),
  sellerOnly: z.boolean().optional(),
  suggested: suggestedLimitsJson.optional().catch(undefined),
})

/** Reads a deployment's setup choices, as `NO_SETUP_CHOICES` when the answer doesn't read. */
export function parseSetupChoices(json: unknown): SetupChoices {
  const read = setupChoicesJson.safeParse(json)
  return read.success
    ? {
        budget: read.data.budget,
        options: read.data.options === true,
        businessOptional: read.data.businessOptional === true,
        askAbovePrice: read.data.askAbovePrice === true,
        ...(read.data.sellerOnly === true ? { sellerOnly: true as const } : {}),
        ...(read.data.askAbovePrice === true && read.data.suggested
          ? { suggested: read.data.suggested }
          : {}),
      }
    : NO_SETUP_CHOICES
}

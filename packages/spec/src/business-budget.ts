import type { Hex } from 'viem'
import { z } from 'zod'
import { formatUsd, formatUtc } from './amount-words.js'
import { bytes32, u64, u256 } from './json-fields.js'
import { periodStart } from './mandate.js'
import type { Parsed } from './wire.js'

/**
 * One weekly budget for a whole business: the most the agreed prices of the bookings its agents
 * make may come to in any 7 days in a row. It's optional, and only the account's passkey sets,
 * changes or removes it, with a `BusinessBudgetChange`. Each agent's own limits still hold, so the
 * lower one decides.
 *
 * Avow's API alone enforces it. The lock never reads a price and the keychain knows nothing of
 * other agents, so wherever the budget is shown it carries `BUSINESS_BUDGET_LABEL` and never the
 * two layers a price limit has.
 */

/** The window a business's budget counts over, any 7 days in a row, in seconds. */
export const BUSINESS_BUDGET_PERIOD = 7n * 86_400n

/** Who enforces the budget, in the words every screen, card and tool shows it with. */
export const BUSINESS_BUDGET_LABEL =
  "Avow checks this before every booking an agent makes. The chain doesn't."

/**
 * The hash of the console's page for the budget, where the administrator sees who used it and sets,
 * changes or removes it with the passkey. A link to it names nothing and grants nothing.
 */
export const BUSINESS_BUDGET_HASH = '#budget'

/** A business's budget as it stands: which change set it, and its amount in micros. */
export interface BusinessBudget {
  /** The number of the change that set it, counted from 1. */
  number: bigint
  /** The most the prices may come to in any 7 days, always above zero. */
  amount: bigint
}

/** What an agent or a worker sends to ask whether a price fits its business's budget. */
export interface BusinessBudgetRead {
  /** The booking's whole price in micros, as `termsPrice` reads it from its terms. */
  price: bigint
  /** A commitment to leave out, for an agent about to fund one Avow already approved and counts. */
  excluding?: Hex
}

/**
 * When a price fits a budget: `now`, `never` for a price above the whole budget, or the unix time
 * from which enough earlier bookings are 7 days old. A time holds only while no agent books more,
 * and a booking that turns out never to have been made can bring it forward.
 */
export type BudgetFit = 'now' | 'never' | bigint

/**
 * Where a business's budget stands for one price, by the count Avow's reserve check reads, or that
 * the business has none. It's a reading at one moment that holds no room, so another agent's
 * booking can take what it shows.
 */
export type BusinessBudgetStanding =
  | { budget: null }
  | {
      budget: BusinessBudget
      /** The prices that count now, in micros. A budget lowered since can leave it above the amount. */
      used: bigint
      fits: BudgetFit
    }

/** One booking that counts toward a budget: its price, and when Avow approved its reserve. */
export interface BudgetBooking {
  price: bigint
  approvedAt: bigint
}

/**
 * Where a budget stands for one price at `now`, the one rule for the reserve check and the read.
 * `bookings` are the business's own, by any agent or worker, revoked ones included. The caller
 * leaves out each one whose price `bookingCounts` gives back, since no commitment was ever made,
 * and each one the account's passkey approved by itself. A booking counts for 7 days from its
 * approval, so this drops the older ones itself, by `periodStart`.
 */
export function businessBudgetStanding(
  budget: BusinessBudget | null,
  bookings: readonly BudgetBooking[],
  price: bigint,
  now: bigint,
): BusinessBudgetStanding {
  if (budget === null) return { budget: null }
  const from = periodStart(now, BUSINESS_BUDGET_PERIOD)
  const counted = bookings.filter((b) => b.approvedAt > from)
  const used = counted.reduce((sum, b) => sum + b.price, 0n)
  return { budget, used, fits: fitOf(budget.amount, counted, used, price) }
}

function fitOf(
  amount: bigint,
  counted: readonly BudgetBooking[],
  used: bigint,
  price: bigint,
): BudgetFit {
  if (price > amount) return 'never'
  if (used + price <= amount) return 'now'
  // The oldest leave first, and with every one gone the price fits, since it isn't above the amount.
  const oldestFirst = [...counted].sort((a, b) => Number(a.approvedAt - b.approvedAt))
  let left = used
  let freedAt = 0n
  for (const b of oldestFirst) {
    if (left + price <= amount) break
    left -= b.price
    freedAt = b.approvedAt + BUSINESS_BUDGET_PERIOD
  }
  return freedAt
}

/**
 * Why a price can't be booked under the business's budget now, or null when it can. A business with
 * no budget is held to nothing here.
 */
export const businessBudgetProblem = (s: BusinessBudgetStanding): 'business.over_budget' | null =>
  s.budget === null || s.fits === 'now' ? null : 'business.over_budget'

/**
 * What an agent tells its person when the budget refuses a price: what the booking costs, what's
 * left, and when there's room, or null when the price fits. Avow's refusal carries it, so an SDK
 * from before the budget shows it whole. The time holds only while no agent books more, so the
 * sentence says so.
 */
export function overBudgetSentence(price: bigint, s: BusinessBudgetStanding): string | null {
  if (s.budget === null || s.fits === 'now') return null
  const { amount } = s.budget
  if (s.fits === 'never') {
    return `Not booked. That costs ${formatUsd(price)}, and your business's budget for all its agents is ${formatUsd(amount)} in any 7 days.`
  }
  const left = s.used >= amount ? 0n : amount - s.used
  return `Not booked. That costs ${formatUsd(price)}, and your agents have ${formatUsd(left)} left of the ${formatUsd(amount)} your business lets them all spend in any 7 days. There's room again from ${formatUtc(s.fits)}, unless they book more before then.`
}

const readJson = z.strictObject({ price: u256, excluding: bytes32.optional() })

const standingJson = z.union([
  z.strictObject({ budget: z.null() }),
  z.strictObject({
    budget: z.strictObject({
      number: u64.refine((n) => n > 0n, 'a change is numbered from 1'),
      amount: u256.refine((a) => a > 0n, 'a budget is above zero'),
    }),
    used: u256,
    fits: z.union([z.literal('now'), z.literal('never'), u64]),
  }),
])

/** Reads a `BusinessBudgetRead`, which names a price and at most a commitment to leave out. */
export function parseBusinessBudgetRead(json: unknown): Parsed<BusinessBudgetRead> {
  const read = readJson.safeParse(json)
  if (!read.success) return { ok: false, reason: 'message.invalid' }
  const { price, excluding } = read.data
  return { ok: true, value: excluding === undefined ? { price } : { price, excluding } }
}

/** Reads a `BusinessBudgetStanding`. */
export function parseBusinessBudgetStanding(json: unknown): Parsed<BusinessBudgetStanding> {
  const read = standingJson.safeParse(json)
  return read.success ? { ok: true, value: read.data } : { ok: false, reason: 'message.invalid' }
}

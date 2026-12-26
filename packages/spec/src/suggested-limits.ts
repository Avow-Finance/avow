import { z } from 'zod'
import { u64, u256 } from './json-fields.js'
import { neverAsksProblem } from './mandate.js'
import { type SetupBuyer, type SetupBuyerReasons, setupBuyerJson } from './setup-proposal.js'
import type { SetupCeilings } from './setup-request.js'
import { DAY, endOfUtcDay } from './utc-day.js'

/**
 * The figures a deployment suggests a setup starts with, for a person who gave their agent none. A
 * suggestion grants nothing. The agent proposes it, the setup page shows it as Avow's, and the person
 * changes what they want before they approve. A figure the person gave always wins.
 *
 * A suggested figure is told from the agent's own by its reason. The SDK writes `SUGGESTED_REASON`
 * beside each figure Avow suggested and the agent writes every other reason, and the terms hash
 * covers both, so the approval binds which was which. `suggestedFields` reads them back, and it
 * believes a reason only where the figure beside it is the one Avow suggests.
 */
export interface SuggestedLimits {
  /** The price above which the agent asks its person before it books, in micros. */
  readonly askAbovePrice: bigint
  /** What the prices of all bookings may come to over any window of `period` seconds, in micros. */
  readonly pricePeriodLimit: { readonly amount: bigint; readonly period: bigint }
  /** How many days the agent's authority runs, to the end of the last one in UTC. */
  readonly days: bigint
  /**
   * The sellers it starts with, by business id, which the deployment picks from its own test sellers.
   * They're the ones its setup page starts ticked, so the agent and the page start the same way.
   */
  readonly sellers: readonly string[]
}

const aboveZero = (v: bigint) => v > 0n

/**
 * The suggestion as a deployment publishes it, amounts and seconds as decimal strings. It leaves out
 * a field it doesn't know, so a deployment can say more later. One whose limit for the period leaves
 * nothing above the price it asks at doesn't read, since that agent could never ask.
 */
export const suggestedLimitsJson = z
  .object({
    askAbovePrice: u256.refine(aboveZero),
    pricePeriodLimit: z.object({ amount: u256, period: u64.refine(aboveZero) }),
    days: u64.refine(aboveZero),
    sellers: setupBuyerJson.shape.suppliers,
  })
  .refine(
    (s) => neverAsksProblem({ approvalAbovePrice: s.askAbovePrice, ...s }) === null,
    'a period with room above the price it asks at',
  )

/** The reason the SDK writes beside a figure Avow suggested, which no agent may write as its own. */
export const SUGGESTED_REASON = "Avow's suggestion, since you gave no figure"

/** The reason the SDK writes beside the sellers Avow suggested. */
export const SUGGESTED_SUPPLIERS_REASON =
  "Avow's suggestion, since you named no seller. Each is a test business"

/** The limits of a buyer's mandate a suggestion can fill in. */
export const SUGGESTED_FIELDS = [
  'suppliers',
  'approvalAbovePrice',
  'pricePeriodLimit',
  'capPerCommitment',
  'capOpenReserves',
  'expiry',
] as const
export type SuggestedField = (typeof SUGGESTED_FIELDS)[number]

/** The limits a person gave. One left out is one they said nothing about. */
export type GivenLimits = {
  readonly [K in Exclude<keyof SetupBuyer, 'pricePeriodLimit'>]?: SetupBuyer[K]
} & { readonly pricePeriodLimit?: NonNullable<SetupBuyer['pricePeriodLimit']> }

const least = (a: bigint, ...others: (bigint | null | undefined)[]) =>
  others.reduce<bigint>((m, v) => (v !== null && v !== undefined && v < m ? v : m), a)
const most = (a: bigint, b: bigint) => (a > b ? a : b)

/** What a suggestion is read against: the deployment's figures and ceilings, and the time. */
export interface SuggestionContext {
  suggested: SuggestedLimits
  now: bigint
  ceilings: SetupCeilings
}

/**
 * The buyer's limits a setup proposes, with every one the person gave exactly as they gave it and
 * Avow's suggestion for the rest, its end within the deployment's ceiling:
 *
 * - The price it asks above is left out where a price limit the person gave is no higher, since that
 *   limit already refuses every booking it would ask about. A price the person gave that Avow's
 *   figure for the period leaves no room above is kept, and `neverAsksProblem` then says why the
 *   proposal can't stand, so the agent asks its person for the period too and no figure is made up.
 * - What may be held is never asked of the person in a price, so both limits on it follow the period:
 *   at most a period's prices held for one booking and at once, each within the deployment's ceiling.
 *   A seller may hold its whole price, so a lower one would refuse a booking before the person is
 *   asked. The mandate counts what's held in the reserve token's base units, which have the six
 *   decimals a price's micros have.
 */
export function suggestedBuyer(given: GivenLimits, c: SuggestionContext): SetupBuyer {
  const { suggested: s, ceilings } = c
  const pricePeriodLimit = { ...(given.pricePeriodLimit ?? s.pricePeriodLimit) }
  const { priceLimit, approvalAbovePrice: own } = given
  const asks = { approvalAbovePrice: own ?? s.askAbovePrice, priceLimit, pricePeriodLimit }
  const ask = own ?? (neverAsksProblem(asks) === null ? s.askAbovePrice : undefined)
  const capPerCommitment =
    given.capPerCommitment ??
    least(pricePeriodLimit.amount, given.capOpenReserves, ceilings.capPerCommitment)
  return {
    suppliers: [...(given.suppliers ?? s.sellers)],
    ...(given.categories ? { categories: [...given.categories] } : {}),
    capPerCommitment,
    capOpenReserves:
      given.capOpenReserves ??
      most(capPerCommitment, least(pricePeriodLimit.amount, ceilings.capOpenReserves)),
    ...(priceLimit === undefined ? {} : { priceLimit }),
    ...(ask === undefined ? {} : { approvalAbovePrice: ask }),
    pricePeriodLimit,
    expiry: given.expiry ?? endOfUtcDay(c.now + least(s.days * DAY, ceilings.lifetime)),
  }
}

/**
 * The reasons beside the limits `suggestedBuyer` filled in: `own`, the agent's, for each one its
 * person gave, and Avow's words for the rest.
 */
export function suggestedReasons(
  buyer: SetupBuyer,
  own: Partial<SetupBuyerReasons>,
): SetupBuyerReasons {
  const why = (field: Exclude<SuggestedField, 'suppliers'>) => own[field] ?? SUGGESTED_REASON
  return {
    suppliers: own.suppliers ?? SUGGESTED_SUPPLIERS_REASON,
    ...(own.categories === undefined ? {} : { categories: own.categories }),
    capPerCommitment: why('capPerCommitment'),
    capOpenReserves: why('capOpenReserves'),
    ...(own.priceLimit === undefined ? {} : { priceLimit: own.priceLimit }),
    ...(buyer.approvalAbovePrice === undefined
      ? {}
      : { approvalAbovePrice: why('approvalAbovePrice') }),
    pricePeriodLimit: why('pricePeriodLimit'),
    expiry: why('expiry'),
  }
}

/** Whether a reason is in the words kept for Avow's suggestions. */
export const isSuggestedReason = (reason: string | undefined): boolean =>
  reason === SUGGESTED_REASON || reason === SUGGESTED_SUPPLIERS_REASON

/**
 * Which limits of a proposal a page may show as Avow's suggestion. A limit is one only when its
 * reason says so and its value is exactly what `suggestedBuyer` gives for the limits whose reasons
 * don't, so an agent that writes Avow's words beside a figure of its own gets no label. `c.now` is
 * when Avow took the request, and an end set a day earlier passes, since the agent read the clock
 * before midnight. A limit shown with Avow's reason and missing here is the agent's to answer for.
 */
export function suggestedFields(
  p: { buyer: SetupBuyer; reasons: SetupBuyerReasons },
  c: SuggestionContext,
): SuggestedField[] {
  const { buyer, reasons } = p
  const claims = new Set(SUGGESTED_FIELDS.filter((f) => isSuggestedReason(reasons[f])))
  const own = (f: SuggestedField) => !claims.has(f)
  const expected = suggestedBuyer(
    {
      ...(own('suppliers') ? { suppliers: buyer.suppliers } : {}),
      ...(buyer.priceLimit === undefined ? {} : { priceLimit: buyer.priceLimit }),
      ...(own('approvalAbovePrice') && buyer.approvalAbovePrice !== undefined
        ? { approvalAbovePrice: buyer.approvalAbovePrice }
        : {}),
      ...(own('pricePeriodLimit') && buyer.pricePeriodLimit !== null
        ? { pricePeriodLimit: buyer.pricePeriodLimit }
        : {}),
      ...(own('capPerCommitment') ? { capPerCommitment: buyer.capPerCommitment } : {}),
      ...(own('capOpenReserves') ? { capOpenReserves: buyer.capOpenReserves } : {}),
      ...(own('expiry') ? { expiry: buyer.expiry } : {}),
    },
    c,
  )
  const period = buyer.pricePeriodLimit
  const stands: Record<SuggestedField, boolean> = {
    suppliers:
      buyer.suppliers.length === expected.suppliers.length &&
      buyer.suppliers.every((s) => expected.suppliers.includes(s)),
    approvalAbovePrice: buyer.approvalAbovePrice === expected.approvalAbovePrice,
    pricePeriodLimit:
      period !== null &&
      period.amount === expected.pricePeriodLimit?.amount &&
      period.period === expected.pricePeriodLimit.period,
    capPerCommitment: buyer.capPerCommitment === expected.capPerCommitment,
    capOpenReserves: buyer.capOpenReserves === expected.capOpenReserves,
    expiry: buyer.expiry === expected.expiry || buyer.expiry === expected.expiry - DAY,
  }
  return SUGGESTED_FIELDS.filter((f) => claims.has(f) && stands[f])
}

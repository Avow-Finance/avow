import { proposedVersion, type ServiceOfferVersion } from '@avow-finance/spec'
import type { Want } from './want.js'

/**
 * Where a buying agent opens when it bargains for a want, which finding a want and bargaining for
 * one both read. Prices are in micros, the spec's unit, and every price the agent names is rounded
 * down to the listing's `priceStep`, so a total a person reads is never over the budget.
 */

/** The share of the listed unit price the agent opens at, in basis points. */
export const OPENING_BPS = 8_000n

const CENT = 10_000n

/**
 * The step every price the agent names for an offer is rounded down to, in micros. An item listed
 * at a dollar or more is bargained in whole cents. Below a dollar the step is the largest power of
 * ten no more than a hundredth of the listed price, down to one micro, so a two-cent item is
 * bargained in hundredths of a cent and still moves by at most 1% of its price at a time.
 */
export const priceStep = (listed: bigint): bigint => {
  let step = CENT
  while (step > 1n && step * 100n > listed) step /= 10n
  return step
}

/** `micros` rounded down to a whole number of `step`. */
export const downTo = (micros: bigint, step: bigint) => (micros / step) * step
export const atMost = (a: bigint, b: bigint) => (a < b ? a : b)

/** Whether an offer opens its unit price to bargaining. */
export const opensPrice = (v: ServiceOfferVersion): boolean =>
  v.negotiation?.open.includes('unitPrice') === true

/**
 * The most a unit of `v` can cost for the want's quantity to stay within its budget, rounded down
 * to the listing's `priceStep`.
 */
export const budgetUnitPrice = (
  v: Pick<ServiceOfferVersion, 'unitPrice'>,
  want: Pick<Want, 'maxTotal' | 'quantity'>,
): bigint => downTo(want.maxTotal / BigInt(want.quantity), priceStep(v.unitPrice))

/** The unit price the agent opens at: `OPENING_BPS` of the listing, never above the budget's. */
export const openingPrice = (v: ServiceOfferVersion, want: Want): bigint =>
  atMost(
    downTo((v.unitPrice * OPENING_BPS) / 10_000n, priceStep(v.unitPrice)),
    budgetUnitPrice(v, want),
  )

/**
 * The offer at the budget's unit price, the most the agent agrees to when it bargains. A setup is
 * sized for it and a want's changes are found under it, so neither holds the agent to less than
 * a price it may agree, nor allows a reserve for the listed price it bargains down from.
 */
export const budgetVersion = (
  v: ServiceOfferVersion,
  want: Pick<Want, 'maxTotal' | 'quantity'>,
): ServiceOfferVersion =>
  proposedVersion(v, { unitPrice: budgetUnitPrice(v, want), leadTime: v.rules.leadTime })

import { proposedVersion, type ServiceOfferVersion } from '@avow-finance/spec'
import type { Want } from './want.js'

/**
 * Where a buying agent opens when it bargains for a want, which finding a want and bargaining for
 * one both read. Every price is in whole cents, rounded down, so a total a person reads is never
 * over the budget.
 */

/** The share of the listed unit price the agent opens at, in basis points. */
export const OPENING_BPS = 8_000n

const CENT = 10_000n
export const downToCent = (micros: bigint) => (micros / CENT) * CENT
export const atMost = (a: bigint, b: bigint) => (a < b ? a : b)

/** Whether an offer opens its unit price to bargaining. */
export const opensPrice = (v: ServiceOfferVersion): boolean =>
  v.negotiation?.open.includes('unitPrice') === true

/** The most a unit can cost for the want's quantity to stay within its budget, in whole cents. */
export const budgetUnitPrice = (want: Pick<Want, 'maxTotal' | 'quantity'>): bigint =>
  downToCent(want.maxTotal / BigInt(want.quantity))

/** The unit price the agent opens at: `OPENING_BPS` of the listing, never above the budget's. */
export const openingPrice = (v: ServiceOfferVersion, want: Want): bigint =>
  atMost(downToCent((v.unitPrice * OPENING_BPS) / 10_000n), budgetUnitPrice(want))

/**
 * The offer at the budget's unit price, the most the agent agrees to when it bargains. A setup is
 * sized for it and a want's changes are found under it, so neither holds the agent to less than
 * a price it may agree, nor allows a reserve for the listed price it bargains down from.
 */
export const budgetVersion = (
  v: ServiceOfferVersion,
  want: Pick<Want, 'maxTotal' | 'quantity'>,
): ServiceOfferVersion =>
  proposedVersion(v, { unitPrice: budgetUnitPrice(want), leadTime: v.rules.leadTime })

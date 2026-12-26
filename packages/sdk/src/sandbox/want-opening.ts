import { proposedVersion, type ServiceOfferVersion } from '@avow-finance/spec'
import { encodeAbiParameters, type Hex, hexToBigInt, keccak256, slice, toHex } from 'viem'
import { inTurn, readJson, type SandboxStore, write } from './store.js'
import type { Want } from './want.js'

/**
 * Where a buying agent opens when it bargains for a want, which finding a want and bargaining for
 * one both read. Prices are in micros, the spec's unit, and every price the agent names is rounded
 * down to the listing's `priceStep`, so a total a person reads is never over the budget.
 */

/** The most of the budget's unit price the agent opens at, in basis points. */
export const OPENING_BPS = 8_000n

/** The least of the budget's unit price the agent opens at, in basis points. */
export const OPENING_LEAST_BPS = 7_500n

/** The least and the most of the budget's unit price the agent's last counter-offer names. */
export const LAST_LEAST_BPS = 9_400n
export const LAST_MOST_BPS = 9_900n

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

/**
 * The step a unit price moves by for `quantity` units to total whole cents, 625 micros for 192. Null
 * where no such step divides the listing's `priceStep`, since a price held to it could then pass a
 * buyer's budget that the price before it was within.
 */
export function wholeCentStep(listed: bigint, quantity: number): bigint | null {
  let [a, b] = [CENT, BigInt(quantity)]
  while (b > 0n) [a, b] = [b, a % b]
  const step = CENT / a
  return priceStep(listed) % step === 0n ? step : null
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

/**
 * `OPENING_BPS` of the listing, never above the budget's unit price. A listing over 1.25 times the
 * budget makes it the budget itself, so an ask at this price can show a seller the whole budget.
 *
 * @deprecated Nothing here opens at this any more. Use `bargainPrices`, which stays under the budget
 * whatever the listing.
 */
export const openingPrice = (v: ServiceOfferVersion, want: Want): bigint =>
  atMost(
    downTo((v.unitPrice * OPENING_BPS) / 10_000n, priceStep(v.unitPrice)),
    budgetUnitPrice(v, want),
  )

/** The prices a buying agent names by itself in a thread, from its first offer to its last. */
export interface BargainPrices {
  opening: bigint
  /** Its last counter-offer. It accepts up to the budget's own unit price and never names it. */
  last: bigint
}

/**
 * Where the agent opens, in a thread or in a firm quote ask before its person has a business, and
 * where it stops raising, which a second firm quote ask names too, both under the budget's unit
 * price. A seller knows this rule, so an opening at a fixed share of the budget would hand it the budget.
 * Each share is drawn within its band from `secret`, 32 random bytes only the buyer's folder holds,
 * and the want's budget and units. The same want draws the same prices every time and with every
 * seller, so asking again, listing again or comparing notes shows nothing more. The bands are
 * public, so an opening still says the budget to within about 7%.
 */
export function bargainPrices(
  v: Pick<ServiceOfferVersion, 'unitPrice'>,
  want: Pick<Want, 'maxTotal' | 'quantity'>,
  secret: Hex,
): BargainPrices {
  const budget = budgetUnitPrice(v, want)
  const step = priceStep(v.unitPrice)
  const drawn = keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }],
      [secret, want.maxTotal, BigInt(want.quantity)],
    ),
  )
  const within = (least: bigint, most: bigint, at: number) => {
    const draw = hexToBigInt(slice(drawn, at, at + 4))
    const share = (least << 32n) + (most - least) * draw
    const price = downTo((budget * share) / (10_000n << 32n), step)
    // A budget of a step or two rounds to nothing, which no thread takes.
    return price > 0n ? price : atMost(step, budget)
  }
  return {
    opening: within(OPENING_LEAST_BPS, OPENING_BPS, 0),
    last: within(LAST_LEAST_BPS, LAST_MOST_BPS, 4),
  }
}

const SECRET = /^0x[0-9a-f]{64}$/

/** The folder's own secret for `bargainPrices`, made the first time a want bargains. */
export const bargainSecret = (store: SandboxStore): Promise<Hex> =>
  inTurn(store, async () => {
    const text = await store.read('bargaining')
    const kept = text === null ? null : readJson(text, 'bargaining').draw
    if (typeof kept === 'string' && SECRET.test(kept)) return kept as Hex
    const draw = toHex(crypto.getRandomValues(new Uint8Array(32)))
    await write(store, 'bargaining', { draw })
    return draw
  })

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

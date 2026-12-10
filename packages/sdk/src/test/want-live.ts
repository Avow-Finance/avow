import {
  isJobOfferVersion,
  offerFits,
  offerQuote,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
import { sandboxTestSellers } from '../sandbox/test-sellers.js'
import { type Want, wantSearch } from '../sandbox/want.js'

/** The test business the live want checks expect to sell the best fit. */
export const TINDERBROOK = 'Tinderbrook Compute'

/** One test seller's offer that fits a want, priced for its quantity. */
export interface TestFit {
  seller: string
  version: ServiceOfferVersion
  total: bigint
  reserve: bigint
}

/**
 * Every offer the sandbox's test sellers list that fits `want` at `now`, by the same `offerFits`
 * Avow holds a listing to, cheapest first. The live want checks read it so they hold the want to
 * whatever items the test sellers sell on the day, however many fit, instead of to one item's name.
 */
export async function testFitsFor(want: Want, now: bigint): Promise<TestFit[]> {
  const listed = await sandboxTestSellers()
  if (!listed.listed) throw new Error("Testnet's sandbox lists no test sellers")
  const search = wantSearch(want)
  const fits: TestFit[] = []
  for (const seller of listed.sellers) {
    for (const version of seller.offers) {
      if (isJobOfferVersion(version) || !offerFits(search, version, now)) continue
      const { total, reserve } = offerQuote(version, want.quantity)
      fits.push({ seller: seller.name, version, total, reserve })
    }
  }
  return fits.sort((a, b) => (a.total < b.total ? -1 : a.total > b.total ? 1 : 0))
}

/** The fits a want ranks first, which share the lowest total price. */
export function cheapestOf(fits: readonly TestFit[]): TestFit[] {
  const first = fits[0]
  if (!first) throw new Error('No test offer fits the want')
  return fits.filter((f) => f.total === first.total)
}

/** The most units any test seller's service offer takes in one booking. */
export async function largestTestBooking(): Promise<number> {
  const listed = await sandboxTestSellers()
  if (!listed.listed) throw new Error("Testnet's sandbox lists no test sellers")
  let most = 0
  for (const seller of listed.sellers) {
    for (const version of seller.offers) {
      if (!isJobOfferVersion(version) && version.rules.maxPerBooking > most) {
        most = version.rules.maxPerBooking
      }
    }
  }
  return most
}

import { quotedText } from '@avow-finance/spec'
import { TEST_SELLERS_UNREAD, type TestBusinesses } from './business-words.js'

/**
 * How a booking's report names a seller the answer knows only by id: a test business by the name
 * the sandbox lists it under, and any other as a sandbox business no check has verified, by the name
 * it registered where Avow gives one, else by its id. A registered name that calls itself a test
 * business stays in quotes and is never labelled one. Neither read can fail a report on money that's
 * already held.
 */
export async function sellerNamed(
  businessId: string,
  read: {
    tests: () => Promise<TestBusinesses>
    name: (businessId: string) => Promise<string | null>
  },
): Promise<{ seller: string; words: string[] }> {
  const tests = await read.tests().catch(() => null)
  const test = tests?.get(businessId)
  if (test !== undefined) return { seller: test, words: [] }
  const name = await read.name(businessId).catch(() => null)
  return {
    seller: `sandbox business ${name === null ? businessId : quotedText(name)}, which no check has verified`,
    words: tests === null ? [TEST_SELLERS_UNREAD] : [],
  }
}

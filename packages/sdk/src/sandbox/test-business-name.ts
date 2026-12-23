import {
  quotedText,
  shownBusinessName,
  TEST_BUSINESS_LABEL,
  TEST_BUSINESS_SUFFIX,
} from '@avow-finance/spec'

/** A test business's own name, without the label the sandbox lists it with. */
export const testBusinessName = (listed: string): string =>
  shownBusinessName(
    listed.endsWith(TEST_BUSINESS_SUFFIX) ? listed.slice(0, -TEST_BUSINESS_SUFFIX.length) : listed,
  )

/** A test business by its name in quotes and its label, with no id to say aloud. */
export function testBusinessAloud(listed: string): string {
  const name = testBusinessName(listed)
  return name === '' ? `a ${TEST_BUSINESS_LABEL}` : `${quotedText(name)}${TEST_BUSINESS_SUFFIX}`
}

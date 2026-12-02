import type { OpenTerm } from '@avow-finance/spec'

/** Small words every card shares, so a length of time or a share reads the same wherever it shows. */

const count = (n: bigint, unit: string) => `${n} ${unit}${n === 1n ? '' : 's'}`

/** A length of time above zero, in the largest unit that states it exactly. */
export function span(seconds: bigint): string {
  if (seconds % 86_400n === 0n) return count(seconds / 86_400n, 'day')
  if (seconds % 3_600n === 0n) return count(seconds / 3_600n, 'hour')
  if (seconds % 60n === 0n) return count(seconds / 60n, 'minute')
  return count(seconds, 'second')
}

/** A length of time, or `None` for no time at all. */
export const duration = (seconds: bigint): string => (seconds === 0n ? 'None' : span(seconds))

/** A share in basis points, as a percentage. */
export const percent = (bps: number): string => `${bps / 100}%`

/**
 * The word a person types for each term open to bargaining. Every term has one, so a new term fails
 * to compile here. Guided setup, the command line and the MCP server read these words.
 */
export const TYPED_TERM: { readonly [T in OpenTerm]: string } = {
  unitPrice: 'price',
  quantity: 'quantity',
  leadTime: 'lead-time',
}

/** Each term open to bargaining as a sentence or a card names it. */
const SAID_TERM: { readonly [T in OpenTerm]: string } = {
  unitPrice: 'the price',
  quantity: 'the quantity',
  leadTime: 'the lead time',
}

/** Words joined as a sentence lists them, such as `a, b and c`. */
export const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

/** The words a person may type for these terms, such as `price, quantity and lead-time`. */
export const typedTerms = (terms: readonly OpenTerm[]): string =>
  listed(terms.map((t) => TYPED_TERM[t]))

/** These terms as a sentence names them, such as `the price and the lead time`. */
export const saidTerms = (terms: readonly OpenTerm[]): string =>
  listed(terms.map((t) => SAID_TERM[t]))

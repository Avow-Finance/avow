import { formatUsd, OPEN_TERMS, type OpenTerm, type ServiceOfferVersion } from '@avow-finance/spec'
import { span } from '../sandbox/words.js'

/**
 * Terms open to bargaining in the words a person types and reads. The command line, the MCP server
 * and guided setup read the same words here, for the terms an offer opens and for the terms a
 * seller's mandate lets its agent move, and every offer shown to a person or a model says them the
 * same way.
 */

/** The word a person types for each term. Every term has one, so a new term fails to compile here. */
const TYPED: { [T in OpenTerm]: string } = {
  unitPrice: 'price',
  quantity: 'quantity',
  leadTime: 'lead-time',
}

/** Each term as a sentence names it. */
const SAID: { [T in OpenTerm]: string } = {
  unitPrice: 'the price',
  quantity: 'the quantity',
  leadTime: 'the lead time',
}

/** Words joined as a sentence lists them, such as `a, b and c`. */
const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

/** The words a person may type for these terms, such as `price, quantity and lead-time`. */
export const typedTerms = (terms: readonly OpenTerm[]): string => listed(terms.map((t) => TYPED[t]))

/** These terms as a sentence names them, such as `the price and the lead time`. */
export const saidTerms = (terms: readonly OpenTerm[]): string => listed(terms.map((t) => SAID[t]))

/**
 * Reads which terms a person named, from `none` or words separated by commas, as text or a list of
 * words, each from those `allowed`. It answers them each once in the spec's own order, which is the
 * order an offer and a mandate both list them in, or the words to refuse the answer with.
 */
export function readOpenTerms(
  v: unknown,
  allowed: readonly OpenTerm[] = OPEN_TERMS,
): { value: OpenTerm[] } | { error: string } {
  const words =
    typeof v === 'string'
      ? v.split(',').map((t) => t.trim())
      : Array.isArray(v) && v.every((t) => typeof t === 'string')
        ? v.map((t: string) => t.trim())
        : null
  const error = {
    error:
      allowed.length === 0
        ? 'Type none, since no term is open here.'
        : `Type none, or any of ${typedTerms(allowed)} separated by commas.`,
  }
  if (!words || words.length === 0) return error
  if (words.length === 1 && words[0] === 'none') return { value: [] }
  const named = allowed.filter((t) => words.includes(TYPED[t]))
  if (words.some((w) => !named.some((t) => TYPED[t] === w))) return error
  return { value: named }
}

/** What a buyer and a seller can't bargain past, for each term an offer opens. */
const BOUND: { [T in OpenTerm]: (v: ServiceOfferVersion) => string } = {
  unitPrice: (v) => `a bargained price is never above the listed ${formatUsd(v.unitPrice)}`,
  quantity: (v) =>
    `a bargained quantity stays from 1 to ${v.rules.maxPerBooking} unit${v.rules.maxPerBooking === 1 ? '' : 's'}`,
  // The spec gives a version a band exactly when it opens the lead time, so this always has one.
  leadTime: (v) => {
    const band = v.negotiation?.leadTime ?? { min: v.rules.leadTime, max: v.rules.leadTime }
    return `a bargained lead time stays from ${span(band.min)} to ${span(band.max)}`
  },
}

/**
 * What an offer opens to bargaining and the bounds on each term, in one sentence, or null for an
 * offer that opens nothing, which is said exactly as it always was.
 */
export function openTermsSentence(v: ServiceOfferVersion): string | null {
  const open = v.negotiation?.open ?? []
  if (open.length === 0) return null
  const bounds = listed(open.map((t) => BOUND[t](v)))
  return `It opens ${saidTerms(open)} to bargaining. ${bounds.charAt(0).toUpperCase()}${bounds.slice(1)}.`
}

/**
 * What stands between an offer that opens terms and a bargained booking today. It's said wherever
 * such an offer is, so nobody reads an open term as a price they can get now.
 */
export const NO_THREAD_YET =
  "A term opens only where the seller's newest mandate also lets its agent move it, and no SDK call opens a thread order yet, so every order today books at the listed terms."

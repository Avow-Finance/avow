import {
  formatUsd,
  type OfferNegotiation,
  OPEN_TERMS,
  type OpenTerm,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
import { listed, saidTerms, span, TYPED_TERM, typedTerms } from '../sandbox/words.js'

/**
 * How the command line, the MCP server and guided setup read the terms a person opens to
 * bargaining, and how every offer shown to a person or a model says what it opens. The words
 * themselves live in the sandbox's words, so a seller's mandate's card says them the same way.
 */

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
  const named = allowed.filter((t) => words.includes(TYPED_TERM[t]))
  if (words.some((w) => !named.some((t) => TYPED_TERM[t] === w))) return error
  return { value: named }
}

type Fixed = Exclude<OpenTerm, 'leadTime'>

/** What a buyer and a seller can't bargain past, for each term an offer opens but the lead time. */
const BOUND: { [T in Fixed]: (v: ServiceOfferVersion) => string } = {
  unitPrice: (v) => `a bargained price is never above the listed ${formatUsd(v.unitPrice)}`,
  quantity: (v) =>
    `a bargained quantity stays from 1 to ${v.rules.maxPerBooking} unit${v.rules.maxPerBooking === 1 ? '' : 's'}`,
}

/** The bound on a bargained lead time, from the band the offer gives it. */
const bandWords = (band: NonNullable<OfferNegotiation['leadTime']>) =>
  `a bargained lead time stays from ${span(band.min)} to ${span(band.max)}`

/**
 * What an offer opens to bargaining and the bounds on each term, in one sentence, or null for an
 * offer that opens nothing, which is said exactly as it always was. The spec gives a version a
 * lead time band exactly when it opens the lead time, so the band is read where it is.
 */
export function openTermsSentence(v: ServiceOfferVersion): string | null {
  const n = v.negotiation
  if (!n || n.open.length === 0) return null
  const band = n.leadTime
  const bounds = listed(
    n.open.flatMap((t) =>
      t === 'leadTime' ? (band === null ? [] : [bandWords(band)]) : [BOUND[t](v)],
    ),
  )
  return `It opens ${saidTerms(n.open)} to bargaining. ${bounds.charAt(0).toUpperCase()}${bounds.slice(1)}.`
}

/**
 * How a buyer's agent reaches an open term, said wherever an offer that opens one is, so nobody
 * reads an open term as a price an order gets. It names `negotiate` only where the reader has it.
 */
export const howToBargain = (withNegotiate: boolean): string =>
  `A term opens only where the seller's newest mandate also lets its agent move it. An order books at the listed terms, and a buyer's agent bargains only by opening a thread order${withNegotiate ? ' with negotiate' : ''}.`

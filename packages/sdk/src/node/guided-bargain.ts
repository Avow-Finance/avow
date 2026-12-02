import {
  type OfferNegotiation,
  type SellerMandate,
  type SellerMandateTerms,
  sellerMandateTermsOf,
  sellerMandateTermsProblem,
} from '@avow-finance/spec'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { sellerMandateWords } from '../sandbox/seller-mandate-words.js'
import { withBargaining } from '../sandbox/seller-terms.js'
import { saidTerms, TYPED_TERM } from '../sandbox/words.js'
import { readOpenTerms } from './bargain.js'

/**
 * Guided setup for a seller whose mandate is in force and keeps fixed a term it wants to open to
 * bargaining. The spec refuses an offer that opens a term its mandate keeps fixed, so publishing
 * such an offer is refused, and the way on is a mandate that replaces the one in force. The person
 * names the terms, which is the one answer asked, every other limit stays as the administrator
 * signed it, and the administrator grants the change by signing. Nothing here approves anything.
 */

/** What asking to bargain under a mandate in force comes to. */
export type BargainAsk =
  /** The terms to ask for, and the lines that show them before they're sent. */
  | { terms: SellerMandateTerms; shown: string[] }
  /** Nothing to ask, since the mandate in force already lets the agent move those terms. */
  | { said: string }
  /** The answer doesn't read, or the terms it makes aren't a mandate's, so nothing is asked. */
  | { stop: string }

/**
 * The terms of a mandate that replaces `current`, with every limit as it stands and the terms the
 * person named open to bargaining too, and the lines that show them. `answer` names the terms, as
 * `--may-bargain` or the guided `may_bargain` answer does, from price, quantity and lead-time.
 */
export function bargainAsk(current: SellerMandate, answer: unknown): BargainAsk {
  const read = readOpenTerms(answer)
  if ('error' in read) {
    return { stop: `Which terms the agent may bargain over doesn't read. ${read.error}` }
  }
  const before = sellerMandateTermsOf(current)
  const terms = withBargaining(before, read.value)
  if (terms.negotiable.length === before.negotiable.length) {
    return {
      said:
        read.value.length === 0
          ? "Your seller's mandate stays as it is, since the answer names no term, so nothing was asked."
          : `Your seller's mandate already lets the agent bargain over ${saidTerms(read.value)}, so nothing was asked.`,
    }
  }
  if (sellerMandateTermsProblem(terms) !== null) {
    return {
      stop: "The seller's mandate in force can't be carried into a replacing one as it stands, so nothing was asked. Write the terms whole and run npx avow-sandbox ask-to-sell --terms <file>.",
    }
  }
  return {
    terms,
    shown: [
      `A seller's mandate is in force, so guided setup asks only to let the agent bargain over ${saidTerms(read.value)}. The agent asks your administrator for a mandate that replaces it, with every other limit as it stands, and nothing more.`,
      ...sellerMandateWords(terms).map((row) => `  ${row.label}: ${row.value}`),
      'The mandate in force stays until your administrator signs the one that replaces it.',
    ],
  }
}

/** The answer that names an offer's open terms, as `--may-bargain` and `may_bargain` take it. */
export const bargainAnswer = (n: OfferNegotiation): string =>
  n.open.map((t) => TYPED_TERM[t]).join(',')

/**
 * The way on when publishing an offer is refused because the seller's mandate in force keeps fixed
 * a term the offer opens, or null for any other refusal. `how` says the exact step from where the
 * seller is, a command or a tool call, given the answer that names the terms.
 */
export function bargainWayOut(
  error: unknown,
  offer: { negotiation?: OfferNegotiation | undefined },
  how: (answer: string) => string,
): string | null {
  const n = offer.negotiation
  if (!(error instanceof SellerMandateRefusal) || !n) return null
  if (error.reason !== 'seller_mandate.term_not_negotiable') return null
  return `Not published. Your seller's mandate doesn't let the agent bargain over every term this offer opens, ${saidTerms(n.open)}, and an offer that opens a term its mandate keeps fixed is refused (${error.reason}). ${how(bargainAnswer(n))} Publish the offer again once it's signed, or publish it without those terms now.`
}

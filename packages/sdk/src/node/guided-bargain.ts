import {
  type OfferNegotiation,
  type OfferVersion,
  OPEN_TERMS,
  type OpenTerm,
  type SellerMandate,
  type SellerMandateTerms,
  sellerMandateTermsOf,
  sellerMandateTermsProblem,
} from '@avow-finance/spec'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { sellerMandateWords } from '../sandbox/seller-mandate-words.js'
import { openedBy, withBargaining } from '../sandbox/seller-terms.js'
import { saidTerms, TYPED_TERM, typedTerms } from '../sandbox/words.js'
import { readOpenTerms } from './bargain.js'

/**
 * Guided setup for a seller whose mandate is in force and keeps fixed a term it wants to open to
 * bargaining. The spec refuses an offer that opens a term its mandate keeps fixed, so publishing
 * such an offer is refused, and the way on is a mandate that replaces the one in force. The person
 * names the terms, which is the one answer asked, every other limit stays as the administrator
 * signed it, and the administrator grants the change by signing. Nothing here approves anything.
 */

/** What asking to bargain under a mandate in force comes to. */
/** The command that asks for a seller's mandate with terms written whole in a file. */
export const TERMS_COMMAND = 'npx avow-sandbox ask-to-sell --terms <file>'

export type BargainAsk =
  /** The terms to ask for, and the lines that show them before they're sent. */
  | { terms: SellerMandateTerms; shown: string[] }
  /** Nothing to ask, since the mandate in force already lets the agent move those terms. */
  | { said: string }
  /** The answer doesn't read, or the terms it makes aren't a mandate's, so nothing is asked. */
  | { stop: string }

/**
 * The terms of a mandate that replaces `current`, with every limit as it stands and the terms the
 * person named open to bargaining too, and the lines that show them. `answer` is the one
 * `--may-bargain` or the guided `may_bargain` takes everywhere: `yes` for exactly the terms the
 * folder's offers open, which `opened` holds, `no`, or the terms named from price, quantity and
 * lead-time.
 */
export function bargainAsk(
  current: SellerMandate,
  answer: unknown,
  opened: readonly OpenTerm[],
): BargainAsk {
  const said = typeof answer === 'string' ? answer.trim().toLowerCase() : ''
  if (said === 'yes' && opened.length === 0) {
    return {
      stop: 'No offer this folder publishes opens a term to bargaining, so yes names none and nothing was asked. Name the terms instead, such as price,lead-time.',
    }
  }
  const read =
    said === 'yes' ? { value: [...opened] } : said === 'no' ? { value: [] } : readOpenTerms(answer)
  if ('error' in read) {
    return {
      stop: `Which terms the agent may bargain over doesn't read. Type yes for the terms your offer opens, no, or any of ${typedTerms(OPEN_TERMS)} separated by commas.`,
    }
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
      stop: `The seller's mandate in force can't be carried into a replacing one as it stands, so nothing was asked. Write the terms whole and run ${TERMS_COMMAND}.`,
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

/**
 * What guided setup says of the other answers given under a mandate in force, which it doesn't
 * use, so nobody takes one for part of the ask. `names` are the answers as the caller took them,
 * and `whole` says how to change those limits from there. Null when there were none.
 */
export function ignoredWords(names: readonly string[], whole: string): string | null {
  if (names.length === 0) return null
  return `A seller's mandate is in force, so guided setup used only which terms the agent may bargain over and ignored ${names.join(', ')}. To change those limits, ${whole}.`
}

/** The terms the offers a folder publishes open to bargaining, each once, in the spec's order. */
export const openedByAll = (published: readonly OfferVersion[]): OpenTerm[] =>
  OPEN_TERMS.filter((t) => published.some((v) => openedBy(v).includes(t)))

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

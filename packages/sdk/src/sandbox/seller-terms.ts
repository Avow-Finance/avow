import {
  type ApprovalRule,
  type Currency,
  isJobOfferVersion,
  JOB_CATEGORY,
  type OfferVersion,
  OPEN_TERMS,
  type OpenTerm,
  type ReasonCode,
  SELLER_UNITS_MAX,
  SERVICE_CATEGORY,
  type SellerCategory,
  type SellerMandateTerms,
  type SellingLimit,
  sellerMandateTermsProblem,
  sellerOfferProblem,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'

/**
 * The terms guided setup asks a seller's mandate for. A mandate's terms are the administrator's to
 * set and a developer's to propose, so nothing here is a default. What the agent may sell and its
 * lowest price are answers of their own, never copied from a listing, since the price on a first
 * listing doesn't say the lowest price a business would accept. The rest comes from the person's
 * other answers and from what the one offer the folder publishes already fixes, taken as the
 * tightest limit that still allows that offer. Who decides a sale is always asked, since a person
 * who has to approve every sale means a second approval before the first one. Which terms the
 * agent may bargain over is asked whenever the offer opens any, and can name only those. Where the
 * offer opens none, the agent may bargain over none, the one answer there is.
 */

/**
 * What a person answers in guided setup. What the agent may bargain over may be left out only
 * where the offer opens nothing to bargaining.
 */
export interface SellerTermsAnswers {
  /** The item the agent may sell, or null for every item in the category. */
  item: string | null
  /** The lowest price for one unit, in micros. */
  minUnitPrice: bigint
  /** The most the agent may have promised and not yet delivered, in micros. */
  maxOutstanding: bigint
  /** The longest from a sale to its delivery deadline, in seconds. */
  maxDeliveryHorizon: bigint
  /** When the mandate ends, in unix seconds. */
  expiry: bigint
  /** The only businesses the agent may sell to, or none named for any business. */
  buyers: readonly string[]
  /** Whether a person decides every sale, or the agent sells by itself inside the limits. */
  approvalRule: ApprovalRule
  /**
   * The terms the agent may move when it bargains, from those the offer opens. Left out, it's
   * `NOT_NEGOTIABLE`, which is refused for an offer that opens any, since then it's a question.
   */
  negotiable?: readonly OpenTerm[]
  /** What an offer would fix, which the person answers for a job sold from no offer. */
  unlisted?: UnlistedLimits
}

/** The limits an offer fixes, asked of the person where there is no offer to read them from. */
export interface UnlistedLimits {
  maxUnitsPerDay: number
  /** The most one order may come to, in micros. */
  maxOrderValue: bigint
  minLateCancellationBps: number
  minNoShowBps: number
}

/**
 * What stands when there is nothing to bargain over: none, for an offer that opens no term. An
 * offer that opens one makes this a question for the person, and leaving it out is refused.
 */
export const NOT_NEGOTIABLE: readonly OpenTerm[] = []

/** What guided setup asks a mandate for: one category, and the one offer of it, if any. */
export interface Selling {
  category: SellerCategory
  /** The one offer the folder publishes, or null for a job sold from no offer. */
  offer: OfferVersion | null
  currency: Currency
}

/** Why the answers build no terms an agent can ask for. */
export type SellerTermsProblem =
  /** The folder sells more than one thing, so its terms are written whole. */
  | { problem: 'several_offers' }
  /** A service is sold from an offer, and the folder publishes none. */
  | { problem: 'no_offer' }
  /** A job sold from no offer needs the answers an offer would give. */
  | { problem: 'unlisted_unanswered' }
  /** The offer opens terms to bargaining, and nobody answered which the agent may move. */
  | { problem: 'bargain_unanswered'; open: readonly OpenTerm[] }
  /** The answer names a term the offer doesn't open to bargaining. */
  | { problem: 'bargain_not_open'; open: readonly OpenTerm[] }
  /** The most outstanding is under what the largest order comes to. */
  | { problem: 'outstanding_too_low'; atLeast: bigint }
  /** The terms aren't well formed, such as an end date out of range or buyers that aren't ids. */
  | { problem: 'terms_invalid' }
  /**
   * The terms would refuse the offer the folder publishes, or every job where one is sold from no
   * offer, with the spec's reason.
   */
  | { problem: 'offer_refused'; reason: ReasonCode }

/** The terms an offer opens to bargaining, none for a job or for a job sold from no offer. */
export const openedBy = (offer: OfferVersion | null): readonly OpenTerm[] =>
  offer && !isJobOfferVersion(offer) ? (offer.negotiation?.open ?? []) : []

/**
 * The terms of a mandate that replaces one in force with every limit as it stands, and lets its
 * agent move `more` as well as what it already may, in the spec's own order. Only the list of terms
 * it may bargain over changes, so the replacing mandate widens nothing else.
 */
export function withBargaining(
  current: SellerMandateTerms,
  more: readonly OpenTerm[],
): SellerMandateTerms {
  const negotiable = OPEN_TERMS.filter((t) => current.negotiable.includes(t) || more.includes(t))
  return { ...current, negotiable }
}

/** What an offer fixes, as the tightest limits that still allow every order it invites. */
function limitsOf(v: OfferVersion): UnlistedLimits & {
  maxUnitsPerOrder: number
  maxFreeCancelWindow: bigint
} {
  const { lateCancellationBps, noShowBps } = v.rules
  const charges = { minLateCancellationBps: lateCancellationBps, minNoShowBps: noShowBps }
  if (isJobOfferVersion(v)) {
    return {
      ...charges,
      maxUnitsPerOrder: 1,
      maxUnitsPerDay: v.rules.dailyCapacity,
      maxOrderValue: v.price,
      maxFreeCancelWindow: 0n,
    }
  }
  const perDay = v.rules.maxPerBooking * v.rules.dailyCapacity
  return {
    ...charges,
    maxUnitsPerOrder: v.rules.maxPerBooking,
    maxUnitsPerDay: perDay > SELLER_UNITS_MAX ? SELLER_UNITS_MAX : perDay,
    maxOrderValue: v.unitPrice * BigInt(v.rules.maxPerBooking),
    maxFreeCancelWindow: v.rules.freeCancelWindow,
  }
}

/**
 * What the folder sells, for guided setup: the one offer it publishes, or a job sold from no
 * offer. A folder that publishes more than one offer, or one of another category than the sale
 * attempted, sells more than guided setup's questions cover.
 */
export function sellingOf(
  published: readonly OfferVersion[],
  category: SellerCategory,
): Selling | ({ ok: false } & SellerTermsProblem) {
  const [offer, ...more] = published
  if (!offer) {
    return category === JOB_CATEGORY
      ? { category, offer: null, currency: 'USD' }
      : { ok: false, problem: 'no_offer' }
  }
  const of = isJobOfferVersion(offer) ? JOB_CATEGORY : SERVICE_CATEGORY
  if (more.length > 0 || of !== category) return { ok: false, problem: 'several_offers' }
  return { category, offer, currency: offer.currency }
}

/**
 * The terms a selling agent asks for. One line of limits says what it may sell, at the lowest
 * price the person gave. An offer fixes the units, the most for one order, both charges and the
 * free cancellation, and a job sold from no offer takes those from the person's answers, with one
 * unit an order as every job is. The terms exclude no buyer or country and require no business
 * check, since a selling agent can't read a buyer's country or check yet and would refuse every
 * sale under either, so a mandate with those is asked for with terms written whole.
 *
 * The terms are checked before they're asked for, by the spec's own rules: they're well formed,
 * and they allow the offer they were built around. A mandate that would stop the offer the folder
 * publishes is a problem to put to the person first.
 */
export function sellerTermsFor(o: {
  selling: Selling
  signingKey: Address
  business: { businessId: string; account: Address }
  answers: SellerTermsAnswers
  now: bigint
}): { ok: true; terms: SellerMandateTerms } | ({ ok: false } & SellerTermsProblem) {
  const { selling, answers } = o
  const fixed = selling.offer
    ? limitsOf(selling.offer)
    : answers.unlisted
      ? { ...answers.unlisted, maxUnitsPerOrder: 1, maxFreeCancelWindow: 0n }
      : null
  if (!fixed) return { ok: false, problem: 'unlisted_unanswered' }
  // No person can approve a job's sale yet. The spec refuses a job offer priced where a person
  // would decide, and a job sold from no offer has no price to read, so any rule that hands a
  // sale to a person is refused the same way, as a mandate that could sell no job.
  if (!selling.offer && answers.approvalRule.kind !== 'never') {
    return {
      ok: false,
      problem: 'offer_refused',
      reason: 'seller_mandate.job_approval_unavailable',
    }
  }
  // A mandate lets its agent move only what the offer opens, and only what the person said.
  const open = openedBy(selling.offer)
  if (answers.negotiable === undefined && open.length > 0) {
    return { ok: false, problem: 'bargain_unanswered', open }
  }
  if (answers.negotiable?.some((term) => !open.includes(term))) {
    return { ok: false, problem: 'bargain_not_open', open }
  }
  if (answers.maxOutstanding < fixed.maxOrderValue) {
    return { ok: false, problem: 'outstanding_too_low', atLeast: fixed.maxOrderValue }
  }
  const line: SellingLimit = {
    category: selling.category,
    item: answers.item,
    minUnitPrice: answers.minUnitPrice,
    maxUnitsPerOrder: fixed.maxUnitsPerOrder,
    maxUnitsPerDay: fixed.maxUnitsPerDay,
  }
  const terms: SellerMandateTerms = {
    signingKey: o.signingKey.toLowerCase() as Address,
    currency: selling.currency,
    limits: [line],
    maxOrderValue: fixed.maxOrderValue,
    maxOutstanding: answers.maxOutstanding,
    maxDeliveryHorizon: answers.maxDeliveryHorizon,
    minLateCancellationBps: fixed.minLateCancellationBps,
    minNoShowBps: fixed.minNoShowBps,
    maxFreeCancelWindow: fixed.maxFreeCancelWindow,
    buyers: [...new Set(answers.buyers)].sort(),
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: answers.negotiable ?? NOT_NEGOTIABLE,
    approvalRule: answers.approvalRule,
    expiry: answers.expiry,
  }
  if (sellerMandateTermsProblem(terms) !== null) return { ok: false, problem: 'terms_invalid' }
  if (selling.offer) {
    // The mandate an administrator signs adds only which mandate it is and whose, so any stand in.
    const mandate = {
      ...terms,
      mandateId: `0x${'00'.repeat(31)}01` as Hex,
      businessId: o.business.businessId,
      account: o.business.account.toLowerCase() as Address,
      nonce: 1n,
      replaces: null,
    }
    const reason = sellerOfferProblem({
      mandate,
      version: selling.offer,
      signingKey: o.signingKey,
      revoked: false,
      now: o.now,
    })
    if (reason) return { ok: false, problem: 'offer_refused', reason }
  }
  return { ok: true, terms }
}

import { type Address, type Hex, isAddressEqual } from 'viem'
import { z } from 'zod'
import {
  BOOKING_ACCEPT_MARGIN,
  BOOKING_APPROVAL_LASTS,
  bookingHashShape,
  bookingShape,
  bookingTermsHold,
  humanApprovalFits,
} from './booking-approval.js'
import { canonicalJson } from './canonical.js'
import type { HumanApproval, Signed } from './eip712.js'
import { type QuotedBooking, quotedBookingJson } from './firm-quote.js'
import { firmQuoteAskProblem } from './firm-quote-ask.js'
import { sameHex } from './json-fields.js'
import { proposedVersion } from './negotiation.js'
import { termsPrice } from './price.js'
import { toTokenUnits } from './rail.js'
import type { ReasonCode } from './reasons.js'
import {
  offerVersionId,
  SERVICE_CATEGORY,
  serviceOfferTerms,
  soundOfferVersion,
} from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import type { SetupBuyer } from './setup-proposal.js'
import { enforceableTerms, termsHash } from './terms.js'
import type { Mandate, Terms } from './types.js'
import { termsJson, toWire } from './wire.js'

/**
 * The one booking a setup can approve beside its buyer's mandate. An agent whose person has no
 * business yet fixes the booking it wants before it asks, its commitment id, salt and exact terms,
 * so the person approves that booking and no other in the same review that creates the business.
 *
 * Three layers hold the agent to it, each to a different part. The setup's buyer's mandate names
 * that supplier alone, holds one commitment and the most held at once to the booking's reserve,
 * and hands every reserve to a person. The agent's key gets a one-time limit of exactly the reserve,
 * so the keychain lets it move that much once, ever, and money that comes back doesn't top it up.
 * And the setup page signs a `HumanApproval` for the booking's exact terms hash over the mandate's
 * hash, with the setup's id as its nonce, which Avow's reserve check takes once. The lock never
 * reads the `HumanApproval`, so the exact terms are held by the SDK and Avow's API, and the supplier
 * and the amount by the lock and the keychain as well.
 *
 * The field rides in the setup's terms and in what the person approved without a new version of
 * `SetupApproval`, as `categories` did: canonical JSON leaves out an absent field, so a setup with
 * no booking hashes byte for byte as before, and every reader is strict, so a server built before
 * the field refuses a setup that carries one.
 *
 * A booking can also carry a seller's firm quote for its exact terms, in `quote`, which rides the
 * same way inside the booking. A booking with no quote hashes byte for byte as one from before the
 * field, and a reader built before it refuses a booking that carries one, since every reader is
 * strict, so no reader approves a quoted booking while it drops the quote unread.
 */

/**
 * The booking a setup approves: the supplier and its payee, the mandate category, the commitment id
 * and salt the agent fixed, the exact version 2 terms and their hash, and the reserve they take. A
 * booking that relies on another commitment can't be checked before the business exists, so only
 * version 2 terms are taken. The supplier's agreement names the buyer's business and mandate, so it
 * comes once the setup has landed, and the booking carries none.
 */
export const setupBookingJson = z
  .strictObject({
    ...bookingShape,
    // Read as the spec's own terms type, whose lists are read-only, so terms built in code fit.
    terms: termsJson.transform((t): Terms => t),
    ...bookingHashShape,
    /**
     * The seller's firm quote for exactly these terms, with the listed offer version it's on, when
     * the agent asked the seller for one before it proposed the setup. Absent otherwise, and an
     * absent field leaves the booking hashing as before. `firmQuoteProblem` reads it against the
     * rest of the booking, every field of which the quote fixes.
     */
    quote: quotedBookingJson.optional(),
  })
  .refine(bookingTermsHold, 'terms that hash to their terms hash and take the reserve named')
export type SetupBooking = z.infer<typeof setupBookingJson>

/** Why a setup's booking can't be approved as it stands, with the words for it. */
export interface SetupBookingProblem {
  code: 'setup.terms_invalid' | 'setup.approval_mismatch'
  detail: string
}

/** When the booking's terms stop being approvable: `BOOKING_ACCEPT_MARGIN` before acceptance ends. */
export const setupBookingLapse = (b: Pick<SetupBooking, 'terms'>): bigint =>
  enforceableTerms(b.terms).acceptBy - BOOKING_ACCEPT_MARGIN

/**
 * Why a booking can't stand beside the mandates a setup proposes or approves at `now`, or null when
 * it can. A booking comes with a buyer's mandate and no seller's, names exactly the booking's
 * supplier and, where the mandate names categories, exactly its category. Both caps are the
 * booking's reserve, so the lock holds the agent to that amount, and the mandate lasts until the
 * booking's reserve is released, since the reserve check refuses a mandate that ends before. A price
 * limit the mandate holds is at least the booking's price, so nobody approves a booking the agent
 * could never fund, and it asks above no price, since it asks about every booking. The booking has to be approvable still, with time left for the supplier to
 * accept once it's funded.
 */
export function setupBookingProblem(
  booking: SetupBooking,
  t: { buyer: SetupBuyer | null; seller: unknown },
  now: bigint,
): SetupBookingProblem | null {
  const no = (detail: string): SetupBookingProblem => ({ code: 'setup.terms_invalid', detail })
  const b = t.buyer
  if (b === null) return no("A booking comes with a buyer's mandate")
  if (t.seller !== null) return no("A setup with a booking proposes no seller's mandate")
  if (b.suppliers.length !== 1 || b.suppliers[0] !== booking.supplier) {
    return no("The buyer's mandate names the booking's supplier alone")
  }
  if (
    b.categories !== undefined &&
    canonicalJson(b.categories) !== canonicalJson([booking.category])
  ) {
    return no("The buyer's mandate names the booking's category alone")
  }
  if (b.capPerCommitment !== booking.reserve || b.capOpenReserves !== booking.reserve) {
    return no(
      "The buyer's mandate holds one commitment and the most held at once to the booking's reserve",
    )
  }
  if (b.expiry < enforceableTerms(booking.terms).releaseDate) {
    return no("The buyer's mandate lasts until the booking's reserve is released")
  }
  if (b.priceLimit !== undefined && termsPrice(booking.terms) > b.priceLimit) {
    return no("The booking's price is within the buyer's mandate's price limit")
  }
  // Allowing one booking hands every later one to a person, so a price to ask above says nothing.
  if (b.approvalAbovePrice !== undefined) {
    return no('A setup with a booking names no price to ask above')
  }
  if (setupBookingLapse(booking) <= now) return no("The booking's terms can no longer be accepted")
  return null
}

/** Whether two bookings are the same booking, field for field, read in canonical form. */
export const sameSetupBooking = (a: SetupBooking | undefined, b: SetupBooking | undefined) =>
  (a === undefined) === (b === undefined) &&
  (a === undefined || canonicalJson(toWire(a)) === canonicalJson(toWire(b)))

/** The token the agent's key moves, and its decimals, as the mandate's payment limits name it. */
export interface SetupBookingToken {
  token: Address
  decimals: number
}

/**
 * Why the buyer's mandate a setup lands doesn't hold the agent to its one booking, or null when it
 * does. Beside the limits `mandateCarriesSetupBuyer` checks, the mandate hands every reserve to a
 * person, and the agent's key holds one payment limit, in the token, of exactly the booking's
 * reserve, once, with a period of 0, so the keychain lets it fund that one reserve and nothing more.
 * A reserve funded with any fee from the key would need more than the limit, so the booking is
 * funded only with Avow's relay paying the fee.
 */
export function setupBookingMandateProblem(
  m: Pick<Mandate, 'approvalRule' | 'paymentLimits'>,
  booking: SetupBooking,
  token: SetupBookingToken,
): string | null {
  if (m.approvalRule.kind !== 'always') return 'The mandate hands every reserve to a person'
  const [limit, ...more] = m.paymentLimits
  const once = toTokenUnits(booking.reserve, token.decimals)
  if (
    limit === undefined ||
    more.length > 0 ||
    !isAddressEqual(limit.token, token.token) ||
    limit.period !== 0n ||
    limit.amount !== once
  ) {
    return "The agent's key holds one limit of exactly the booking's reserve, once"
  }
  return null
}

/**
 * Whether a buyer's mandate is shaped as a setup that approves one booking lands it: a first
 * mandate, replacing none, that names one supplier, holds one figure as its most for one
 * commitment and its most held at once, hands every reserve to a person, and gives the agent's key
 * one limit that never refills. An agent with one funds the booking its setup approved
 * and no other. It reads the mandate alone, as `isSetupBudgetMandate` does. Read it on the first
 * mandate in a key's chain, the one the key was put on with, since a replacement never refills the
 * key.
 */
export function isSetupBookingMandate(
  m: Pick<
    Mandate,
    'approvalRule' | 'capOpenReserves' | 'capPerCommitment' | 'paymentLimits' | 'suppliers'
  > & { replaces?: unknown },
): boolean {
  const [limit, ...more] = m.paymentLimits
  return (
    m.replaces === undefined &&
    m.approvalRule.kind === 'always' &&
    m.suppliers.length === 1 &&
    m.capPerCommitment === m.capOpenReserves &&
    limit?.period === 0n &&
    more.length === 0
  )
}

/** What a setup's booking approval is built from: the setup, its booking and the mandate's hash. */
export interface SetupBookingSource {
  /** The setup's request id, 32 hex characters. */
  requestId: string
  booking: SetupBooking
  /** The hash of the buyer's mandate the setup lands, under the new business's lock. */
  mandateHash: Hex
}

/**
 * The expiry of a setup's booking approval signed at `approvedAt`: an hour on, or the booking's
 * lapse, whichever comes first.
 */
export function setupBookingApprovalExpiry(
  b: Pick<SetupBooking, 'terms'>,
  approvedAt: bigint,
): bigint {
  const window = approvedAt + BOOKING_APPROVAL_LASTS
  const lapse = setupBookingLapse(b)
  return lapse < window ? lapse : window
}

/**
 * The `HumanApproval` that approves a setup's one booking, which the setup page signs with the
 * business's passkey straight after the setup's own approval, and Avow rebuilds to check. It names
 * the setup's buyer's mandate, the booking's commitment, terms hash, supplier, payee and reserve,
 * and its nonce is the setup's request id, so it approves this setup's booking and nothing else.
 * It refuses an expiry past the booking's lapse.
 */
export function setupBookingApprovalOf(s: SetupBookingSource, expiry: bigint): HumanApproval {
  if (expiry > setupBookingLapse(s.booking)) {
    throw new RangeError("An approval can't outlast the booking's acceptance")
  }
  const b = s.booking
  return {
    mandateHash: s.mandateHash,
    commitmentId: b.commitmentId,
    termsHash: b.termsHash,
    supplier: b.supplier,
    payee: b.payee,
    amount: b.reserve,
    nonce: BigInt(`0x${s.requestId}`),
    expiry,
  }
}

/**
 * Why a `HumanApproval` isn't the one `setupBookingApprovalOf` builds for this setup, or doesn't
 * approve its booking at `now` as `humanApprovalFits` reads it, or null when it is and does. Avow
 * reads it when the setup page sends it, and again once it holds the agent's key. The signature is
 * its reader's to check.
 */
export function setupBookingApprovalProblem(
  m: HumanApproval,
  s: SetupBookingSource,
  now: bigint,
): SetupBookingProblem | null {
  const no = (detail: string): SetupBookingProblem => ({ code: 'setup.approval_mismatch', detail })
  let built: HumanApproval
  try {
    built = setupBookingApprovalOf(s, m.expiry)
  } catch {
    return no("The booking's approval outlasts the booking's acceptance")
  }
  if (canonicalJson(toWire(built)) !== canonicalJson(toWire(m))) {
    return no("The booking's approval names another booking, mandate or setup than this one")
  }
  if (!humanApprovalFits(m, built, now)) {
    return no("The booking's approval has expired, or lasts longer than an hour")
  }
  return null
}

/**
 * The signature a setup's booking approval travels with when the setup's approval binds it by its
 * digest: none, `0x`. The setup's one proof is its proof, so Avow serves the agent the
 * `HumanApproval` in its usual envelope with this signature, the agent sends that envelope back
 * unchanged in its reserve request's `humanApproval`, and Avow takes it only as exactly the
 * approval its record of the setup holds. It proves nothing by itself, so no reader takes it for
 * an account's signature.
 */
export const BOUND_SIGNATURE = '0x' as const satisfies Hex

/** Whether a setup's booking approval came bound by the setup's approval, with `BOUND_SIGNATURE`. */
export const isBoundBookingApproval = (h: Pick<Signed<HumanApproval>, 'signature'>): boolean =>
  sameHex(h.signature, BOUND_SIGNATURE)

/** Why a reserve asked with a setup's booking approval isn't that booking, as Avow refuses it. */
export type SetupBookingReserveProblem =
  | 'setup.booking_missing'
  | 'setup.booking_mismatch'
  | 'setup.booking_lapsed'

/**
 * Why a reserve asked with a `HumanApproval` whose nonce names a setup isn't the one booking that
 * setup approved, or null when it is. `kept` is what Avow kept when the setup landed: the booking
 * the person approved and the approval the page signed for it, both absent for a setup that
 * approved no booking. The approval asked with has to be exactly the kept one, signature and all,
 * so a bound one, kept and sent with `BOUND_SIGNATURE`, never stands for a signed one, nor a signed
 * one for it, and the reserve has to be exactly the booking: its commitment, terms hash, supplier, payee and
 * reserve, under the mandate the approval names. `now` is checked against the approval's expiry,
 * and a caller that reads its clock again later runs this again then. Whose agent and business
 * the setup was for are the caller's to compare, since only it holds the setup's record.
 */
export function setupBookingReserveProblem(
  kept: { booking: SetupBooking | undefined; approval: Signed<HumanApproval> | undefined },
  asked: {
    approval: Signed<HumanApproval>
    mandateHash: Hex
    commitmentId: Hex
    termsHash: Hex
    supplier: string
    payee: Address
    reserve: bigint
  },
  now: bigint,
): SetupBookingReserveProblem | null {
  const { booking, approval } = kept
  if (booking === undefined || approval === undefined) return 'setup.booking_missing'
  const m = asked.approval.message
  const sameApproval =
    asked.approval.chainId === approval.chainId &&
    sameHex(asked.approval.lock, approval.lock) &&
    sameHex(asked.approval.signature, approval.signature) &&
    canonicalJson(toWire(m)) === canonicalJson(toWire(approval.message))
  if (
    !sameApproval ||
    !sameHex(m.mandateHash, asked.mandateHash) ||
    !sameHex(booking.commitmentId, asked.commitmentId) ||
    !sameHex(booking.termsHash, asked.termsHash) ||
    booking.supplier !== asked.supplier ||
    !isAddressEqual(booking.payee, asked.payee) ||
    booking.reserve !== asked.reserve ||
    !sameHex(m.commitmentId, booking.commitmentId) ||
    !sameHex(m.termsHash, booking.termsHash) ||
    m.amount !== booking.reserve
  ) {
    return 'setup.booking_mismatch'
  }
  if (m.expiry <= now) return 'setup.booking_lapsed'
  return null
}

/**
 * Why a booking's firm quote isn't the seller's quote for exactly this booking, for `buyerKey`, at
 * `now`, or null when it is. The quote is the one field of a setup's booking that may come from
 * someone other than the agent, and every other field has to be what the quote fixes:
 *
 * - the quote is on the listed offer version the booking carries beside it, from the booking's
 *   supplier, for the agent's own key, under the booking's commitment id, salt and terms hash, as a
 *   service;
 * - its price, units and lead time are ones the offer lets a buyer agree to, as
 *   `firmQuoteAskProblem` reads an ask's, refused with its `terms.not_negotiable` or
 *   `quantity.out_of_range`;
 * - the booking's terms are exactly the ones the offer builds at the quote's price, units, lead time
 *   and moment, under the booking's own arbiter and day-90 share, which hash to the quote's terms
 *   hash under its salt;
 * - and the quote stands at `now`, was built no later than the clock allows, and stops standing no
 *   later than the booking stops being approvable, so a quote that passes when the person approves
 *   still stands while the booking can be funded.
 *
 * It reads no signature, which `firmQuoteSignatureProblem` checks, and nothing only Avow holds:
 * whether the signing key is the one registered for the seller and not revoked, whether the named
 * seller's mandate is the seller's newest, and whether the arbiter is the deployment's. A booking
 * with no quote has nothing to read, and passes.
 */
export function firmQuoteProblem(
  booking: SetupBooking,
  at: { buyerKey: Address; now: bigint },
): ReasonCode | null {
  const carried: QuotedBooking | undefined = booking.quote
  if (carried === undefined) return null
  const { offer } = carried
  const q = carried.signed.message
  if (soundOfferVersion(offer) === null) return 'firm_quote.mismatch'
  let baseId: Hex
  try {
    baseId = offerVersionId(offer)
  } catch {
    return 'firm_quote.mismatch'
  }
  if (
    !sameHex(baseId, q.baseOffer) ||
    offer.supplier !== q.seller ||
    booking.supplier !== q.seller ||
    !isAddressEqual(q.buyerKey, at.buyerKey) ||
    !sameHex(q.commitmentId, booking.commitmentId) ||
    !sameHex(q.salt, booking.salt) ||
    !sameHex(q.termsHash, booking.termsHash) ||
    booking.category !== SERVICE_CATEGORY
  ) {
    return 'firm_quote.mismatch'
  }
  // The quote's terms are held to the offer by the same rule an ask's are.
  const unfit = firmQuoteAskProblem(offer, q)
  if (unfit) return unfit
  let built: Terms
  try {
    built = serviceOfferTerms(proposedVersion(offer, q), q.quantity, q.builtAt, {
      arbiter: booking.terms.resolution.arbiter,
      day90SupplierShareBps: booking.terms.resolution.day90SupplierShareBps,
    })
  } catch {
    return 'terms.template_invalid'
  }
  if (
    canonicalJson(toWire(built)) !== canonicalJson(toWire(booking.terms)) ||
    !sameHex(termsHash(built, q.salt), q.termsHash)
  ) {
    return 'firm_quote.mismatch'
  }
  if (q.builtAt > at.now + SERVICE_ORDER_CLOCK_SKEW || q.expiry <= q.builtAt) {
    return 'firm_quote.mismatch'
  }
  if (q.expiry <= at.now || q.expiry > setupBookingLapse(booking)) return 'firm_quote.expired'
  return null
}

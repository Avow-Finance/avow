import { type Hex, isAddressEqual } from 'viem'
import { z } from 'zod'
import { isChainedTerms } from './dependencies.js'
import type { HumanApproval } from './eip712.js'
import { BUSINESS_ID } from './fields.js'
import { address, bytes32, u64, u256 } from './json-fields.js'
import {
  chainedTermsShapeProblem,
  enforceableTerms,
  termsHash,
  termsShapeProblem,
} from './terms.js'
import type { ChainedTerms, Terms } from './types.js'
import { chainedTermsJson, termsJson } from './wire.js'

/**
 * One booking an administrator approves in person. The mandate's approval rule hands a reserve to
 * a person only once the booking is within every limit of the mandate, and an agent then asks for
 * a `booking` approval request carrying these terms. The business account approves it by signing
 * the `HumanApproval` that `bookingApprovalOf` builds, which Avow's API takes once, for exactly
 * this reserve, and only while the booking is still within every limit. It lifts none of them.
 */

/**
 * What a person is told an approval of one booking does, word for word wherever it's signed, so the
 * agent's card, its chat answer and the console's signing page all say the same.
 */
export const BOOKING_APPROVAL_WORDS =
  "This approves this one booking only. It changes none of your agent's limits and approves nothing else."

/** How long an approval of one booking lasts at most, in seconds from when it was signed. */
export const BOOKING_APPROVAL_LASTS = 3_600n

/**
 * How long before a booking's acceptance deadline the administrator's approval of it lapses, in
 * seconds, so the agent still has time to fund the reserve and the supplier to accept it on the
 * lock once the person has approved.
 */
export const BOOKING_ACCEPT_MARGIN = 300n

/** Whether a booking's terms hash to the terms hash it names, and take the reserve it names. */
function bookingTermsHold(b: {
  terms: Terms | ChainedTerms
  salt: Hex
  termsHash: Hex
  reserve: bigint
}): boolean {
  const shape = isChainedTerms(b.terms)
    ? chainedTermsShapeProblem(b.terms)
    : termsShapeProblem(b.terms)
  if (shape) return false
  try {
    return (
      termsHash(b.terms, b.salt).toLowerCase() === b.termsHash.toLowerCase() &&
      enforceableTerms(b.terms).reserve === b.reserve
    )
  } catch {
    return false
  }
}

/**
 * The one booking an agent asks a person to approve, as the agent and the supplier agreed it: the
 * supplier and its payee, the mandate category, the commitment id and salt the agent fixed, the
 * exact terms and their terms hash, the reserve they take, and when the supplier's agreement to
 * them expires. Approving it approves that reserve once and widens no limit.
 */
export const bookingTermsJson = z
  .strictObject({
    supplier: z.string().regex(BUSINESS_ID),
    payee: address,
    category: z.string().min(1).max(200),
    commitmentId: bytes32,
    salt: bytes32,
    // Read as the spec's own terms types, whose lists are read-only, so terms built in code fit.
    terms: z.union([termsJson, chainedTermsJson]).transform((t): Terms | ChainedTerms => t),
    termsHash: bytes32,
    reserve: u256.refine((r) => r > 0n, 'a reserve above zero'),
    agreementExpiry: u64,
  })
  .refine(bookingTermsHold, 'terms that hash to their terms hash and take the reserve named')
export type BookingTerms = z.infer<typeof bookingTermsJson>

/** What of a booking request its approval is built from. */
export interface BookingApprovalSource {
  id: string
  terms: BookingTerms
  basis: { mandate: Hex }
}

/**
 * When a person's approval of a booking lapses at the latest: when the supplier's agreement to the
 * terms expires, or `BOOKING_ACCEPT_MARGIN` before the terms' acceptance deadline, whichever comes
 * first, so the agent can still fund it and the supplier still accept it on the lock.
 */
export function bookingApprovalLapse(t: BookingTerms): bigint {
  const beforeAccept = enforceableTerms(t.terms).acceptBy - BOOKING_ACCEPT_MARGIN
  return t.agreementExpiry < beforeAccept ? t.agreementExpiry : beforeAccept
}

/**
 * The expiry of an approval of this booking signed at `approvedAt`: an hour on, or the booking's
 * lapse, whichever comes first. Whoever checks an approval holds its expiry to this at its own
 * clock.
 */
export function bookingApprovalExpiry(
  request: Pick<BookingApprovalSource, 'terms'>,
  approvedAt: bigint,
): bigint {
  const window = approvedAt + BOOKING_APPROVAL_LASTS
  const lapse = bookingApprovalLapse(request.terms)
  return lapse < window ? lapse : window
}

/**
 * The `HumanApproval` that approves this one booking, which the business account signs and Avow's
 * API, the console and the SDK all build the same way. It names the mandate the booking was checked
 * under, the commitment, its terms hash, the supplier and payee, and the reserve, and its nonce is
 * the request's id, so it approves this request's booking and nothing else. It refuses an expiry
 * past the booking's lapse. It widens no limit: Avow's API approves a reserve with it only once the
 * booking is within every limit of the mandate, and the lock and the keychain still hold their own.
 */
export function bookingApprovalOf(request: BookingApprovalSource, expiry: bigint): HumanApproval {
  if (expiry > bookingApprovalLapse(request.terms)) {
    throw new RangeError("An approval can't outlast the booking's agreement or its acceptance")
  }
  const t = request.terms
  return {
    mandateHash: request.basis.mandate,
    commitmentId: t.commitmentId,
    termsHash: t.termsHash,
    supplier: t.supplier,
    payee: t.payee,
    amount: t.reserve,
    nonce: BigInt(`0x${request.id}`),
    expiry,
  }
}

/** The booking a `HumanApproval` has to name, as whoever holds the booking reads it. */
export type ApprovedBooking = Omit<HumanApproval, 'nonce' | 'expiry'>

/**
 * Whether a `HumanApproval` names exactly this booking: the mandate, the commitment, its terms
 * hash, the supplier, the payee and the reserve. Avow's reserve check and the agent's SDK both read
 * an approval with this, and neither takes one that names anything else.
 */
export function humanApprovalFits(m: HumanApproval, b: ApprovedBooking): boolean {
  return (
    m.mandateHash.toLowerCase() === b.mandateHash.toLowerCase() &&
    m.commitmentId.toLowerCase() === b.commitmentId.toLowerCase() &&
    m.termsHash.toLowerCase() === b.termsHash.toLowerCase() &&
    m.supplier === b.supplier &&
    isAddressEqual(m.payee, b.payee) &&
    m.amount === b.amount
  )
}

/** Whether a `HumanApproval` is exactly the one `bookingApprovalOf` builds for this request. */
export function carriesBookingApproval(request: BookingApprovalSource, m: HumanApproval): boolean {
  let built: HumanApproval
  try {
    built = bookingApprovalOf(request, m.expiry)
  } catch {
    return false
  }
  return humanApprovalFits(m, built) && built.nonce === m.nonce
}

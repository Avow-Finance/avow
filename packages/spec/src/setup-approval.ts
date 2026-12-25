import { type Address, type Hex, hashTypedData, isAddressEqual, keccak256, zeroHash } from 'viem'
import { z } from 'zod'
import {
  type ApprovalRequest,
  approvalBasisHash,
  approvalTermsHash,
  isApprovalRequestId,
  signedHumanApprovalJson,
} from './approval-request.js'
import { HELD_BUSINESS_NAME_MAX } from './business-name.js'
import {
  type AvowDomain,
  checkEnvelope,
  digestOf,
  domain,
  type HumanApproval,
  humanApprovalTypedData,
  mandateVersion,
  type Signed,
} from './eip712.js'
import { COUNTRY_CODE } from './fields.js'
import { address, bytes32, hexBytes, sameHex, u64 } from './json-fields.js'
import type { AuthorizedMandate } from './mandate-proof.js'
import { rootProofJson } from './root-proof.js'
import {
  type SellerMandate,
  sellerMandateJson,
  sellerMandateProblem,
  sellerMandateVersion,
} from './seller-mandate.js'
import { type SetupBookingProblem, setupBookingApprovalProblem } from './setup-booking.js'
import type { SetupBuyer } from './setup-proposal.js'
import {
  type SetupApproved,
  type SetupCeilings,
  type SetupProblem,
  setupApprovedHash,
  setupApprovedJson,
  setupApprovedProblem,
} from './setup-request.js'
import type { Mandate } from './types.js'
import { MESSAGE_VERSIONS, SETUP_APPROVAL_BOOKING_VERSION } from './version.js'
import { humanApprovalJson, mandateJson, type Parsed } from './wire.js'

/**
 * The account's approval of a setup. The person's root key signs one `SetupApproval`, under the
 * new business's lock, and it binds everything the approval does at once: the request and the
 * agent's key, the account and the business's name and country, the proposal the card showed, the
 * state it was asked against, the limits as the person left them, the exact mandates that carry
 * them out, Avow's one-time challenge, and the console session the same touch signs the person
 * into. So what's shown is what's signed, the approval binds one agent key, and once signed neither
 * the page nor Avow can change any of it.
 *
 * Its proof is a `RootProof`: the root key's signature over the digest, or the one transaction the
 * root key signed that puts the agent's key on the account with the mandate's hash as its witness,
 * approves the suppliers on the lock and carries this digest in its digest call.
 *
 * An approval of a setup that approves one booking can also bind that booking's `HumanApproval`, by
 * its digest in `bookingApproval`, so one touch approves both. It then signs at
 * `SETUP_APPROVAL_BOOKING_VERSION` with the field last, and an approval without it signs at
 * version 1 exactly as before, its booking's approval signed on its own.
 */

export const SETUP_APPROVAL_TYPES = {
  SetupApproval: [
    { name: 'requestId', type: 'bytes16' },
    { name: 'agentKey', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'legalName', type: 'string' },
    { name: 'country', type: 'string' },
    { name: 'proposal', type: 'bytes32' },
    { name: 'basis', type: 'bytes32' },
    { name: 'approved', type: 'bytes32' },
    { name: 'buyerMandate', type: 'bytes32' },
    { name: 'sellerMandate', type: 'bytes32' },
    { name: 'challenge', type: 'bytes32' },
    { name: 'session', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/** The types of an approval that binds its booking's approval: the same fields, then its digest. */
export const SETUP_APPROVAL_BOOKING_TYPES = {
  SetupApproval: [
    ...SETUP_APPROVAL_TYPES.SetupApproval,
    { name: 'bookingApproval', type: 'bytes32' },
  ],
} as const

/** What the account's root key signs to approve a setup. */
export interface SetupApproval {
  /** The setup's request id, as `0x` and its 32 hex characters. */
  requestId: Hex
  agentKey: Address
  account: Address
  legalName: string
  country: string
  /**
   * The request's `approvalTermsHash`: its kind, reason, and the terms and reasons proposed, with
   * the person's ask a want proposed it for, so a page that shows the ask shows what's signed.
   */
  proposal: Hex
  /** The request's `approvalBasisHash`. */
  basis: Hex
  /** `setupApprovedHash` of the limits the person approved. */
  approved: Hex
  /** The hash of the buyer's mandate under the lock, or the zero hash when none was approved. */
  buyerMandate: Hex
  /** The hash of the seller's mandate under the lock, or the zero hash when none was approved. */
  sellerMandate: Hex
  /** The challenge Avow issued for this setup, which it takes once. */
  challenge: Hex
  /** The digest of the console session the approval starts, which the console's reads present. */
  session: Hex
  /** Unix seconds after which Avow won't take it. */
  expiry: bigint
  /**
   * The digest of the `HumanApproval` for the setup's one booking, as `setupBookingApprovalDigest`
   * gives it under the new business's lock, when this approval approves that booking in the same
   * touch. Absent for a setup with no booking, and for one whose booking's approval is signed on
   * its own. It names the one booking approved by its own commitment id, terms hash, supplier,
   * payee and reserve, and nothing about how many the agent offered, so a setup that offers
   * several bookings for the person to pick from binds the picked one the same way.
   */
  bookingApproval?: Hex
}

/**
 * Whether a hash can name a booking's approval in a setup's approval: a digest in lower case, and
 * never the zero hash, which would bind an approval nobody built. The reader of an approval and
 * its typed data both hold `bookingApproval` to this.
 */
export const isBookingApprovalDigest = (h: string): h is Hex =>
  /^0x[0-9a-f]{64}$/.test(h) && h !== zeroHash

/**
 * A setup's approval as it's read at the boundary, given as the spec's `SetupApproval`. The reader
 * leaves `bookingApproval` out when it's absent, rather than set to undefined, so a parsed approval
 * goes straight to `setupApprovalDigest` and `setupApprovalProblem` under exact optional fields,
 * and no reader needs a copy of its own to fix the type.
 */
export const setupApprovalJson = z
  .strictObject({
    requestId: z
      .string()
      .regex(/^0x[0-9a-f]{32}$/)
      .transform((v) => v as Hex),
    agentKey: address,
    account: address,
    legalName: z.string().min(1).max(HELD_BUSINESS_NAME_MAX),
    country: z.string().regex(COUNTRY_CODE),
    proposal: bytes32,
    basis: bytes32,
    approved: bytes32,
    buyerMandate: bytes32,
    sellerMandate: bytes32,
    challenge: bytes32,
    session: bytes32,
    expiry: u64,
    bookingApproval: bytes32
      .refine(isBookingApprovalDigest, "a booking's approval is named by its digest")
      .optional(),
  })
  .transform(
    ({ bookingApproval, ...fields }): SetupApproval =>
      bookingApproval === undefined ? fields : { ...fields, bookingApproval },
  )

/**
 * The typed data of a setup's approval, under the new business's lock. One that binds no booking's
 * approval signs at version 1 under `SETUP_APPROVAL_TYPES`, exactly as before, and one that binds
 * it at `SETUP_APPROVAL_BOOKING_VERSION` with `bookingApproval` as its last field, which
 * `isBookingApprovalDigest` has to pass.
 */
export function setupApprovalTypedData(a: SetupApproval, d: AvowDomain) {
  const { bookingApproval, ...fields } = a
  if (bookingApproval === undefined) {
    return {
      domain: domain(d, MESSAGE_VERSIONS.SetupApproval),
      types: SETUP_APPROVAL_TYPES,
      primaryType: 'SetupApproval' as const,
      message: fields,
    }
  }
  if (!isBookingApprovalDigest(bookingApproval)) {
    throw new RangeError("An approval binds a booking's approval by its digest, in lower case")
  }
  return {
    domain: domain(d, SETUP_APPROVAL_BOOKING_VERSION),
    types: SETUP_APPROVAL_BOOKING_TYPES,
    primaryType: 'SetupApproval' as const,
    message: { ...fields, bookingApproval },
  }
}

/** A setup's approval's typed data, under either table. */
export type SetupApprovalTypedData = ReturnType<typeof setupApprovalTypedData>

/** The digest a setup's proof has to say, `digestOf` its typed data under either table. */
export const setupApprovalDigest = (a: SetupApproval, d: AvowDomain): Hex =>
  digestOf(setupApprovalTypedData(a, d))

/**
 * The digest of the `HumanApproval` for a setup's one booking under the new business's lock, which
 * an approval that binds it names in `bookingApproval`. It's the digest a signature over that
 * approval would sign, so the one proof of the setup's approval proves it as well.
 */
export const setupBookingApprovalDigest = (m: HumanApproval, d: AvowDomain): Hex =>
  hashTypedData(humanApprovalTypedData(m, d))

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The buyer's mandate a setup carries, as the enrollment the agent will send: a first mandate the
 * account authorized in the transaction that put the agent's key on with the mandate's hash as its
 * witness, and that transaction. A signed mandate is refused, since it shows no key on the chain,
 * and a setup is active only once its key is. The envelope's version is the one the mandate signs
 * at. Whoever reads it checks its chain and lock.
 */
export const setupBuyerMandateJson = z
  .strictObject({
    mandate: z.strictObject({
      type: z.literal('Mandate'),
      schemaVersion: z.string(),
      chainId: z.number().int().positive(),
      lock: address,
      message: mandateJson,
      authorizedIn: bytes32,
    }),
    keyAuthorizedIn: bytes32,
  })
  .refine((b) => same(b.mandate.authorizedIn, b.keyAuthorizedIn), 'the transaction the key went on')
  .refine((b) => b.mandate.message.replaces === undefined, 'a first mandate')
  .refine(
    (b) => b.mandate.schemaVersion === mandateVersion(b.mandate.message),
    'the version the mandate signs at',
  )
  .transform(({ mandate, keyAuthorizedIn }) => {
    const { replaces: _none, ...message } = mandate.message
    return {
      mandate: { ...mandate, message } as AuthorizedMandate,
      keyAuthorizedIn: keyAuthorizedIn as Hex,
    }
  })

/**
 * The seller's mandate a setup carries, signed by the account, since every reader of a seller's
 * mandate checks the account signed it. It's well formed and its envelope's version is the one it
 * signs at. Whoever reads it checks its chain, lock and signature.
 */
export const setupSellerMandateJson = z
  .strictObject({
    type: z.literal('SellerMandate'),
    schemaVersion: z.string(),
    chainId: z.number().int().positive(),
    lock: address,
    message: sellerMandateJson,
    signature: hexBytes,
  })
  .refine((m) => sellerMandateProblem(m.message) === null, "a well-formed seller's mandate")
  .refine(
    (m) => m.schemaVersion === sellerMandateVersion(m.message),
    'the version the mandate signs at',
  )
  .transform((m) => m as Signed<SellerMandate>)

/** What every completion carries, whichever way it proves a booking's approval. */
const completionFields = {
  approval: setupApprovalJson,
  proof: rootProofJson,
  approved: setupApprovedJson,
  buyer: setupBuyerMandateJson.nullable(),
  seller: setupSellerMandateJson.nullable(),
}

/**
 * How a completion proves its booking's approval: signed on its own as `booking`, or, when the
 * setup's approval binds it by its digest, as `boundBooking`, which the one proof of that approval
 * proves, so it carries no signature of its own. A completion carries one or the other or, with no
 * booking, neither, and the type has no place for both.
 */
export type SetupBookingProof =
  | { booking?: Signed<HumanApproval>; boundBooking?: never }
  | { boundBooking: HumanApproval; booking?: never }

/**
 * A completion that proves its booking's approval with a signature of its own, or has no booking.
 * It reads and hashes as completions did before an approval could bind one.
 */
const signedCompletionJson = z.strictObject({
  ...completionFields,
  booking: signedHumanApprovalJson.transform((h) => h as Signed<HumanApproval>).optional(),
})

/** A completion whose setup's approval binds the booking's approval. */
const boundCompletionJson = z.strictObject({
  ...completionFields,
  boundBooking: humanApprovalJson.transform((h) => h as HumanApproval),
})

/**
 * What the setup page sends Avow once the person approves: the approval, its proof, the limits
 * the person approved, the mandates that carry them out and, for a setup that approves one
 * booking, the proof of that booking's approval, each read here at the boundary.
 */
export type SetupCompletion = z.infer<typeof signedCompletionJson> & SetupBookingProof

/** The fields a completion reads itself, which no extra field may name. */
const COMPLETION_KEYS = [...Object.keys(completionFields), 'booking', 'boundBooking'] as const
type CompletionKey = keyof typeof completionFields | 'booking' | 'boundBooking'

/**
 * A reader of a completion with `extra` fields beside it, such as the console session a server
 * reads with one, built from the same two shapes so no reader copies them. Each shape stays
 * strict, so a body that carries both a signed and a bound booking approval is refused. An extra
 * field may not name one of the completion's own, which would replace that field's check, so the
 * type has no place for one and a caller that casts its way past the type is refused at run time.
 */
export function setupCompletionJsonWith<E extends z.ZodRawShape & { [K in CompletionKey]?: never }>(
  extra: E,
) {
  const named = Object.keys(extra).filter((k) => (COMPLETION_KEYS as readonly string[]).includes(k))
  if (named.length > 0) {
    throw new RangeError(`An extra field can't name the completion's own: ${named.join(', ')}`)
  }
  return z
    .union([signedCompletionJson.extend(extra), boundCompletionJson.extend(extra)])
    .transform((c) => c as unknown as SetupCompletion & z.output<z.ZodObject<E>>)
}

/** A completion, read at the boundary. */
export const setupCompletionJson = setupCompletionJsonWith({})

/**
 * The buyer's mandate a completion carries once `transaction` put the agent's key on: the mandate
 * authorized in that transaction, and the transaction the key went on in, both by its hash. A setup
 * page builds it when it posts an approval, and Avow when a fresh transaction replaces a lapsed one,
 * and the two compare as canonical JSON, so both build it here.
 */
export function setupBuyerIn(
  mandate: Omit<AuthorizedMandate, 'authorizedIn'>,
  transaction: Hex,
): NonNullable<SetupCompletion['buyer']> {
  const hash = keccak256(transaction)
  return { mandate: { ...mandate, authorizedIn: hash }, keyAuthorizedIn: hash }
}

/**
 * What Avow answers when a setup's agent reads its booking's approval: the `HumanApproval` once the
 * setup is active and approved a booking, or null. The setup page's own signature comes in its
 * envelope as usual. One the setup's approval bound by its digest comes in the same envelope with
 * `BOUND_SIGNATURE`, an empty signature, since the setup's one proof proves it, and the agent sends
 * it back exactly as served, which Avow's reserve check takes against its own record of the setup.
 * Where the person's passkey funded the reserve itself, the answer names that transaction in
 * `fundedIn`, and the approval beside it has nothing left to approve.
 */
export const setupBookingAnswerJson = z.strictObject({
  booking: signedHumanApprovalJson.transform((h) => h as Signed<HumanApproval>).nullable(),
  /**
   * The transaction the person's passkey funded the booking's reserve in, when it did. The agent
   * then sends no order and asks for no reserve, and reads the commitment from the lock. Avow
   * serves it only to a read that carries `SETUP_PASSKEY_FUNDS_HEADER`, since a reader from before
   * it refuses a field it doesn't know. It's Avow's word and proves nothing by itself.
   */
  fundedIn: bytes32.optional(),
})
export type SetupBookingAnswer = z.infer<typeof setupBookingAnswerJson>

export function parseSetupCompletion(json: unknown): Parsed<SetupCompletion> {
  const parsed = setupCompletionJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** A request to set a business up. */
export type SetupRequest = ApprovalRequest & { kind: 'setup' }

/**
 * Why an approval doesn't approve this setup as the person saw it, or null when it does. It names
 * this request, its agent's key, the proposal and basis it holds, and limits that carry out what
 * was proposed by `setupApprovedProblem`. The business's name and country are the approved ones,
 * and a mandate's hash is there exactly when its mandate was approved. The proof, the mandates
 * themselves and the challenge are each their reader's to check against what this names.
 */
export function setupApprovalProblem(
  request: SetupRequest,
  a: SetupApproval,
  approved: SetupApproved,
  c: { now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.approval_mismatch', detail })
  if (a.requestId.toLowerCase() !== `0x${request.id}`) return no('It approves another request')
  if (!isAddressEqual(a.agentKey, request.agentKey)) return no("It names another agent's key")
  if (a.proposal.toLowerCase() !== approvalTermsHash(request).toLowerCase()) {
    return no('It approves another proposal than the one the request holds')
  }
  if (a.basis.toLowerCase() !== approvalBasisHash(request).toLowerCase()) {
    return no('It was approved against another basis')
  }
  if (a.approved.toLowerCase() !== setupApprovedHash(approved).toLowerCase()) {
    return no('It names other limits than the ones sent')
  }
  if (a.legalName !== approved.business.legalName || a.country !== approved.business.country) {
    return no("It names another business's name or country than the one approved")
  }
  if ((a.buyerMandate === zeroHash) !== (approved.buyer === null)) {
    return no("It names a buyer's mandate exactly when one is approved")
  }
  if ((a.sellerMandate === zeroHash) !== (approved.seller === null)) {
    return no("It names a seller's mandate exactly when one is approved")
  }
  if (a.bookingApproval !== undefined && approved.booking === undefined) {
    return no("It binds a booking's approval only when it approves a booking")
  }
  if (a.session === zeroHash) return no('It starts a console session')
  // The account is the business's root key, which is never the agent's key or its signing key.
  if (isAddressEqual(a.account, request.agentKey)) return no("The account is the agent's own key")
  if (approved.seller && isAddressEqual(a.account, approved.seller.signingKey)) {
    return no("The account is the seller's signing key")
  }
  return setupApprovedProblem(request.terms, approved, {
    agentKey: request.agentKey,
    now: c.now,
    ceilings: c.ceilings,
  })
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x))

/**
 * The approval rule a setup's buyer's mandate takes from the person's choice for its booking: every
 * reserve to a person when they allowed the booking once, or with an approval from before choices,
 * none when they chose a budget, and the page's own choice for a setup with no booking.
 */
export function setupApprovalRuleKind(
  approved: Pick<SetupApproved, 'booking' | 'allowed'>,
): 'always' | 'never' | null {
  if (approved.booking === undefined) return null
  return approved.allowed?.kind === 'budget' ? 'never' : 'always'
}

/**
 * Whether a buyer's mandate carries out the buyer's limits a person approved in a setup: a first
 * mandate, replacing none, with exactly the approved suppliers, the most per commitment and held
 * at once, the limit over a period or none, and the end date, exactly the approved categories
 * when the person approved any, exactly the approved price limit when they approved one, and the
 * approval rule `setupApprovalRuleKind` takes from their choice for a booking. Its other fields are
 * the page's, and its card shows each, since the approval names the mandate's own hash beside these
 * limits.
 */
export function mandateCarriesSetupBuyer(
  m: Mandate,
  b: SetupBuyer,
  approved: Pick<SetupApproved, 'booking' | 'allowed'>,
): boolean {
  const rule = setupApprovalRuleKind(approved)
  if ('replaces' in m && m.replaces !== undefined) return false
  const period = m.pricePeriodLimit ?? null
  const periodFits =
    period === null
      ? b.pricePeriodLimit === null
      : b.pricePeriodLimit !== null &&
        period.amount === b.pricePeriodLimit.amount &&
        period.period === b.pricePeriodLimit.period
  return (
    sameSet(m.suppliers, b.suppliers) &&
    m.capPerCommitment === b.capPerCommitment &&
    m.capOpenReserves === b.capOpenReserves &&
    m.expiry === b.expiry &&
    periodFits &&
    (b.categories === undefined || sameSet(m.categories, b.categories)) &&
    (b.priceLimit === undefined || m.priceCapPerCommitment === b.priceLimit) &&
    (rule === null || m.approvalRule.kind === rule)
  )
}

/**
 * The hash of the console link that opens one setup. It names the request by its id and grants
 * nothing, since whoever opens it still makes a passkey and signs, and a setup lapses within
 * `SETUP_LIFETIME`.
 */
export function setupHash(id: string): string {
  if (!isApprovalRequestId(id)) throw new RangeError(`${id} isn't a request id`)
  return `#setup-${id}`
}

/** The setup a console link's hash names, or null when it names none. */
export function setupIdOf(hash: string): string | null {
  const id = hash.startsWith('#setup-') ? hash.slice('#setup-'.length) : ''
  return isApprovalRequestId(id) ? id : null
}

/**
 * Why a completion's booking approval doesn't approve the booking its setup approved, at `now`,
 * under the new business's lock, or null when it does. It's there exactly when the person approved
 * a booking, it's a `HumanApproval` under this chain and lock, and it's the one
 * `setupBookingApprovalOf` builds for this setup over the buyer's mandate the approval names, as
 * `setupBookingApprovalProblem` reads it. The account's signature over it is its reader's to check,
 * on the chain. When the setup's approval binds it by `bookingApproval`, it comes unsigned as
 * `boundBooking`, its digest has to be the one bound, and the setup's own proof is its proof.
 */
export function setupCompletionBookingProblem(
  c: Pick<SetupCompletion, 'approval' | 'approved'> & SetupBookingProof,
  at: { requestId: string; domain: AvowDomain; now: bigint },
): SetupBookingProblem | null {
  const no = (detail: string): SetupBookingProblem => ({ code: 'setup.approval_mismatch', detail })
  const booking = c.approved.booking
  const bound = c.approval.bookingApproval
  if (bound !== undefined) {
    if (booking === undefined || c.boundBooking === undefined || c.booking !== undefined) {
      return no("An approval that binds a booking's approval comes with the booking and it alone")
    }
    if (!sameHex(setupBookingApprovalDigest(c.boundBooking, at.domain), bound)) {
      return no("The approval binds another booking's approval than the one carried")
    }
    return setupBookingApprovalProblem(
      c.boundBooking,
      { requestId: at.requestId, booking, mandateHash: c.approval.buyerMandate },
      at.now,
    )
  }
  if (c.boundBooking !== undefined) {
    return no("A booking's approval is bound only by an approval that names it")
  }
  if (booking === undefined || c.booking === undefined) {
    return booking === c.booking ? null : no("A booking's approval comes exactly with a booking")
  }
  const envelope = checkEnvelope(c.booking, {
    type: 'HumanApproval',
    chainId: at.domain.chainId,
    lock: at.domain.verifyingContract,
  })
  if (envelope) return no("The booking's approval isn't for this business's lock")
  return setupBookingApprovalProblem(
    c.booking.message,
    { requestId: at.requestId, booking, mandateHash: c.approval.buyerMandate },
    at.now,
  )
}

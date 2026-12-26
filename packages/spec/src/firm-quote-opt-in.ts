import { type Address, type Hex, hashTypedData, isAddressEqual } from 'viem'
import { z } from 'zod'
import {
  type AvowDomain,
  checkEnvelope,
  domain,
  isSignedBy,
  type SignatureCheck,
  type Signed,
} from './eip712.js'
import { address, businessIdJson, hexBytes, u64 } from './json-fields.js'
import type { ReasonCode } from './reasons.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import { MESSAGE_VERSIONS } from './version.js'

/**
 * A selling agent's word on whether it answers firm quote asks: from buying agents whose person has
 * no business yet, and from a business whose person has one booking to approve while the seller
 * holds its price. One opt-in covers both. Its signing key signs it under its business's own lock, naming the business,
 * the key and the moment it signed, and whoever routes asks keeps the newest one it was sent for
 * that business and key. An answer shows roughly where the seller's floor sits to anyone who asks,
 * so nothing routes an ask to a seller until it has signed one of these that says it answers.
 *
 * A seller withdraws by signing a later one that says it doesn't. One signed earlier than the one
 * kept changes nothing, so an old opt-in sent again can never turn answering back on. It names the
 * signing key, so it holds only while that key is the one registered for the business and isn't
 * revoked. It grants nothing to anyone and changes no limit of the seller's mandate.
 */
export interface FirmQuoteOptIn {
  /** The selling business. */
  businessId: string
  /** The seller's signing key, which signs this and signs every firm quote. */
  signingKey: Address
  /** Whether the seller answers firm quote asks. */
  answers: boolean
  /** When the signing key signed this, in unix seconds. */
  signedAt: bigint
}

export const FIRM_QUOTE_OPT_IN_TYPES = {
  FirmQuoteOptIn: [
    { name: 'businessId', type: 'string' },
    { name: 'signingKey', type: 'address' },
    { name: 'answers', type: 'bool' },
    { name: 'signedAt', type: 'uint64' },
  ],
} as const

/** An opt-in's typed data, under the selling business's own lock. */
export const firmQuoteOptInTypedData = (o: FirmQuoteOptIn, d: AvowDomain) => ({
  domain: domain(d, MESSAGE_VERSIONS.FirmQuoteOptIn),
  types: FIRM_QUOTE_OPT_IN_TYPES,
  primaryType: 'FirmQuoteOptIn' as const,
  message: {
    businessId: o.businessId,
    signingKey: o.signingKey,
    answers: o.answers,
    signedAt: o.signedAt,
  },
})

/** The digest the seller's signing key signs. */
export const firmQuoteOptInDigest = (o: FirmQuoteOptIn, d: AvowDomain): Hex =>
  hashTypedData(firmQuoteOptInTypedData(o, d))

export const firmQuoteOptInJson = z.strictObject({
  businessId: businessIdJson,
  signingKey: address,
  answers: z.boolean(),
  signedAt: u64,
})

export const signedFirmQuoteOptInJson = z
  .strictObject({
    type: z.literal('FirmQuoteOptIn'),
    schemaVersion: z.literal(MESSAGE_VERSIONS.FirmQuoteOptIn),
    chainId: z.number().int().positive(),
    lock: address,
    message: firmQuoteOptInJson,
    signature: hexBytes,
  })
  .transform((s) => s as Signed<FirmQuoteOptIn>)

/** What a selling agent sends Avow to opt in to firm quote asks or out of them. */
export const firmQuoteOptInBodyJson = z.strictObject({ optIn: signedFirmQuoteOptInJson })

/**
 * What Avow answers about a business's firm quote asks: whether it routes them to the business now,
 * and the opt-in it keeps, if any. `answers` is false whenever the kept opt-in's key is no longer
 * the business's registered signing key or is revoked, whatever the opt-in says.
 */
export const firmQuoteOptInStandingJson = z.strictObject({
  answers: z.boolean(),
  kept: signedFirmQuoteOptInJson.nullable(),
})
export type FirmQuoteOptInStanding = z.infer<typeof firmQuoteOptInStandingJson>

/**
 * Why a signed opt-in isn't one to keep for this business, or null when it is: its envelope is an
 * opt-in's for the business's lock, it names the business and the signing key expected, it wasn't
 * signed later than `now` allows for clock skew, and that key signed it. Whoever keeps one also
 * holds it to `firmQuoteOptInSupersedes` against the one it kept.
 */
export async function firmQuoteOptInProblem(
  signed: Signed<FirmQuoteOptIn>,
  expected: { domain: AvowDomain; businessId: string; signingKey: Address; now: bigint },
  check?: SignatureCheck,
): Promise<ReasonCode | null> {
  const envelope = checkEnvelope(signed, {
    type: 'FirmQuoteOptIn',
    chainId: expected.domain.chainId,
    lock: expected.domain.verifyingContract,
  })
  if (envelope) return envelope
  const message = structuredClone(signed.message)
  if (message.businessId !== expected.businessId) return 'message.invalid'
  if (!isAddressEqual(message.signingKey, expected.signingKey)) {
    return 'firm_quote.signature_invalid'
  }
  if (message.signedAt > expected.now + SERVICE_ORDER_CLOCK_SKEW) return 'message.invalid'
  const td = firmQuoteOptInTypedData(message, expected.domain)
  const ok = await isSignedBy(td, signed.signature, message.signingKey, check)
  return ok ? null : 'firm_quote.signature_invalid'
}

/**
 * Whether `next` takes the place of `kept`: it's for the same business, and either names another
 * signing key or was signed strictly later. An opt-in signed at the same moment or earlier, by the
 * same key, changes nothing, so a withdrawal is never undone by an old opt-in sent again.
 */
export function firmQuoteOptInSupersedes(
  kept: FirmQuoteOptIn | null,
  next: FirmQuoteOptIn,
): boolean {
  if (!kept) return true
  if (kept.businessId !== next.businessId) return false
  if (!isAddressEqual(kept.signingKey, next.signingKey)) return true
  return next.signedAt > kept.signedAt
}

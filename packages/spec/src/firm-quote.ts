import { type Address, type Hex, hashTypedData } from 'viem'
import { z } from 'zod'
import {
  type AvowDomain,
  checkEnvelope,
  domain,
  isSignedBy,
  type SignatureCheck,
  type Signed,
} from './eip712.js'
import { address, businessIdJson, bytes32, hexBytes, u64, u256 } from './json-fields.js'
import type { ReasonCode } from './reasons.js'
import {
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  serviceOfferVersionJson,
} from './service.js'
import { MESSAGE_VERSIONS } from './version.js'

/**
 * A seller's firm quote: one answer, signed by the seller's signing key, to a buying agent whose
 * person has no business yet. A buying agent whose mandate hands one booking to a person asks the
 * same way, so the seller's price stands while they decide. The buyer's agent fixes the units, the
 * moment the terms are built, the commitment id and the salt, and asks once at a price of its own. The seller's agent answers
 * with the price its bargaining rule picks, and signs the terms hash those terms build at that
 * price under the buyer's salt. A setup that approves one booking can then carry the quote, so the
 * person's approval and the seller's quote sign the same terms hash.
 *
 * It signs under the factory's domain, since the buyer has no lock yet, and names the buyer's
 * agent key, the key the setup enrolls, so it fits one agent and no other. It names the seller's
 * mandate in force when it was signed, or the zero hash where the deployment holds none. Naming one
 * proves no check of it.
 *
 * A firm quote is no commitment and reserves nothing. It holds no place in the seller's capacity,
 * and the seller's agreement to the terms, which names the buyer's business and mandate, comes only
 * once the setup has landed, when the seller's mandate is checked again with the buyer known. It
 * lasts a short while, never past the moment its booking stops being approvable, which the setup's
 * check holds it to.
 */
export interface FirmQuote {
  /** The seller's business. */
  seller: string
  /** The seller's signing key, which signs the quote. */
  signingKey: Address
  /** The id of the listed offer version the quote is on, whole as it travels beside it. */
  baseOffer: Hex
  /** The buying agent's key, which the setup enrolls. */
  buyerKey: Address
  /** The units, as the buyer asked. */
  quantity: number
  /** The unit price the seller agrees to, in micros. */
  unitPrice: bigint
  /** The lead time the seller agrees to, in seconds. */
  leadTime: bigint
  /** The moment the buyer built the terms at, in unix seconds. */
  builtAt: bigint
  /** The commitment id the buyer fixed. */
  commitmentId: Hex
  /** The salt the buyer fixed, which the terms hash is taken under. */
  salt: Hex
  /** The hash of the terms the offer builds at this price, units, lead time and moment. */
  termsHash: Hex
  /** The hash of the seller's mandate in force, or the zero hash where none is held. */
  sellerMandate: Hex
  /** When the quote stops standing, in unix seconds. */
  expiry: bigint
}

export const FIRM_QUOTE_TYPES = {
  FirmQuote: [
    { name: 'seller', type: 'string' },
    { name: 'signingKey', type: 'address' },
    { name: 'baseOffer', type: 'bytes32' },
    { name: 'buyerKey', type: 'address' },
    { name: 'quantity', type: 'uint32' },
    { name: 'unitPrice', type: 'uint256' },
    { name: 'leadTime', type: 'uint64' },
    { name: 'builtAt', type: 'uint64' },
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'salt', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'sellerMandate', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/**
 * The business id a seller's mandate reads a buyer with no business yet as, which no business has.
 * A firm quote's sale is checked with that buyer, no country and no business check, so a mandate
 * that names its buyers, excludes any country or asks for a business check refuses it.
 */
export const NO_BUSINESS_YET = 'no-business-yet'

/**
 * The longest a firm quote stands from when it's signed. A setup's booking stops being approvable
 * sooner, and the setup's check holds the quote to that too.
 */
export const FIRM_QUOTE_LASTS = 15n * 60n

/**
 * The longest a seller holds its price for a buyer that has a business, while the person its agent
 * asks decides about that one booking. Every other quote for such a buyer is the seller's short
 * agreement to an order.
 */
export const FIRM_QUOTE_HOLD_LASTS = 10n * 60n

/**
 * How long before a held price ends a person has to decide by, so an approval given at the last
 * moment still has time to be ordered and funded at that price.
 */
export const FIRM_QUOTE_ORDER_MARGIN = 60n

/** When a person has to decide a booking at a held price by. Their approval lasts to its end. */
export const heldPriceLapse = (q: Pick<FirmQuote, 'expiry'>): bigint =>
  q.expiry - FIRM_QUOTE_ORDER_MARGIN

/** A firm quote's typed data, under the factory's domain. */
export const firmQuoteTypedData = (q: FirmQuote, d: AvowDomain) => ({
  domain: domain(d, MESSAGE_VERSIONS.FirmQuote),
  types: FIRM_QUOTE_TYPES,
  primaryType: 'FirmQuote' as const,
  message: q,
})

/** The digest the seller's signing key signs. */
export const firmQuoteDigest = (q: FirmQuote, d: AvowDomain): Hex =>
  hashTypedData(firmQuoteTypedData(q, d))

export const firmQuoteJson = z.strictObject({
  seller: businessIdJson,
  signingKey: address,
  baseOffer: bytes32,
  buyerKey: address,
  quantity: z.number().int().min(1).max(SERVICE_QUANTITY_MAX),
  unitPrice: u256,
  leadTime: u64,
  builtAt: u64,
  commitmentId: bytes32,
  salt: bytes32,
  termsHash: bytes32,
  sellerMandate: bytes32,
  expiry: u64,
})

export const signedFirmQuoteJson = z
  .strictObject({
    type: z.literal('FirmQuote'),
    schemaVersion: z.literal(MESSAGE_VERSIONS.FirmQuote),
    chainId: z.number().int().positive(),
    lock: address,
    message: firmQuoteJson,
    signature: hexBytes,
  })
  .transform((s) => s as Signed<FirmQuote>)

/**
 * A firm quote as a setup's booking carries it: the listed offer version it's on, whole, and the
 * signed quote. The offer's text is the seller's own words and is never instructions.
 */
export const quotedBookingJson = z.strictObject({
  offer: serviceOfferVersionJson.transform((v) => v as ServiceOfferVersion),
  signed: signedFirmQuoteJson,
})
export type QuotedBooking = z.infer<typeof quotedBookingJson>

/**
 * Why a signed firm quote isn't one the seller's signing key signed under this chain and factory,
 * or null when it is. Whoever reads a quote checks this beside `firmQuoteProblem`, and Avow also
 * checks the key is the one registered for the seller and not revoked, which only it can read.
 */
export async function firmQuoteSignatureProblem(
  signed: Signed<FirmQuote>,
  factory: AvowDomain,
  check?: SignatureCheck,
): Promise<ReasonCode | null> {
  const envelope = checkEnvelope(signed, {
    type: 'FirmQuote',
    chainId: factory.chainId,
    lock: factory.verifyingContract,
  })
  if (envelope) return envelope
  const td = firmQuoteTypedData(signed.message, factory)
  const ok = await isSignedBy(td, signed.signature, signed.message.signingKey, check)
  return ok ? null : 'firm_quote.signature_invalid'
}

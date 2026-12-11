import { z } from 'zod'
import { isApprovalRequestId } from './approval-request.js'
import { type DeclineReason, isDeclineReason, supplierMayDecline } from './decline.js'
import { signedFirmQuoteJson } from './firm-quote.js'
import { address, businessIdJson, bytes32, u64, u256 } from './json-fields.js'
import {
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  serviceOfferVersionJson,
} from './service.js'

/**
 * How a firm quote is asked for and answered through Avow. These shapes live apart from the quote
 * itself, since a setup's booking reads the quote and nothing here.
 */

/**
 * What a buying agent with no business yet asks a seller for once: the listed offer version whole,
 * the units, the unit price it opens at, the lead time, the moment it built the terms at, and the
 * commitment id and salt it fixed. The ask is signed by the agent's own key under the factory,
 * which is the key the quote names. The offer is the buyer's copy, so the seller answers only on a
 * version it publishes itself.
 */
export const firmQuoteAskJson = z.strictObject({
  offer: serviceOfferVersionJson.transform((v) => v as ServiceOfferVersion),
  quantity: z.number().int().min(1).max(SERVICE_QUANTITY_MAX),
  unitPrice: u256,
  leadTime: u64,
  builtAt: u64,
  commitmentId: bytes32,
  salt: bytes32,
})
export type FirmQuoteAsk = z.infer<typeof firmQuoteAskJson>

/** How long a seller has to answer an ask before Avow takes no answer to it. */
export const FIRM_QUOTE_ASK_LASTS = 120n

/** A decline a seller may give its buyer as it is, the same list a thread's decline reads. */
const sellerDecline = z
  .string()
  .refine((r) => isDeclineReason(r) && supplierMayDecline(r), 'a decline the buyer may hear')
  .transform((r) => r as DeclineReason)

/** What a selling agent sends Avow to answer one ask: one signed quote, or one decline. */
export const firmQuoteAnswerBodyJson = z.union([
  z.strictObject({ quote: signedFirmQuoteJson }),
  z.strictObject({ decline: sellerDecline }),
])
export type FirmQuoteAnswerBody = z.infer<typeof firmQuoteAnswerBodyJson>

/**
 * An ask as Avow holds it, which the buying agent reads and the seller's inbox lists: its id, the
 * buyer's key that signed it, the seller it's for, the ask itself, when it lapses unanswered, and
 * the seller's one answer once there is one.
 */
export const firmQuoteAskStandingJson = z.strictObject({
  // Read when it's called, since the module that holds it may load after this one.
  id: z.string().refine((id) => isApprovalRequestId(id), 'an ask id'),
  buyerKey: address,
  seller: businessIdJson,
  ask: firmQuoteAskJson,
  expiresAt: u64,
  answer: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('waiting') }),
    z.strictObject({ kind: z.literal('lapsed') }),
    z.strictObject({ kind: z.literal('quoted'), quote: signedFirmQuoteJson }),
    z.strictObject({ kind: z.literal('declined'), reason: sellerDecline }),
  ]),
})
export type FirmQuoteAskStanding = z.infer<typeof firmQuoteAskStandingJson>

/** What Avow answers a selling agent reading its firm quote asks: the asks that wait on it. */
export const firmQuoteInboxJson = z.strictObject({ asks: z.array(firmQuoteAskStandingJson) })

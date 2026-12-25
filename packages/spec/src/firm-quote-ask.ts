import { z } from 'zod'
import { isApprovalRequestId } from './approval-request.js'
import { type DeclineReason, isDeclineReason, supplierMayDecline } from './decline.js'
import { signedFirmQuoteJson } from './firm-quote.js'
import { address, businessIdJson, bytes32, u64, u256 } from './json-fields.js'
import { jobBuyerJson } from './mailbox.js'
import {
  negotiationRules,
  PRICE_MAY_EXCEED_LISTING,
  proposedVersion,
  termsMovedFrom,
} from './negotiation.js'
import type { ReasonCode } from './reasons.js'
import {
  SERVICE_QUANTITY_MAX,
  type ServiceOfferVersion,
  serviceOfferQuote,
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

/**
 * Why an ask's terms aren't ones `base`, the listed version it names, lets a buyer open at, or null
 * when they are: the price no higher than the listing, only the terms the offer opens moved, the
 * lead time the offer's own or within its band, and units the version can quote. It's read the
 * way a thread's opening proposal is, and the seller's agent and Avow both hold an ask to it,
 * giving `terms.not_negotiable` or `quantity.out_of_range`.
 */
export function firmQuoteAskProblem(
  base: ServiceOfferVersion,
  ask: Pick<FirmQuoteAsk, 'quantity' | 'unitPrice' | 'leadTime'>,
): ReasonCode | null {
  const rules = negotiationRules(base)
  const asked = { quantity: ask.quantity, unitPrice: ask.unitPrice, leadTime: ask.leadTime }
  if (!PRICE_MAY_EXCEED_LISTING && asked.unitPrice > base.unitPrice) return 'terms.not_negotiable'
  if (termsMovedFrom(base, null, asked).some((term) => !rules.open.includes(term))) {
    return 'terms.not_negotiable'
  }
  if (asked.leadTime !== base.rules.leadTime) {
    const band = rules.leadTime
    if (!band || asked.leadTime < band.min || asked.leadTime > band.max) {
      return 'terms.not_negotiable'
    }
  }
  try {
    serviceOfferQuote(proposedVersion(base, asked), asked.quantity)
  } catch {
    return 'quantity.out_of_range'
  }
  return null
}

/** How long a seller has to answer an ask before Avow takes no answer to it. */
export const FIRM_QUOTE_ASK_LASTS = 120n

/** A decline a seller may give its buyer as it is, the same list a thread's decline reads. */
export const firmQuoteDeclineJson = z
  .string()
  .refine((r) => isDeclineReason(r) && supplierMayDecline(r), 'a decline the buyer may hear')
  .transform((r) => r as DeclineReason)

/** What a selling agent sends Avow to answer one ask: one signed quote, or one decline. */
export const firmQuoteAnswerBodyJson = z.union([
  z.strictObject({ quote: signedFirmQuoteJson }),
  z.strictObject({ decline: firmQuoteDeclineJson }),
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
    z.strictObject({ kind: z.literal('declined'), reason: firmQuoteDeclineJson }),
    /**
     * The buyer withdrew its ask, as it does for every option its person didn't pick, with or
     * without the seller's answer before it. Avow serves this only to a buyer that withdrew, so a
     * reader from before withdrawals never meets it.
     */
    z.strictObject({ kind: z.literal('withdrawn') }),
  ]),
})
export type FirmQuoteAskStanding = z.infer<typeof firmQuoteAskStandingJson>

/**
 * A firm quote whose booking the buyer's passkey funded, as a selling agent reads it at
 * `SANDBOX_PATHS.firmQuoteFunded`: the ask's id, the quote the seller signed, the buyer's business
 * as Avow registered it, with its lock and the hash of its agent's mandate, and the transaction the
 * reserve landed in. No order was sent and no agreement signed, so this is how the seller hears of
 * it and of who its buyer is. It's a notice, which grants nothing and proves nothing: the seller
 * finds the quote among the ones it kept, reads the reserve on the buyer's lock, asks Avow for its
 * authorization, and holds the sale to its own mandate with the buyer known, before it accepts.
 */
export const firmQuoteFundedJson = z.strictObject({
  funded: z.array(
    z.strictObject({
      id: z.string().refine((id) => isApprovalRequestId(id), 'an ask id'),
      quote: signedFirmQuoteJson,
      buyer: jobBuyerJson,
      fundedIn: bytes32,
    }),
  ),
})
export type FirmQuoteFunded = z.infer<typeof firmQuoteFundedJson>
/** One funded firm quote, as the list holds it. */
export type FundedFirmQuote = FirmQuoteFunded['funded'][number]

/**
 * What a selling agent sends at `SANDBOX_PATHS.firmQuoteFundedDecline` when it won't accept a
 * reserve that landed on its quote: one reason its buyer may hear. It releases nothing, so the
 * reserve stays on the buyer's lock until its acceptance deadline or until the buyer takes it back.
 */
export const firmQuoteFundedDeclineJson = z.strictObject({ reason: firmQuoteDeclineJson })
export type FirmQuoteFundedDecline = z.infer<typeof firmQuoteFundedDeclineJson>

/** What Avow answers a selling agent reading its firm quote asks: the asks that wait on it. */
export const firmQuoteInboxJson = z.strictObject({ asks: z.array(firmQuoteAskStandingJson) })

/**
 * What a buying agent sends to withdraw its own firm quote ask, signed by the key that asked. It
 * says nothing and needs nothing, as an order's withdrawal doesn't. A withdrawn ask leaves the
 * seller's inbox, a quote already given for it stops standing for anyone, and withdrawing an ask
 * that's already withdrawn answers the same.
 */
export const firmQuoteWithdrawalJson = z.strictObject({})

import { z } from 'zod'
import { businessNameFits } from './business-name.js'
import { BUSINESS_ID } from './fields.js'
import { bytes32 } from './json-fields.js'
import { isApprovalRequestId } from './request-id.js'
import { reasonCodeJson } from './session-fields.js'
import { setupAskedJson } from './setup-asked.js'
import { setupReasonJson } from './setup-proposal.js'

/**
 * A want's report: what an agent says it read, found and picked when its person asked for something.
 * The agent signs it as a request to Avow, and Avow keeps it for the people of its business to read
 * in their console, beside what Avow itself recorded of the orders and requests that followed.
 *
 * It's the agent's own account. Avow checks its form and none of its facts, it grants nothing, no
 * check of a booking reads it, and no agent can read one back. The one reason it holds for a pick
 * is the line the agent gave, and nothing in it says why a model chose anything.
 */

/** Whether text is a want's id, 16 bytes in lower-case hex. */
export const isWantId = (text: string): boolean => /^[0-9a-f]{32}$/.test(text)

/** The most offers a report names, which is the most a want checks against its mandate. */
export const WANT_OPTIONS_MAX = 10

/** The most commitments and requests one want can name as what followed it. */
export const WANT_LINKS_MAX = 20

const requestId = z.string().refine(isApprovalRequestId)
const { deliverBy, maxTotal: price } = setupAskedJson.shape

/** One seller's offer as the agent saw it, priced for the whole want. */
export const wantOptionJson = z.strictObject({
  offerId: bytes32,
  /** The seller's business id. Its name comes from Avow's records, never from a report. */
  seller: z.string().regex(BUSINESS_ID),
  /** What the agent says the offer was for, in plain text on one line. */
  item: z.string().refine(businessNameFits),
  total: price,
  deliverBy,
})
export type WantReportOption = z.infer<typeof wantOptionJson>

/**
 * How the agent says the offer came to be picked: its person picked it, it was the first by the
 * usual ranking, or the agent picked by a rule, with who set the rule.
 */
export const wantPickedByJson = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('person') }),
  z.strictObject({ by: z.literal('ranking') }),
  z.strictObject({
    by: z.enum(['asked', 'preference', 'budget_default']),
    rule: z.enum(['cheapest', 'soonest']),
  }),
])
export type WantPickedBy = z.infer<typeof wantPickedByJson>

/**
 * What an agent reports of one want. Nothing was picked when `picked` is null, and each offer passed
 * over carries the refusal the agent's own check gave, or null for one that passed and wasn't
 * picked. An offer is named once, so none is both picked and passed over.
 */
export const wantReportJson = z
  .strictObject({
    wantId: z.string().refine(isWantId),
    /**
     * What the person asked for, as the agent read it, or the setup that already holds it, so a
     * first want's words are kept in one place.
     */
    asked: z.union([
      z.strictObject({ want: setupAskedJson }),
      z.strictObject({ setup: requestId }),
    ]),
    searched: z.strictObject({
      /** Whether Avow's directory answered. */
      directory: z.boolean(),
      /** Whether the sandbox's test sellers were read. */
      testSellers: z.boolean(),
      /** How many offers fitted the want, those past the ones checked included. */
      fits: z.number().int().min(0).max(1_000_000),
    }),
    picked: z
      .strictObject({
        option: wantOptionJson,
        how: wantPickedByJson,
        /** The reason the agent gave, in its own words, or null when it gave none. */
        said: setupReasonJson.nullable(),
      })
      .nullable(),
    passedOver: z
      .array(z.strictObject({ option: wantOptionJson, refused: reasonCodeJson.nullable() }))
      .max(WANT_OPTIONS_MAX),
  })
  .refine((r) => {
    const named = [...(r.picked ? [r.picked] : []), ...r.passedOver].map((o) => o.option.offerId)
    return named.length <= WANT_OPTIONS_MAX && new Set(named).size === named.length
  }, 'each offer once, ten at most')
  .refine(
    (r) => r.searched.fits >= r.passedOver.length + (r.picked ? 1 : 0),
    'no more offers than fitted',
  )
export type WantReport = z.infer<typeof wantReportJson>

/** What an agent says followed its want: a commitment it tried to make, or a request it sent. */
export const wantLinkJson = z.union([
  z.strictObject({ commitmentId: bytes32 }),
  z.strictObject({ requestId }),
])
export type WantLink = z.infer<typeof wantLinkJson>

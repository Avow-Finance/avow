import { z } from 'zod'
import { type BookingReason, bookingRequestMismatch } from './booking-request.js'
import { u64, u256 } from './json-fields.js'
import { OFFER_QUERY_MAX } from './offer-search.js'
import { SERVICE } from './service.js'
import { SETUP_REASON_MAX } from './setup-proposal.js'
import { isPlainText, plainTextRule } from './text.js'
import type { Terms } from './types.js'

/**
 * What the person asked for, as the agent read it, which a setup proposed for a want carries so the
 * setup page can open with the person's own request before it shows the seller's terms against it.
 * Every field is the agent's reading of what the person said, and none is a limit: the mandates and
 * the booking are what the person approves, and this record only lets the page say what they were
 * meant to carry out.
 *
 * It rides in the setup's terms as `asked`, so the request's terms hash covers it and the
 * `SetupApproval` binds it through `proposal`, and a page that shows it shows exactly what the person
 * signs. It joins the terms without a new version of `SetupApproval`, as `booking` and `categories`
 * did: canonical JSON leaves out an absent field, so a setup without it hashes byte for byte as
 * before, and every reader is strict, so a server or page built before the field refuses a setup
 * that carries it rather than approving one while it drops the ask unread.
 */

/**
 * The most characters the agent's phrasing of the person's request holds. It is a reason's cap,
 * since the page shows both as one line in the agent's words, and it follows that cap if it moves.
 */
export const SETUP_ASKED_WORDS_MAX = SETUP_REASON_MAX

/** What the agent's phrasing of the person's request may hold, in the words an agent hears. */
export const SETUP_ASKED_WORDS_RULE = plainTextRule(
  "The person's request in your words is",
  SETUP_ASKED_WORDS_MAX,
)

/**
 * The most characters the words for what the person wants hold, a search's query cap, since `want`
 * searches with them.
 */
export const SETUP_ASKED_WHAT_MAX = OFFER_QUERY_MAX

/** What the words for what the person wants may hold, in the words an agent hears. */
export const SETUP_ASKED_WHAT_RULE = plainTextRule(
  'What your person wants is',
  SETUP_ASKED_WHAT_MAX,
)

/**
 * Whether the words for what the person wants can go on a setup's page, which reads them as the
 * agent's. `want` reads its input with it, so a want whose words can't is refused where it enters.
 */
export const setupAskedWhatFits = (v: unknown): v is string => isPlainText(v, SETUP_ASKED_WHAT_MAX)

/**
 * The agent's short phrasing of the person's request, such as "8 H100s for 24 hours by Friday, no
 * more than $400". It is the agent's words, held to `isPlainText` with the cap a reason has, so it
 * can't pose as a line the page wrote or reorder what follows, and a page shows it in quotes as the
 * agent's. Nothing reads a limit or an instruction from it.
 */
export const setupAskedWordsJson = z
  .string()
  .refine((v) => isPlainText(v, SETUP_ASKED_WORDS_MAX), SETUP_ASKED_WORDS_RULE)
  .describe(SETUP_ASKED_WORDS_RULE)

/**
 * The person's ask: the words every fitting item holds, the units, the latest delivery they accept
 * in unix seconds and the most they pay for the whole booking in micros, as `want` read them, and,
 * when the agent wrote one, its phrasing of the request. A want books a service, so the units are a
 * service's.
 */
export const setupAskedJson = z.strictObject({
  what: z
    .string()
    .refine(setupAskedWhatFits, SETUP_ASKED_WHAT_RULE)
    .describe(SETUP_ASKED_WHAT_RULE),
  quantity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  deliverBy: u64,
  maxTotal: u256.refine((v) => v > 0n, 'above zero'),
  /** Left out when the agent wrote none, and the page then says the fields alone. */
  words: setupAskedWordsJson.optional(),
})
export type SetupAsked = z.infer<typeof setupAskedJson>

/** Why a setup's booking doesn't carry out the person's ask, with the words for it. */
export interface SetupAskedProblem {
  code: BookingReason
  detail: string
}

const ASKED_DETAIL: Partial<Record<BookingReason, string>> = {
  'booking.template_mismatch':
    "The booking isn't an order of a service, which is what the person asked for",
  'booking.quantity_mismatch':
    'The booking takes another number of units than the person asked for',
  'booking.delivery_late': 'The booking delivers later than the person asked',
  'booking.over_total': "The booking's whole price is above the most the person said they'd pay",
}

/**
 * Why a setup's one booking doesn't carry out what the person asked, or null when it does: the
 * booking is an order of a service, of exactly the units asked, delivered no later than asked, at a
 * whole price no more than asked. It reads the booking's terms with `bookingRequestMismatch`, the
 * same check the SDK holds a quote to before it signs, so the page's line of what the person asked
 * for can't contradict the booking it shows beside it.
 */
export function setupAskedProblem(
  asked: SetupAsked,
  booking: { terms: Terms },
): SetupAskedProblem | null {
  const code = bookingRequestMismatch(
    {
      template: SERVICE,
      quantity: asked.quantity,
      deliverBy: asked.deliverBy,
      maxTotal: asked.maxTotal,
    },
    booking.terms,
  )
  if (code === null) return null
  return {
    code,
    detail: ASKED_DETAIL[code] ?? "The booking doesn't carry out what the person asked for",
  }
}

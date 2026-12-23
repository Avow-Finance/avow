import { z } from 'zod'
import { firmQuoteDeclineJson } from './firm-quote-ask.js'
import { bytes32, sameHex, u64 } from './json-fields.js'
import { proposedVersion } from './negotiation.js'
import { termsPrice } from './price.js'
import { SERVICE, serviceOfferQuote } from './service.js'
import { type SetupBooking, setupBookingJson, setupBookingLapse } from './setup-booking.js'
import {
  reasonsFit,
  type SetupBuyer,
  type SetupBuyerReasons,
  setupBuyerJson,
  setupBuyerReasonsJson,
} from './setup-proposal.js'
import { enforceableTerms } from './terms.js'

/**
 * A setup that offers its person a choice of bookings. When several sellers fit a want, the agent
 * proposes up to `SETUP_OPTIONS_MAX` bookings, each from a different seller, each fixed before it
 * asks with its own commitment id, salt and exact terms, and the person picks one on the setup
 * page. The setup's `booking` stays the agent's best, as a setup with one booking has it, and the
 * others ride beside it in `alternatives`, each with the narrow buyer's mandate that allowing it
 * once would need and a reason for each of that mandate's limits. A setup with one booking carries
 * no `alternatives`, so its terms hash byte for byte as before.
 *
 * The person's approval names the booking they picked in `SetupApproved.booking`, and the setup's
 * approval binds that booking's `HumanApproval` by its digest, as it does for a setup with one
 * booking. Nothing in the signed messages changes, since what they sign is the hash of the
 * proposal, which covers every option, and the hash of what was approved, which covers the one
 * picked.
 *
 * Each option is a seller's firm quote or a listing at its listed price, and none is a commitment
 * or holds any of the seller's capacity. Once the person picks, the agent withdraws every other
 * option's ask with the buyer's withdrawal, so no seller keeps a quote nobody will take.
 */

/** The most bookings a setup offers its person to pick from, its own booking among them. */
export const SETUP_OPTIONS_MAX = 3

/**
 * A booking offered beside a setup's own: the booking, the buyer's mandate allowing it once would
 * need, and one reason for each of that mandate's limits, in the agent's words. The page shows the
 * mandate when the person picks the booking, and the approval carries it as `buyer`, held to the
 * booking by `setupBookingProblem` as a setup's own booking is.
 */
export const setupAlternativeJson = z
  .strictObject({
    booking: setupBookingJson,
    buyer: setupBuyerJson,
    reasons: setupBuyerReasonsJson,
  })
  .refine(
    (a) =>
      reasonsFit({ buyer: a.buyer, seller: null, reasons: { buyer: a.reasons, seller: null } }),
    'one reason for each limit proposed',
  )
export type SetupAlternative = z.infer<typeof setupAlternativeJson>

/** The bookings offered beside a setup's own, at least one and at most all but one of the options. */
export const setupAlternativesJson = z
  .array(setupAlternativeJson)
  .min(1)
  .max(SETUP_OPTIONS_MAX - 1)

/** One booking the person may pick, with the mandate allowing it once needs and its reasons. */
export interface SetupOption {
  booking: SetupBooking
  buyer: SetupBuyer
  reasons: SetupBuyerReasons
}

/**
 * Whether a setup's options are apart from each other: alternatives come only beside a booking,
 * and every option is a different seller's under a commitment id of its own. Zod runs a refinement
 * even when a field failed, so terms that didn't read are left to their own refusals.
 */
export function optionsApart(t: { booking?: unknown; alternatives?: unknown }): boolean {
  if (t.alternatives === undefined) return true
  if (t.booking === undefined || !Array.isArray(t.alternatives)) return false
  const all = [t.booking, ...t.alternatives.map((a: { booking?: unknown }) => a?.booking)]
  if (!all.every(isBookingLike)) return true
  const ids = all.map((b) => b.commitmentId.toLowerCase())
  const sellers = all.map((b) => b.supplier)
  return new Set(ids).size === ids.length && new Set(sellers).size === sellers.length
}

const isBookingLike = (b: unknown): b is { commitmentId: string; supplier: string } =>
  typeof b === 'object' &&
  b !== null &&
  typeof (b as { commitmentId?: unknown }).commitmentId === 'string' &&
  typeof (b as { supplier?: unknown }).supplier === 'string'

/**
 * Every booking a setup offers, its own first and then its alternatives in the agent's order, each
 * with the buyer's mandate allowing it once needs. A setup with no booking offers none, and one with
 * a booking and no buyer's mandate, which `setupTermsProblem` refuses, offers none either.
 */
export function setupOptionsOf(t: {
  buyer: SetupBuyer | null
  reasons: { buyer: SetupBuyerReasons | null }
  booking?: SetupBooking | undefined
  alternatives?: readonly SetupAlternative[] | undefined
}): SetupOption[] {
  if (t.booking === undefined || t.buyer === null || t.reasons.buyer === null) return []
  return [
    { booking: t.booking, buyer: t.buyer, reasons: t.reasons.buyer },
    ...(t.alternatives ?? []),
  ]
}

/** The option of a setup whose booking has `commitmentId`, or null when it offers none. */
export function setupOptionFor(
  options: readonly SetupOption[],
  commitmentId: string,
): SetupOption | null {
  return options.find((o) => sameHex(o.booking.commitmentId, commitmentId)) ?? null
}

/**
 * Until when an option can be picked: the moment its booking stops being approvable, or its
 * seller's firm quote stops standing when that's sooner. The page shows it beside the option, as a
 * clock time, and offers a refresh in its place once it has passed.
 */
export function setupOptionGoodUntil(booking: SetupBooking): bigint {
  const lapse = setupBookingLapse(booking)
  const quoted = booking.quote?.signed.message.expiry
  return quoted !== undefined && quoted < lapse ? quoted : lapse
}

/**
 * What the setup page shows for one option, read from its booking alone, so the page, the SDK and
 * Avow can't disagree. Amounts are micros and times unix seconds.
 */
export interface SetupOptionFacts {
  commitmentId: `0x${string}`
  /** The seller's business id. The page names it as the sandbox lists it, a test business. */
  supplier: string
  /** The whole booking's price. */
  total: bigint
  /** The whole booking's price at the seller's listing, which a bargained total is down from. */
  listedTotal: bigint
  /** Whether the total was agreed below the listing, by the seller's firm quote. */
  bargained: boolean
  /** What the business's lock holds for the seller, the booking's reserve. */
  held: bigint
  /** The latest the booking delivers by. */
  deliverBy: bigint | null
  /** Until when cancelling costs nothing. */
  freeCancelBy: bigint
  /** Until when the option can be picked, as `setupOptionGoodUntil` gives it. */
  goodUntil: bigint
}

/** What the setup page shows for one option. */
export function setupOptionFacts(booking: SetupBooking): SetupOptionFacts {
  const terms = enforceableTerms(booking.terms)
  const total = termsPrice(booking.terms)
  const quote = booking.quote
  let listedTotal = total
  if (quote !== undefined) {
    const q = quote.signed.message
    listedTotal = serviceOfferQuote(
      proposedVersion(quote.offer, { unitPrice: quote.offer.unitPrice, leadTime: q.leadTime }),
      q.quantity,
    ).total
  }
  return {
    commitmentId: booking.commitmentId,
    supplier: booking.supplier,
    total,
    listedTotal,
    bargained: total < listedTotal,
    held: booking.reserve,
    deliverBy: booking.terms.template === SERVICE ? booking.terms.subject.delivery.by : null,
    freeCancelBy: terms.freeCancelBy,
    goodUntil: setupOptionGoodUntil(booking),
  }
}

/**
 * Where one option stands as Avow serves it to the setup page, read again just before the person's
 * tap goes to the passkey, so a tap on an option that can't be approved shows a refresh and never
 * reaches a signature.
 *
 * - `open`: it can be picked until `goodUntil`.
 * - `lapsed`: its terms or its seller's firm quote ran out. The page offers a one-tap refresh,
 *   which asks the agent for a fresh quote for this option alone.
 * - `unavailable`: its seller declined to quote it again, with a reason its buyer may hear, such
 *   as having no capacity left. The page says so and offers the other options.
 * - `withdrawn`: the person picked another option, and the agent withdrew this one.
 *
 * `refreshing` is true from the page's ask for a fresh quote until the agent answers it.
 */
export const setupOptionStandingJson = z.discriminatedUnion('state', [
  z.strictObject({
    commitmentId: bytes32,
    state: z.literal('open'),
    goodUntil: u64,
    refreshing: z.literal(false),
  }),
  z.strictObject({
    commitmentId: bytes32,
    state: z.literal('lapsed'),
    refreshing: z.boolean(),
  }),
  z.strictObject({
    commitmentId: bytes32,
    state: z.literal('unavailable'),
    reason: firmQuoteDeclineJson,
  }),
  z.strictObject({ commitmentId: bytes32, state: z.literal('withdrawn') }),
])
export type SetupOptionStanding = z.infer<typeof setupOptionStandingJson>

/** What Avow serves the setup page for a setup's options, in the order the setup offers them. */
export const setupOptionsStandingJson = z.strictObject({
  options: z.array(setupOptionStandingJson).min(1).max(SETUP_OPTIONS_MAX),
})
export type SetupOptionsStanding = z.infer<typeof setupOptionsStandingJson>

/**
 * Where an option stands at `now`, from its booking alone: open until it can't be approved, then
 * lapsed. Avow serves this unless it knows more, a seller's decline of a fresh quote, a refresh
 * the page asked for or a withdrawal, which only it holds.
 */
export function setupOptionStandingAt(booking: SetupBooking, now: bigint): SetupOptionStanding {
  const goodUntil = setupOptionGoodUntil(booking)
  return goodUntil > now
    ? { commitmentId: booking.commitmentId, state: 'open', goodUntil, refreshing: false }
    : { commitmentId: booking.commitmentId, state: 'lapsed', refreshing: false }
}

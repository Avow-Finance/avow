import { type Address, isAddressEqual } from 'viem'
import { z } from 'zod'
import { canonicalJson } from './canonical.js'
import { FIRM_QUOTE_LASTS } from './firm-quote.js'
import { bytes32, sameHex } from './json-fields.js'
import { proposedVersion } from './negotiation.js'
import { serviceOfferTerms } from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import { type SetupBooking, setupBookingJson } from './setup-booking.js'
import {
  SETUP_LIFETIME,
  type SetupCeilings,
  type SetupProblem,
  type SetupTerms,
  setupTermsProblem,
} from './setup-request.js'
import { enforceableTerms } from './terms.js'
import type { Terms } from './types.js'
import { toWire } from './wire.js'

/**
 * A fresh firm quote for the one booking a waiting setup approves. A booking's terms stop being
 * approvable about ten minutes after they're built, while its setup waits half an hour, so a
 * person who opens the page late would find a booking they can no longer approve. When the page is
 * open near or past that moment it asks for a refresh, Avow serves the ask to the agent with the
 * setup, and the agent asks the same seller again at the same price and sends the booking the new
 * quote fixes. Avow takes it in place of the old one, and the page shows it.
 *
 * A refresh moves times and nothing else. The booking keeps its seller, payee, category,
 * commitment id, offer version, units, lead time and unit price, and its terms are exactly what the
 * offer builds at the new quote's moment. Every other field of the setup stays byte for byte as
 * the agent proposed it, since the refresh carries only the booking. The setup's own deadline
 * never moves, and a setup takes at most `SETUP_BOOKING_REFRESHES_MAX` refreshes.
 *
 * The person's approval binds the booking they were shown, since what a `SetupApproval` names is
 * the hash of the setup's terms, the booking among them. An approval of an earlier revision
 * approves nothing, and Avow refuses it as `setup.proposal_refreshed` so the page shows the
 * current one.
 */

/** The most times one setup's booking is refreshed. Each refresh asks its seller once. */
export const SETUP_BOOKING_REFRESHES_MAX = 3

/**
 * How much later than its first booking's reserve is released a booking setup's buyer's mandate
 * ends, so a refresh never needs a longer mandate. A refresh can build its terms no later than the
 * setup's deadline, `SETUP_LIFETIME` after the setup was asked, and the setup was asked while the
 * first quote stood, which is at most `FIRM_QUOTE_LASTS` after the first terms were built, and a
 * quote may be built up to `SERVICE_ORDER_CLOCK_SKEW` ahead of the clock that judges it. Every time
 * in the terms moves by the same amount, so the release moves by no more than all three together.
 */
export const SETUP_BOOKING_REFRESH_HEADROOM =
  SETUP_LIFETIME + FIRM_QUOTE_LASTS + SERVICE_ORDER_CLOCK_SKEW

/** A revision of a setup's booking: 0 as proposed, and one more for each refresh Avow took. */
const revisionJson = z.number().int().min(0).max(SETUP_BOOKING_REFRESHES_MAX)

/**
 * What an agent sends to refresh its setup's booking, signed by its own key under the factory as
 * every setup route is: the revision it replaces, which has to be the one Avow holds, and the
 * booking the seller's fresh quote fixes.
 */
export const setupBookingRefreshJson = z.strictObject({
  revision: revisionJson,
  booking: setupBookingJson,
})
export type SetupBookingRefresh = z.infer<typeof setupBookingRefreshJson>

/**
 * Where a setup's booking stands for refreshing, as Avow serves it with the setup to an agent that
 * reads it: the revision Avow holds, and whether the setup page asked for a fresh quote for that
 * revision. The ask is a person looking at the page, and grants nothing.
 */
export const setupBookingRefreshStandingJson = z
  .strictObject({
    revision: revisionJson,
    wanted: z.boolean(),
    /**
     * For a setup that offers several bookings, the commitment id of the option the page asked a
     * fresh quote for, present exactly while one is wanted. Only a setup that offers several
     * carries it, and only an SDK that reads it proposes one, so no reader from before meets it.
     */
    option: bytes32.optional(),
  })
  .refine((s) => s.option === undefined || s.wanted, 'an option is named only while one is wanted')
export type SetupBookingRefreshStanding = z.infer<typeof setupBookingRefreshStandingJson>

/**
 * The header an agent's read of its setup carries to hear where its booking stands for refreshing,
 * with `SETUP_BOOKING_REFRESH_READ` as its value. Avow serves `bookingRefresh` only to a request
 * that carries it, since an SDK from before it reads every setup strictly and would refuse the
 * field.
 */
export const SETUP_BOOKING_REFRESH_HEADER = 'avow-setup-booking-refresh'
export const SETUP_BOOKING_REFRESH_READ = 'revision'

/** Whether a request carrying `header` hears where its setup's booking stands for refreshing. */
export const setupBookingRefreshHeard = (header: string | undefined): boolean =>
  header === SETUP_BOOKING_REFRESH_READ

/**
 * Whether every refresh a setup could take fits the buyer's mandate it proposes, so the agent may
 * promise one and ask for one: the booking carries a seller's firm quote, and the mandate ends no
 * earlier than the booking's reserve would be released if its terms were built at the latest moment
 * a refresh can build them, the setup's deadline plus the clock skew a quote is allowed. Every time
 * in the terms moves by the same amount, so this reads the same for every revision of the booking.
 * A mandate `want` cut back to the first release to stay within the lifetime ceiling fails it.
 */
export function setupBookingRefreshesFit(r: {
  terms: Pick<SetupTerms, 'buyer' | 'booking'>
  requestedAt: bigint
}): boolean {
  const { buyer, booking } = r.terms
  const quote = booking?.quote
  if (!buyer || booking === undefined || quote === undefined) return false
  const latest = r.requestedAt + SETUP_LIFETIME + SERVICE_ORDER_CLOCK_SKEW
  const moved = latest - quote.signed.message.builtAt
  return buyer.expiry >= enforceableTerms(booking.terms).releaseDate + (moved > 0n ? moved : 0n)
}

/**
 * Why `next` can't replace the booking of the setup whose terms are `prev`, at revision
 * `at.revision`, for the agent's key at `at.now`, or null when it can:
 *
 * - the setup has taken fewer than `SETUP_BOOKING_REFRESHES_MAX` refreshes, or
 *   `setup.refresh_limit`;
 * - its booking carries a seller's firm quote, since only a quoted booking is asked for again, or
 *   `setup.refresh_unavailable`;
 * - `next` keeps the booking's supplier, payee, category, commitment id and reserve, carries a
 *   quote on the same offer version, whole, for the same units, lead time and unit price, built
 *   later than the last one, under a salt of its own, with exactly the terms the offer builds at
 *   that price and units at the new moment under the same arbiter and day-90 share, or
 *   `setup.refresh_mismatch`;
 * - and the setup with `next` in place passes `setupTermsProblem` whole, so the new quote is for
 *   exactly that booking and this key and still stands, delivery still lands by what the person
 *   asked for, the buyer's mandate still covers the booking, and the ceilings still hold, refused
 *   with that check's code.
 *
 * A setup that offers several bookings refreshes the option whose commitment id `next` keeps, held
 * to the same rules against that option alone, with the mandate allowing it once in place of the
 * setup's own and the budget and ceilings beside it. The other options aren't checked here, since
 * each keeps its own standing and one that lapsed has a refresh of its own.
 *
 * Every other field of the setup comes from `prev`, so a refresh can't change one. It reads no
 * signature, which `firmQuoteSignatureProblem` checks, and nothing only Avow holds, such as the
 * revision it holds, whether the setup still waits, or whether the seller's key is registered.
 */
export function setupBookingRefreshProblem(
  prev: Pick<SetupTerms, 'buyer' | 'seller' | 'booking' | 'asked' | 'budget' | 'alternatives'>,
  next: SetupBooking,
  at: { revision: number; agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  // A setup that offers several bookings refreshes the one whose commitment the fresh booking
  // keeps. That option is checked as a setup's one booking would be, beside the mandate allowing it
  // once, the budget and the ceilings, and every other option is left to its own standing, so one
  // that lapsed meanwhile never stops this refresh.
  const alt = prev.alternatives?.find((a) => sameHex(a.booking.commitmentId, next.commitmentId))
  const { alternatives: _, ...one } = prev
  if (alt !== undefined) {
    return refreshOf(alt.booking, next, at, { ...one, buyer: alt.buyer, booking: next })
  }
  return refreshOf(prev.booking, next, at, { ...one, booking: next })
}

/** Why `next` can't replace `old`, with the setup as `after` holds it once `next` is in place. */
function refreshOf(
  old: SetupBooking | undefined,
  next: SetupBooking,
  at: { revision: number; agentKey: Address; now: bigint; ceilings: SetupCeilings },
  after: Pick<SetupTerms, 'buyer' | 'seller' | 'booking' | 'asked' | 'budget' | 'alternatives'>,
): SetupProblem | null {
  if (at.revision >= SETUP_BOOKING_REFRESHES_MAX) {
    return {
      code: 'setup.refresh_limit',
      detail: `A setup's booking is refreshed at most ${SETUP_BOOKING_REFRESHES_MAX} times`,
    }
  }
  const oldQuote = old?.quote
  if (old === undefined || oldQuote === undefined) {
    return {
      code: 'setup.refresh_unavailable',
      detail: "Only a setup's booking with a seller's firm quote is refreshed",
    }
  }
  const no = (detail: string): SetupProblem => ({ code: 'setup.refresh_mismatch', detail })
  const newQuote = next.quote
  if (newQuote === undefined) return no("A refreshed booking carries the seller's fresh quote")
  if (
    next.supplier !== old.supplier ||
    !isAddressEqual(next.payee, old.payee) ||
    next.category !== old.category ||
    !sameHex(next.commitmentId, old.commitmentId) ||
    next.reserve !== old.reserve
  ) {
    return no("A refresh keeps the booking's supplier, payee, category, commitment and reserve")
  }
  const was = oldQuote.signed.message
  const now = newQuote.signed.message
  if (
    canonicalJson(toWire(newQuote.offer)) !== canonicalJson(toWire(oldQuote.offer)) ||
    !sameHex(now.baseOffer, was.baseOffer) ||
    now.quantity !== was.quantity ||
    now.leadTime !== was.leadTime ||
    now.unitPrice !== was.unitPrice
  ) {
    return no('A refresh keeps the offer version, units, lead time and unit price')
  }
  if (now.builtAt <= was.builtAt) return no('A refresh builds its terms later than the last')
  if (sameHex(next.salt, old.salt)) return no('A refresh fixes a salt of its own')
  let built: Terms
  try {
    built = serviceOfferTerms(proposedVersion(oldQuote.offer, was), was.quantity, now.builtAt, {
      arbiter: old.terms.resolution.arbiter,
      day90SupplierShareBps: old.terms.resolution.day90SupplierShareBps,
    })
  } catch {
    return no("The offer can't build the booking's terms at the new moment")
  }
  if (canonicalJson(toWire(built)) !== canonicalJson(toWire(next.terms))) {
    return no('A refresh moves the times in the terms and nothing else')
  }
  return setupTermsProblem(after, at)
}

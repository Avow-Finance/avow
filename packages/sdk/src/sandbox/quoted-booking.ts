import {
  type AvowDomain,
  enforceableTerms,
  type FirmQuote,
  type FirmQuoteAsk,
  firmQuoteSignatureProblem,
  proposedVersion,
  type ReasonCode,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type SetupBooking,
  type SetupCeilings,
  type SetupRequest,
  type Signed,
  sameHex,
  sameSetupBooking,
  serviceOfferTerms,
  setupBookingRefreshProblem,
  termsHash,
} from '@avow-finance/spec'
import type { Address } from 'viem'
import type { BookedWant } from './want-setup.js'

/**
 * The one way a buying agent with no business turns a seller's signed firm quote into the booking a
 * setup approves, used for the first quote `want` asks for and for every refresh of it, so both
 * check a quote the same way and build its booking the same way.
 */

/** What a quote is checked against beside itself: the factory and the seller's registered key. */
export interface QuoteCheck {
  /** The chain and factory a quote signs under. */
  factory: AvowDomain
  /** The signing key Avow registered for the seller, or null when it registered none. */
  registeredKey: Address | null
}

/**
 * The booking a seller's signed quote fixes, with the order it makes once the setup is active, or
 * why it can't be used: a signature that isn't the seller's registered signing key's under the
 * factory, a quote that doesn't answer `ask` (its units, moment, commitment and salt) when an ask
 * is given, or terms the offer can't build at the quote's price. `offer` is the listed version the
 * quote is on, and the booking's terms are what it builds at the quote's price, units, lead time and
 * moment under `settlement`, hashed under the quote's salt. Whether the price suits the buyer, and
 * whether the setup the booking needs stands, are the caller's to check next.
 */
export async function bookingFromQuote(
  signed: Signed<FirmQuote>,
  o: {
    offer: ServiceOfferVersion
    check: QuoteCheck
    ask: Pick<FirmQuoteAsk, 'quantity' | 'builtAt' | 'commitmentId' | 'salt'> | null
    payee: Address
    settlement: ServiceSettlement
  },
): Promise<{ ok: true; booked: BookedWant } | { ok: false; reason: ReasonCode }> {
  const q = signed.message
  const signature = await firmQuoteSignatureProblem(signed, o.check.factory)
  if (signature) return { ok: false, reason: signature }
  if (!o.check.registeredKey || !sameHex(o.check.registeredKey, q.signingKey)) {
    return { ok: false, reason: 'firm_quote.signature_invalid' }
  }
  const a = o.ask
  if (
    a &&
    (q.quantity !== a.quantity ||
      q.builtAt !== a.builtAt ||
      !sameHex(q.commitmentId, a.commitmentId) ||
      !sameHex(q.salt, a.salt))
  ) {
    return { ok: false, reason: 'firm_quote.mismatch' }
  }
  try {
    const version = proposedVersion(o.offer, q)
    const terms = serviceOfferTerms(version, q.quantity, q.builtAt, o.settlement)
    const booking: SetupBooking = {
      supplier: o.offer.supplier,
      payee: o.payee,
      category: SERVICE_CATEGORY,
      commitmentId: q.commitmentId,
      salt: q.salt,
      terms,
      termsHash: termsHash(terms, q.salt),
      reserve: enforceableTerms(terms).reserve,
      quote: { offer: o.offer, signed },
    }
    return {
      ok: true,
      booked: { offer: version, quantity: q.quantity, builtAt: q.builtAt, booking },
    }
  } catch {
    return { ok: false, reason: 'terms.template_invalid' }
  }
}

/** What a refresh is checked with, each read only when a refresh needs it. */
export interface RefreshCheckDeps {
  factory: () => Promise<AvowDomain>
  /** The signing key Avow registered for a supplier. */
  signingKeyOf: (supplier: string) => Promise<Address>
  ceilings: () => Promise<SetupCeilings>
}

/**
 * The booking a seller's signed quote fixes in place of the booking `prev` holds, as a refresh of it
 * at `at.revision`, or null when it isn't one: the quote checks by `bookingFromQuote`, answering
 * `at.ask` when one is given, on the held booking's offer, payee and settlement, and the booking it
 * fixes passes `setupBookingRefreshProblem` at `at.now`, the whole setup check among it.
 */
export async function checkedRefresh(
  deps: RefreshCheckDeps,
  prev: SetupRequest['terms'],
  signed: Signed<FirmQuote>,
  at: {
    revision: number
    now: bigint
    agentKey: Address
    ask?: Pick<FirmQuoteAsk, 'quantity' | 'builtAt' | 'commitmentId' | 'salt'>
  },
): Promise<BookedWant | null> {
  // The option the quote's commitment names, the setup's own booking for a setup with one.
  const held = heldOption(prev, signed.message.commitmentId) ?? prev.booking
  const quoted = held?.quote
  if (held === undefined || quoted === undefined) return null
  const built = await bookingFromQuote(signed, {
    offer: quoted.offer,
    check: { factory: await deps.factory(), registeredKey: await deps.signingKeyOf(held.supplier) },
    ask: at.ask ?? null,
    payee: held.payee,
    settlement: {
      arbiter: held.terms.resolution.arbiter,
      day90SupplierShareBps: held.terms.resolution.day90SupplierShareBps,
    },
  })
  if (!built.ok) return null
  const problem = setupBookingRefreshProblem(prev, built.booked.booking, {
    revision: at.revision,
    now: at.now,
    agentKey: at.agentKey,
    ceilings: await deps.ceilings(),
  })
  return problem ? null : built.booked
}

/**
 * The booking to order for a setup, given the one the folder kept: the kept one when Avow holds the
 * same, or the booking Avow holds when it's a checked refresh of the kept one, as it stood when its
 * quote was built, since it may have lapsed since. That covers a refresh Avow took whose answer
 * never reached the folder, before or after the person approved it. Null when Avow holds another
 * booking that isn't one, which this folder can't order. A setup that holds no booking leaves the
 * kept one as it is.
 */
export async function bookingAvowHolds(
  deps: RefreshCheckDeps,
  request: Pick<SetupRequest, 'terms' | 'bookingRefresh' | 'agentKey'>,
  kept: BookedWant,
): Promise<BookedWant | null> {
  const held = heldOption(request.terms, kept.booking.commitmentId) ?? request.terms.booking
  if (held === undefined || sameSetupBooking(held, kept.booking)) return kept
  const revision = request.bookingRefresh?.revision
  if (held.quote === undefined || revision === undefined || revision === 0) return null
  const taken = await checkedRefresh(
    deps,
    withOption(request.terms, kept.booking),
    held.quote.signed,
    { revision: revision - 1, now: held.quote.signed.message.builtAt, agentKey: request.agentKey },
  )
  return taken && sameSetupBooking(taken.booking, held) ? taken : null
}

/**
 * The booking of a setup's option whose commitment is `commitmentId`, its own booking or one of its
 * alternatives, or undefined when it offers none.
 */
export function heldOption(
  terms: Pick<SetupRequest['terms'], 'booking' | 'alternatives'>,
  commitmentId: string,
): SetupBooking | undefined {
  if (terms.booking !== undefined && sameHex(terms.booking.commitmentId, commitmentId)) {
    return terms.booking
  }
  return terms.alternatives?.find((a) => sameHex(a.booking.commitmentId, commitmentId))?.booking
}

/** A setup's terms with the option whose commitment `booking` keeps replaced by it. */
export function withOption<T extends Pick<SetupRequest['terms'], 'booking' | 'alternatives'>>(
  terms: T,
  booking: SetupBooking,
): T {
  const alt = terms.alternatives?.findIndex((a) =>
    sameHex(a.booking.commitmentId, booking.commitmentId),
  )
  if (terms.alternatives === undefined || alt === undefined || alt < 0) {
    return { ...terms, booking }
  }
  return {
    ...terms,
    alternatives: terms.alternatives.map((a, i) => (i === alt ? { ...a, booking } : a)),
  }
}

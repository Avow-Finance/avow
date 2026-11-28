import {
  type BookingQuote,
  type BookingReason,
  type ComputeOffer,
  commonMismatch,
  computeOffersPath,
  computeOfferTerms,
  type GpuBookingRequest,
  type GpuReservationTerms,
  isFirmOffer,
  offerTakes,
  parseComputeOffers,
  rankBookingQuotes,
  type SandboxDeployment,
} from '@avow-finance/spec'
import type { SandboxSupplier } from './store.js'

/** A GPU quote the agent can put on a card, with what the card says about the offer behind it. */
export interface GpuQuote extends BookingQuote<GpuReservationTerms> {
  /** Whether a booking can't be cancelled at no charge from the moment the supplier listed it. */
  firm: boolean
  /** When the supplier's listing stops standing, in unix seconds. */
  expiry: bigint
}

/** What asking every supplier for a request found. */
export interface GpuQuotes {
  /** The quotes that carry out the request, best first, at most three. */
  quotes: GpuQuote[]
  /** How many quotes the suppliers gave for the window in all, fitting or not. */
  seen: number
  /** The reason most quotes missed the request by, when none fit. */
  missedBy: BookingReason | null
  /** The suppliers that listed nothing the agent could read, by business id. */
  unlisted: string[]
}

/**
 * Asks each supplier the agent may book for its offers over the request's window, builds the terms
 * each offer gives for the count asked, and keeps the quotes that carry out the request, ranked for
 * the card. An offer that lapsed, can't take the count or names another supplier is left out. It
 * signs nothing, sends nothing but the unsigned reads, and picks nothing.
 */
export async function findGpuQuotes(p: {
  request: GpuBookingRequest
  suppliers: readonly SandboxSupplier[]
  deployment: Pick<SandboxDeployment, 'arbiter' | 'day90SupplierShareBps'>
  send: typeof fetch
  now: bigint
}): Promise<GpuQuotes> {
  const { request: r } = p
  const window = { startsAt: r.startAt, deliverBy: r.startAt + r.duration }
  const unlisted: string[] = []
  const all: GpuQuote[] = []
  await Promise.all(
    p.suppliers.map(async (s) => {
      const offers = await listed(s, window, p.send)
      if (offers === null) {
        unlisted.push(s.id)
        return
      }
      for (const { offer, listedAt } of offers) {
        if (offer.expiry <= p.now || !offerTakes(offer, r.count)) continue
        all.push({
          supplier: s.id,
          offer: offer.id,
          terms: computeOfferTerms(offer, r.count, p.deployment),
          firm: isFirmOffer(offer, listedAt),
          expiry: offer.expiry,
        })
      }
    }),
  )
  const quotes = rankBookingQuotes(r, all)
  return {
    quotes,
    seen: all.length,
    missedBy: quotes.length === 0 ? commonMismatch(r, all) : null,
    unlisted: unlisted.sort(),
  }
}

/** A supplier's offers for a window, each with when it was listed, or null when none could be read. */
async function listed(
  s: SandboxSupplier,
  window: { startsAt: bigint; deliverBy: bigint },
  send: typeof fetch,
): Promise<{ offer: ComputeOffer; listedAt: bigint }[] | null> {
  try {
    const answer = await send(`${s.url.replace(/\/+$/, '')}${computeOffersPath(window)}`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const listing = parseComputeOffers(await answer.json().catch(() => null))
    if (!answer.ok || !listing.ok || listing.value.supplier !== s.id) return null
    return listing.value.offers.map((offer) => ({ offer, listedAt: listing.value.listedAt }))
  } catch {
    return null
  }
}

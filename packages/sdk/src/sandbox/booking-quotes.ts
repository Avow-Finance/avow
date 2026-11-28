import {
  type BookingQuote,
  type BookingReason,
  bookingRequestMismatch,
  type ComputeOffer,
  commonMismatch,
  computeOffersPath,
  computeOfferTerms,
  type GpuBookingRequest,
  type GpuReservationTerms,
  isFirmOffer,
  offerTakes,
  parseComputeOffers,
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

/** A supplier that listed nothing for the window, and what it said, when it said anything. */
export interface Unlisted {
  supplier: string
  /** The supplier's own sentence for refusing the window, or null when it gave none. */
  why: string | null
}

/** What asking every supplier for a request found, before the mandate is read. */
export interface GpuQuotes {
  /** Every quote that carries out the request, in no order. */
  fits: GpuQuote[]
  /** How many quotes the suppliers gave for the window in all, fitting or not. */
  seen: number
  /** The reason most quotes missed the request by, when none fit. */
  missedBy: BookingReason | null
  /** The suppliers that listed nothing for the window. */
  unlisted: Unlisted[]
}

/**
 * Asks each supplier the agent may book for its offers over the request's window, builds the terms
 * each offer gives for the count asked, and keeps the quotes that carry out the request. An offer
 * that lapsed or can't take the count is left out. The caller checks each against the mandate and
 * ranks what passes. It signs nothing, sends nothing but the unsigned reads, and picks nothing.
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
  const unlisted: Unlisted[] = []
  const all: GpuQuote[] = []
  await Promise.all(
    p.suppliers.map(async (s) => {
      const read = await listed(s, window, p.send)
      if (!read.ok) {
        unlisted.push({ supplier: s.id, why: read.why })
        return
      }
      for (const { offer, listedAt } of read.offers) {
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
  const fits = all.filter((q) => bookingRequestMismatch(r, q.terms) === null)
  return {
    fits,
    seen: all.length,
    missedBy: fits.length === 0 ? commonMismatch(r, all) : null,
    unlisted: unlisted.sort((a, b) => (a.supplier < b.supplier ? -1 : 1)),
  }
}

/** The most of a supplier's own sentence an answer carries. */
const WHY_MAX = 200

/**
 * A supplier's offers for a window, each with when it was listed, or what the supplier said when
 * it listed none, such as a window too far ahead or too long for it.
 */
async function listed(
  s: SandboxSupplier,
  window: { startsAt: bigint; deliverBy: bigint },
  send: typeof fetch,
): Promise<
  | { ok: true; offers: { offer: ComputeOffer; listedAt: bigint }[] }
  | { ok: false; why: string | null }
> {
  try {
    const answer = await send(`${s.url.replace(/\/+$/, '')}${computeOffersPath(window)}`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const body: unknown = await answer.json().catch(() => null)
    if (!answer.ok) return { ok: false, why: supplierSentence(body) }
    const listing = parseComputeOffers(body)
    if (!listing.ok || listing.value.supplier !== s.id) return { ok: false, why: null }
    const { listedAt } = listing.value
    return { ok: true, offers: listing.value.offers.map((offer) => ({ offer, listedAt })) }
  } catch {
    return { ok: false, why: null }
  }
}

/**
 * The sentence a supplier's refusal carries, as Avow's answers write one, on one line with no
 * hidden mark, or null. It's the supplier's words, and an answer quotes them as such.
 */
function supplierSentence(body: unknown): string | null {
  const error = (body as { error?: { message?: unknown } } | null)?.error
  const message = typeof error?.message === 'string' ? error.message : null
  if (message === null || !/^[\x20-\x7e]{1,500}$/.test(message)) return null
  return message.length > WHY_MAX ? `${message.slice(0, WHY_MAX)}...` : message
}

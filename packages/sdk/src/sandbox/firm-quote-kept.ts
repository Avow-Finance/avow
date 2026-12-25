import {
  type FirmQuote,
  offerVersionId,
  proposedVersion,
  publishedOffer,
  type QuotedBooking,
  quotedBookingJson,
  type ServiceOfferVersion,
  type ServiceOrderRequest,
  type Signed,
  toWire,
} from '@avow-finance/spec'
import { inTurn, readJson, type SandboxStore, write } from './store.js'

/**
 * The firm quotes a selling agent signed, kept in `.avow` until they stop standing. A buyer whose
 * setup landed orders the exact booking its quote fixes, at the quoted price, which is a version of
 * the offer this folder never published, so the agent quotes that order only on a quote it finds
 * here, signed by its own key and still standing, on an offer it still publishes. Nothing else
 * reads them, and a quote kept here grants nothing and holds no capacity.
 */

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * How long a quote is kept after it stops standing, so a funded order it was quoted on can still be
 * accepted while the terms allow.
 */
const KEPT_AFTER = 86_400n

/** The quotes kept, each read whole, leaving out any that can't be read or ended a day ago. */
async function keptQuotes(store: SandboxStore, now: bigint): Promise<QuotedBooking[]> {
  const text = await store.read('firm-quotes')
  const json = text ? readJson(text, 'firm-quotes') : {}
  const quotes = Array.isArray(json.quotes) ? json.quotes : []
  return quotes.flatMap((q) => {
    const read = quotedBookingJson.safeParse(q)
    return read.success && read.data.signed.message.expiry + KEPT_AFTER > now ? [read.data] : []
  })
}

/** Keeps a quote the agent signed, with the offer it's on, and lets go of any that stopped standing. */
export const keepFirmQuote = (
  store: SandboxStore,
  signed: Signed<FirmQuote>,
  offer: ServiceOfferVersion,
  now: bigint,
): Promise<void> =>
  inTurn(store, async () => {
    const kept = await keptQuotes(store, now)
    await write(store, 'firm-quotes', { quotes: [...kept, { offer, signed }] })
  })

/**
 * The folder's own copy of a quote someone else shows it, with the offer it's on, or null when the
 * folder keeps no quote that reads exactly the same and that `signingKey` signed. A caller acts on
 * the copy it kept and never on the one it was shown.
 */
export async function keptFirmQuote(
  store: SandboxStore,
  shown: Signed<FirmQuote>,
  o: { signingKey: string; now: bigint },
): Promise<QuotedBooking | null> {
  // Hex reads the same in either case, and nothing else in a quote differs by case alone.
  const read = (q: Signed<FirmQuote>) => JSON.stringify(toWire(q)).toLowerCase()
  const wanted = read(shown)
  for (const kept of await keptQuotes(store, o.now)) {
    if (!same(kept.signed.message.signingKey, o.signingKey)) continue
    if (read(kept.signed) === wanted) return kept
  }
  return null
}

/**
 * The version an order books when it's the exact booking a kept quote fixes, or null when it isn't
 * one: the offer it's on is still published here, the order's version is that offer at the quote's
 * price and lead time, for the quote's units, built at its moment, under its commitment id and
 * salt, and the quote was signed by `signingKey`. A new order needs the quote still standing at
 * `now`. A funded order the agent already quoted needs only the version, since its own signed
 * agreement holds the terms from then on, so `standing` is false for its acceptance.
 */
export async function firmQuotedVersion(
  store: SandboxStore,
  order: Pick<ServiceOrderRequest, 'offer' | 'quantity' | 'builtAt' | 'commitmentId' | 'salt'>,
  o: {
    published: readonly ServiceOfferVersion[]
    signingKey: string
    now: bigint
    standing: boolean
  },
): Promise<ServiceOfferVersion | null> {
  let ordered: string
  try {
    ordered = offerVersionId(order.offer)
  } catch {
    return null
  }
  for (const { offer, signed } of await keptQuotes(store, o.now)) {
    const q = signed.message
    if (!same(q.signingKey, o.signingKey) || !publishedOffer({ offer }, o.published)) continue
    if (o.standing && q.expiry <= o.now) continue
    const version = proposedVersion(offer, q)
    if (
      offerVersionId(version) === ordered &&
      q.quantity === order.quantity &&
      q.builtAt === order.builtAt &&
      same(q.commitmentId, order.commitmentId) &&
      order.salt !== undefined &&
      same(q.salt, order.salt)
    ) {
      return version
    }
  }
  return null
}

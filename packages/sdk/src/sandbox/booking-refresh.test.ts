import {
  type AvowDomain,
  BOOKING_ACCEPT_MARGIN,
  dollars,
  enforceableTerms,
  type FirmQuote,
  type FirmQuoteAsk,
  firmQuoteTypedData,
  MESSAGE_VERSIONS,
  NO_SETUP_CEILINGS,
  offerVersionId,
  proposedVersion,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SetupBookingRefresh,
  type SetupRequest,
  serviceOfferTerms,
  setupBookingJson,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import { wantBookingRefresher } from './booking-refresh.js'
import type { FirmQuoteAsker, FirmQuoteOutcome } from './firm-quote-buying.js'
import { memoryStore } from './store.js'
import { type BookedWant, loadPendingWant, savePendingWant, wantSetupBuyer } from './want-setup.js'

const NOW = 1_800_000_000n
/** Micros for a dollar amount with cents. */
const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const SELLER = `sandbox-${'7a'.repeat(20)}`
const FACTORY: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'
const COMMITMENT = `0x${'c0'.repeat(32)}` as Hex

const base: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Test H100 hour', summary: 'A test hour of H100 time from a test business.' },
  currency: 'USD',
  unitPrice: usd(2.2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

const seller = privateKeyToAccount(generatePrivateKey())
const agent = privateKeyToAccount(generatePrivateKey())
const PRICE = dollars(2)

/** The seller's signed answer to `ask`, at the price it asked unless `price` says otherwise. */
async function answer(ask: FirmQuoteAsk, price = ask.unitPrice): Promise<FirmQuoteOutcome> {
  const version = proposedVersion(ask.offer, { unitPrice: price, leadTime: ask.leadTime })
  const terms = serviceOfferTerms(version, ask.quantity, ask.builtAt, SETTLEMENT)
  const message: FirmQuote = {
    seller: SELLER,
    signingKey: seller.address,
    baseOffer: offerVersionId(ask.offer),
    buyerKey: agent.address,
    quantity: ask.quantity,
    unitPrice: price,
    leadTime: ask.leadTime,
    builtAt: ask.builtAt,
    commitmentId: ask.commitmentId,
    salt: ask.salt,
    termsHash: termsHash(terms, ask.salt),
    sellerMandate: `0x${'00'.repeat(32)}`,
    expiry: enforceableTerms(terms).acceptBy - BOOKING_ACCEPT_MARGIN,
  }
  return {
    kind: 'quoted',
    quote: {
      type: 'FirmQuote',
      schemaVersion: MESSAGE_VERSIONS.FirmQuote,
      chainId: FACTORY.chainId,
      lock: FACTORY.verifyingContract,
      message,
      signature: await seller.signTypedData(firmQuoteTypedData(message, FACTORY)),
    },
  }
}

/** The booking a quote answering `ask` fixes, as `want` builds it. */
async function bookedFor(ask: FirmQuoteAsk): Promise<BookedWant> {
  const quoted = await answer(ask)
  if (quoted.kind !== 'quoted') throw new Error('unquoted')
  const offer = proposedVersion(ask.offer, quoted.quote.message)
  const terms = serviceOfferTerms(offer, ask.quantity, ask.builtAt, SETTLEMENT)
  // Read as Avow serves it and the folder keeps it, addresses in lower case.
  const read = (b: unknown) => setupBookingJson.parse(JSON.parse(JSON.stringify(toWire(b))))
  return {
    offer,
    quantity: ask.quantity,
    builtAt: ask.builtAt,
    booking: read({
      supplier: SELLER,
      payee: PAYEE,
      category: SERVICE_CATEGORY,
      commitmentId: ask.commitmentId,
      salt: ask.salt,
      terms,
      termsHash: termsHash(terms, ask.salt),
      reserve: enforceableTerms(terms).reserve,
      quote: { offer: ask.offer, signed: quoted.quote },
    }),
  }
}

const firstAsk: FirmQuoteAsk = {
  offer: base,
  quantity: 192,
  unitPrice: PRICE,
  leadTime: HOUR,
  builtAt: NOW,
  commitmentId: COMMITMENT,
  salt: `0x${'51'.repeat(32)}`,
}
const first = await bookedFor(firstAsk)

/** The setup `want` proposed for the first booking, as Avow serves it with `standing`. */
function setup(
  standing: SetupRequest['bookingRefresh'],
  booked: BookedWant = first,
  state: SetupRequest['status'] = { state: 'waiting' },
): SetupRequest {
  const buyer = wantSetupBuyer(first.booking)
  return {
    id: 'ab'.repeat(16),
    kind: 'setup',
    agentKey: agent.address,
    businessId: null,
    requestedAt: NOW + 60n,
    expiresAt: NOW + 60n + 1800n,
    status: state,
    reason: 'new_business',
    basis: { mandate: null },
    terms: {
      business: { legalName: 'Zushi Labs', country: 'JP' },
      label: 'My agent',
      chainId: FACTORY.chainId,
      buyer,
      seller: null,
      reasons: {
        buyer: {
          suppliers: 'The seller quoted this booking.',
          categories: 'Services alone.',
          capPerCommitment: 'The booking.',
          capOpenReserves: 'The booking.',
          expiry: 'Until the reserve comes back.',
        },
        seller: null,
      },
      booking: booked.booking,
      asked: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: dollars(400) },
    },
    ...(standing ? { bookingRefresh: standing } : {}),
  } as SetupRequest
}

/** A refresher over a fresh folder that kept the first booking, with its seller's asks counted. */
async function world(o: { price?: bigint; now?: bigint } = {}) {
  const store = memoryStore()
  await savePendingWant(store, {
    want: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: dollars(400) },
    offer: offerVersionId(base),
    supplier: SELLER,
    booked: first,
  })
  const asks: FirmQuoteAsk[] = []
  const asker: FirmQuoteAsker = {
    buyerKey: agent.address,
    factory: FACTORY,
    ask: async (ask) => {
      asks.push(ask)
      return answer(ask, o.price)
    },
  }
  let salt = 0
  const refresher = wantBookingRefresher({
    store,
    clock: () => o.now ?? NOW + 20n * 60n,
    firmQuote: async () => asker,
    signingKeyOf: async () => seller.address,
    ceilings: async () => NO_SETUP_CEILINGS,
    random: () => `0x${(++salt).toString(16).padStart(64, '0')}` as Hex,
  })
  const sent: SetupBookingRefresh[] = []
  /** Avow taking each refresh it's sent, at the next revision. */
  const take = async (r: SetupBookingRefresh) => {
    sent.push(r)
    return setup({ revision: r.revision + 1, wanted: false }, { ...first, booking: r.booking })
  }
  return { store, asks, sent, refresher, take }
}

describe("refreshing a want setup's booking", () => {
  it('asks the same seller at the same price when the page asks, and keeps the booking Avow took', async () => {
    const w = await world()
    const answered = await w.refresher(setup({ revision: 0, wanted: true }), w.take)
    expect(w.asks).toHaveLength(1)
    const ask = w.asks[0] as FirmQuoteAsk
    expect(ask).toMatchObject({
      quantity: 192,
      unitPrice: PRICE,
      leadTime: HOUR,
      commitmentId: COMMITMENT,
      builtAt: NOW + 20n * 60n,
    })
    expect(ask.salt).not.toBe(firstAsk.salt)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]?.revision).toBe(0)
    expect(answered?.bookingRefresh).toEqual({ revision: 1, wanted: false })
    const kept = await loadPendingWant(w.store)
    expect(kept?.refreshAsked).toBe(0)
    expect(kept?.booked?.builtAt).toBe(NOW + 20n * 60n)
    expect(kept?.booked?.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    expect(kept?.booked?.booking.reserve).toBe(first.booking.reserve)
  })

  it('does nothing on a deployment that says nothing of refreshing, or when the page asks nothing', async () => {
    const w = await world()
    expect(await w.refresher(setup(undefined), w.take)).toBeNull()
    expect(await w.refresher(setup({ revision: 0, wanted: false }), w.take)).toBeNull()
    expect(w.asks).toHaveLength(0)
    expect(w.sent).toHaveLength(0)
  })

  it('asks once for each revision, a restart among it, and never past the most a setup takes', async () => {
    const w = await world()
    await w.refresher(setup({ revision: 0, wanted: true }), w.take)
    // Avow took it, but the same request read again, as one that reached the folder late, asks
    // nothing more.
    expect(await w.refresher(setup({ revision: 0, wanted: true }), w.take)).toBeNull()
    expect(w.asks).toHaveLength(1)
    const capped = await world()
    expect(await capped.refresher(setup({ revision: 3, wanted: true }), capped.take)).toBeNull()
    expect(capped.asks).toHaveLength(0)
  })

  it('sends nothing when the seller quotes another price, a lower one among them', async () => {
    for (const price of [usd(1.9), usd(2.1)]) {
      const w = await world({ price })
      expect(await w.refresher(setup({ revision: 0, wanted: true }), w.take)).toBeNull()
      expect(w.asks).toHaveLength(1)
      expect(w.sent).toHaveLength(0)
    }
  })

  it('sends nothing once the setup stops waiting, or past its deadline', async () => {
    const w = await world()
    const approved = setup({ revision: 0, wanted: true }, first, { state: 'approved', at: NOW })
    expect(await w.refresher(approved, w.take)).toBeNull()
    const late = await world({ now: NOW + 60n + 1800n })
    expect(await late.refresher(setup({ revision: 0, wanted: true }), late.take)).toBeNull()
    expect([...w.asks, ...late.asks]).toHaveLength(0)
  })

  it('sends a deployment with no route for refreshes nothing more', async () => {
    const w = await world()
    const absent = async (): Promise<SetupRequest> => {
      throw new AvowApiError('There is no such route', {
        status: 404,
        reason: 'request.invalid',
        requestId: `0x${'00'.repeat(32)}`,
        definite: true,
      })
    }
    expect(await w.refresher(setup({ revision: 0, wanted: true }), absent)).toBeNull()
    expect(w.asks).toHaveLength(1)
    expect(await w.refresher(setup({ revision: 1, wanted: true }), absent)).toBeNull()
    expect(w.asks).toHaveLength(1)
  })

  it("won't keep an answer that holds another booking than the one sent", async () => {
    const w = await world()
    const other = async () => setup({ revision: 1, wanted: false })
    await expect(w.refresher(setup({ revision: 0, wanted: true }), other)).rejects.toThrow(
      /another setup/,
    )
    expect((await loadPendingWant(w.store))?.booked?.builtAt).toBe(NOW)
  })

  it("keeps Avow's booking when it's a checked refresh of the folder's, and nothing else", async () => {
    const refreshed = await bookedFor({
      ...firstAsk,
      builtAt: NOW + 10n * 60n,
      salt: `0x${'52'.repeat(32)}`,
    })
    const w = await world()
    // Avow took a refresh whose answer never reached the folder.
    await w.refresher(setup({ revision: 1, wanted: false }, refreshed), w.take)
    expect((await loadPendingWant(w.store))?.booked?.builtAt).toBe(NOW + 10n * 60n)
    expect(w.asks).toHaveLength(0)
    // A booking at another price is no refresh of the folder's, so it's neither kept nor refreshed.
    const priced = await bookedFor({
      ...firstAsk,
      unitPrice: usd(1.5),
      builtAt: NOW + 10n * 60n,
      salt: `0x${'53'.repeat(32)}`,
    })
    const v = await world()
    expect(await v.refresher(setup({ revision: 1, wanted: true }, priced), v.take)).toBeNull()
    expect((await loadPendingWant(v.store))?.booked?.builtAt).toBe(NOW)
    expect(v.asks).toHaveLength(0)
  })
})

describe("a booking setup's mandate", () => {
  it('ends late enough for every refresh in the setup window, only for a quoted booking', () => {
    const quoted = wantSetupBuyer(first.booking)
    const { quote: _, ...plain } = first.booking
    const listed = wantSetupBuyer(plain)
    const release = enforceableTerms(first.booking.terms).releaseDate
    expect(listed.expiry).toBe((release / DAY + 1n) * DAY - 1n)
    expect(quoted.expiry).toBeGreaterThanOrEqual(release + 45n * 60n)
  })

  it('drops the headroom only when it alone would pass the lifetime ceiling', () => {
    const release = enforceableTerms(first.booking.terms).releaseDate
    const endOfRelease = (release / DAY + 1n) * DAY - 1n
    const roomy = wantSetupBuyer(first.booking, { now: NOW, ceilings: NO_SETUP_CEILINGS })
    // A ceiling that ends with the release's own day holds the headroom to it, and one a day
    // later lets it run.
    const tight = { ...NO_SETUP_CEILINGS, lifetime: endOfRelease - NOW }
    const held = wantSetupBuyer(first.booking, { now: NOW, ceilings: tight })
    expect(held.expiry).toBe(roomy.expiry > endOfRelease ? endOfRelease : roomy.expiry)
    const loose = { ...NO_SETUP_CEILINGS, lifetime: endOfRelease + DAY - NOW }
    expect(wantSetupBuyer(first.booking, { now: NOW, ceilings: loose }).expiry).toBe(roomy.expiry)
  })
})

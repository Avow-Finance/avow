import {
  dollars,
  enforceableTerms,
  type FirmQuoteAsk,
  NO_SETUP_CEILINGS,
  offerVersionId,
  SETUP_BOOKING_REFRESH_HEADROOM,
  type SetupBookingRefresh,
  type SetupRequest,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import {
  agent,
  answer,
  base,
  bookedFor,
  COMMITMENT,
  DAY,
  FACTORY,
  first,
  firstAsk,
  HOUR,
  NOW,
  PRICE,
  SELLER,
  seller,
  setup,
  usd,
} from '../test/quoted-want.js'
import { wantBookingRefresher } from './booking-refresh.js'
import type { FirmQuoteAsker, FirmQuoteOutcome } from './firm-quote-buying.js'
import { bookingAvowHolds } from './quoted-booking.js'
import { memoryStore } from './store.js'
import { loadPendingWant, savePendingWant, wantSetupBuyer } from './want-setup.js'

/** A refresher over a fresh folder that kept the first booking, with its seller's asks counted. */
async function world(
  o: {
    price?: bigint
    now?: bigint
    /** Who signs the seller's answers, the seller's registered key unless another is named. */
    signer?: typeof seller
    /** The key Avow registered for the seller. */
    registered?: Address
    /** The folder, kept across a restart, or a fresh one. */
    store?: ReturnType<typeof memoryStore>
    /** What the seller's ask does, in place of answering. */
    ask?: (ask: FirmQuoteAsk) => Promise<FirmQuoteOutcome>
    /** Whether Avow names each ask, `ask-1` and so on, and takes its withdrawal. */
    named?: boolean
  } = {},
) {
  const store = o.store ?? memoryStore()
  if (o.store === undefined)
    await savePendingWant(store, {
      want: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: dollars(400) },
      offer: offerVersionId(base),
      supplier: SELLER,
      booked: first,
    })
  const asks: FirmQuoteAsk[] = []
  const withdrawn: string[] = []
  const asker: FirmQuoteAsker = {
    withdraw: async (askId) => {
      withdrawn.push(askId)
      return { kind: 'withdrawn' }
    },
    buyerKey: agent.address,
    factory: FACTORY,
    ask: async (ask) => {
      asks.push(ask)
      if (o.ask) return o.ask(ask)
      const said = await answer(ask, o.price, o.signer)
      return o.named && said.kind === 'quoted' ? { ...said, askId: `ask-${asks.length}` } : said
    },
  }
  let salt = 0
  const refresher = wantBookingRefresher({
    store,
    clock: () => o.now ?? NOW + 20n * 60n,
    firmQuote: async () => asker,
    signingKeyOf: async () => o.registered ?? seller.address,
    ceilings: async () => NO_SETUP_CEILINGS,
    random: () => `0x${(++salt).toString(16).padStart(64, '0')}` as Hex,
  })
  const sent: SetupBookingRefresh[] = []
  /** Avow taking each refresh it's sent, at the next revision. */
  const take = async (r: SetupBookingRefresh) => {
    sent.push(r)
    return setup({ revision: r.revision + 1, wanted: false }, { ...first, booking: r.booking })
  }
  return { store, asks, sent, withdrawn, refresher, take }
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
    expect(kept?.refreshAsked).toEqual({ [COMMITMENT]: 0 })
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

describe('what a refresh never sends', () => {
  it('sends nothing for a quote signed by another key, or by a key Avow never registered', async () => {
    const stranger = privateKeyToAccount(generatePrivateKey())
    const forged = await world({ signer: stranger })
    expect(await forged.refresher(setup({ revision: 0, wanted: true }), forged.take)).toBeNull()
    const unregistered = await world({ registered: stranger.address })
    expect(
      await unregistered.refresher(setup({ revision: 0, wanted: true }), unregistered.take),
    ).toBeNull()
    expect([...forged.asks, ...unregistered.asks]).toHaveLength(2)
    expect([...forged.sent, ...unregistered.sent]).toHaveLength(0)
  })

  it("won't keep an answer for another setup", async () => {
    const w = await world()
    const elsewhere = async (r: SetupBookingRefresh) => ({
      ...(await w.take(r)),
      id: 'cd'.repeat(16),
    })
    await expect(w.refresher(setup({ revision: 0, wanted: true }), elsewhere)).rejects.toThrow(
      /another setup/,
    )
  })

  it("neither asks nor sends where the mandate was cut back and can't hold a refresh", async () => {
    const w = await world()
    const cut = setup({ revision: 0, wanted: true })
    const buyer = cut.terms.buyer
    if (!buyer) throw new Error('A booking setup proposes a buyer')
    const release = enforceableTerms(first.booking.terms).releaseDate
    const held = { ...cut, terms: { ...cut.terms, buyer: { ...buyer, expiry: release } } }
    expect(await w.refresher(held as SetupRequest, w.take)).toBeNull()
    expect(w.asks).toHaveLength(0)
  })
})

describe('the ask a setup of one booking rests on', () => {
  const quoted = async (o: Parameters<typeof world>[0] = {}) => {
    const w = await world({ named: true, ...o })
    const pending = await loadPendingWant(w.store)
    if (!pending) throw new Error('kept')
    await savePendingWant(w.store, { ...pending, options: [{ askId: 'first-ask', booked: first }] })
    return w
  }

  it('is the fresh one once a refresh lands, and the one it replaced is withdrawn', async () => {
    const w = await quoted()
    await w.refresher(setup({ revision: 0, wanted: true }), w.take)
    const kept = await loadPendingWant(w.store)
    expect(kept?.options).toHaveLength(1)
    expect(kept?.options?.[0]?.askId).toBe('ask-1')
    expect(kept?.options?.[0]?.booked.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    expect(kept?.booked?.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    expect(w.withdrawn).toEqual(['first-ask'])
  })

  it('is kept from the first refresh in a folder an earlier release wrote, with its one number', async () => {
    const w = await world({ named: true })
    const text = JSON.parse((await w.store.read('want')) ?? '{}')
    // The setup's own booking was asked for at revision 0 already, so only revision 1 asks again.
    await w.store.write('want', JSON.stringify({ ...text, refreshAsked: 0 }))
    expect((await loadPendingWant(w.store))?.refreshAsked).toEqual({ [COMMITMENT]: 0 })
    expect(await w.refresher(setup({ revision: 0, wanted: true }), w.take)).toBeNull()
    expect(w.asks).toHaveLength(0)
    await w.refresher(setup({ revision: 1, wanted: true }), w.take)
    expect((await loadPendingWant(w.store))?.options?.[0]?.askId).toBe('ask-1')
  })

  it("withdraws a fresh quote that doesn't check, and keeps the one it had", async () => {
    const w = await quoted({ signer: privateKeyToAccount(generatePrivateKey()) })
    expect(await w.refresher(setup({ revision: 0, wanted: true }), w.take)).toBeNull()
    expect(w.withdrawn).toEqual(['ask-1'])
    expect((await loadPendingWant(w.store))?.options?.[0]?.askId).toBe('first-ask')
  })
})

describe('a refresh across a restart', () => {
  it('asks nothing again for a revision a process asked for before it stopped', async () => {
    const store = memoryStore()
    await savePendingWant(store, {
      want: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: usd(400) },
      offer: offerVersionId(base),
      supplier: SELLER,
      booked: first,
    })
    // The process stops while the seller is asked, after it kept the revision it asked for.
    const crashed = await world({
      store,
      ask: async () => {
        throw new Error('The process stopped')
      },
    })
    await expect(
      crashed.refresher(setup({ revision: 0, wanted: true }), crashed.take),
    ).rejects.toThrow(/stopped/)
    expect((await loadPendingWant(store))?.refreshAsked).toEqual({ [COMMITMENT]: 0 })
    // A new process over the same folder asks nothing for that revision.
    const restarted = await world({ store })
    expect(
      await restarted.refresher(setup({ revision: 0, wanted: true }), restarted.take),
    ).toBeNull()
    expect(restarted.asks).toHaveLength(0)
    // It asks once for the next revision the page asks for, from the booking Avow holds.
    const refreshed = await bookedFor({
      ...firstAsk,
      builtAt: NOW + 10n * 60n,
      salt: `0x${'54'.repeat(32)}`,
    })
    const next = await restarted.refresher(
      setup({ revision: 1, wanted: true }, refreshed),
      restarted.take,
    )
    expect(restarted.asks).toHaveLength(1)
    expect(next?.bookingRefresh?.revision).toBe(2)
  })

  it('orders the refresh Avow holds once the person approved it, though the folder never heard', async () => {
    const refreshed = await bookedFor({
      ...firstAsk,
      builtAt: NOW + 10n * 60n,
      salt: `0x${'55'.repeat(32)}`,
    })
    const approved = setup({ revision: 1, wanted: false }, refreshed, {
      state: 'active',
      at: NOW + 12n * 60n,
      transaction: `0x${'ab'.repeat(32)}`,
    })
    const checks = {
      factory: async () => FACTORY,
      signingKeyOf: async () => seller.address,
      ceilings: async () => NO_SETUP_CEILINGS,
    }
    const ordered = await bookingAvowHolds(checks, approved, first)
    expect(ordered?.booking.termsHash).toBe(refreshed.booking.termsHash)
    expect(ordered?.builtAt).toBe(NOW + 10n * 60n)
    // The same booking orders as kept, and one that's no refresh of it orders nothing.
    expect(await bookingAvowHolds(checks, setup({ revision: 0, wanted: false }), first)).toBe(first)
    const priced = await bookedFor({
      ...firstAsk,
      unitPrice: usd(1.5),
      salt: `0x${'56'.repeat(32)}`,
    })
    expect(
      await bookingAvowHolds(checks, setup({ revision: 1, wanted: false }, priced), first),
    ).toBeNull()
  })
})

describe("a booking setup's mandate", () => {
  it('ends late enough for every refresh in the setup window, only for a quoted booking', () => {
    const quoted = wantSetupBuyer(first.booking)
    const { quote: _, ...plain } = first.booking
    const listed = wantSetupBuyer(plain)
    const release = enforceableTerms(first.booking.terms).releaseDate
    expect(listed.expiry).toBe((release / DAY + 1n) * DAY - 1n)
    expect(quoted.expiry).toBeGreaterThanOrEqual(release + SETUP_BOOKING_REFRESH_HEADROOM)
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

describe('refreshing one option of a want setup that offers several', () => {
  const OTHER = `0x${'c2'.repeat(32)}` as Hex
  const altAsk = { ...firstAsk, commitmentId: OTHER, salt: `0x${'52'.repeat(32)}` as Hex }
  const reasons = {
    suppliers: 'The seller quoted this booking.',
    categories: 'Services alone.',
    capPerCommitment: 'The booking.',
    capOpenReserves: 'The booking.',
    expiry: 'Until the reserve comes back.',
  }
  const offering = (
    standing: SetupRequest['bookingRefresh'],
    alt: Awaited<ReturnType<typeof bookedFor>>,
  ): SetupRequest => {
    const s = setup(standing)
    return {
      ...s,
      terms: {
        ...s.terms,
        alternatives: [{ booking: alt.booking, buyer: wantSetupBuyer(alt.booking), reasons }],
      },
    }
  }

  async function optionWorld(o: Parameters<typeof world>[0] = { named: true }) {
    const alt = await bookedFor(altAsk)
    const w = await world(o)
    const pending = await loadPendingWant(w.store)
    if (!pending) throw new Error('kept')
    await savePendingWant(w.store, {
      ...pending,
      options: [
        { askId: 'first-ask', booked: first },
        { askId: 'alt-ask', booked: alt },
      ],
    })
    const take = async (r: SetupBookingRefresh) => {
      w.sent.push(r)
      const s = offering({ revision: r.revision + 1, wanted: false }, alt)
      return {
        ...s,
        terms: {
          ...s.terms,
          alternatives: [{ booking: r.booking, buyer: wantSetupBuyer(alt.booking), reasons }],
        },
      } as SetupRequest
    }
    return { ...w, alt, take }
  }

  it("re-asks the option's own seller under the option's own commitment, and keeps it in its place", async () => {
    const w = await optionWorld()
    const answered = await w.refresher(
      offering({ revision: 0, wanted: true, option: OTHER }, w.alt),
      w.take,
    )
    expect(w.asks).toHaveLength(1)
    expect(w.asks[0]).toMatchObject({ commitmentId: OTHER, unitPrice: PRICE })
    expect(w.sent[0]?.booking.commitmentId).toBe(OTHER)
    expect(answered?.terms.alternatives?.[0]?.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    const kept = await loadPendingWant(w.store)
    // The setup's own booking stays as it was, and the option is replaced in its place.
    expect(kept?.booked?.booking.termsHash).toBe(first.booking.termsHash)
    expect(kept?.options?.[0]?.booked.booking.termsHash).toBe(first.booking.termsHash)
    expect(kept?.options?.[1]?.booked.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    // It rests on the fresh ask, and the one it replaced is withdrawn.
    expect(kept?.options?.map((k) => k.askId)).toEqual(['first-ask', 'ask-1'])
    expect(kept?.options?.[1]?.sent).toBeUndefined()
    expect(w.withdrawn).toEqual(['alt-ask'])
  })

  it("asks for one option after another's seller said nothing, each once a revision", async () => {
    const quiet: Hex[] = []
    const w = await optionWorld({
      ask: async (ask) => {
        if (ask.commitmentId !== OTHER) return answer(ask)
        quiet.push(ask.commitmentId)
        return { kind: 'no_answer' }
      },
    })
    const wants = (option: Hex) => offering({ revision: 0, wanted: true, option }, w.alt)
    expect(await w.refresher(wants(OTHER), w.take)).toBeNull()
    expect(await w.refresher(wants(OTHER), w.take)).toBeNull()
    expect(quiet).toHaveLength(1)
    const own = async (r: SetupBookingRefresh) => {
      const s = offering({ revision: r.revision + 1, wanted: false }, w.alt)
      return { ...s, terms: { ...s.terms, booking: r.booking } } as SetupRequest
    }
    // Still at the same revision, the page can refresh the other seller's booking.
    expect(await w.refresher(wants(COMMITMENT), own)).not.toBeNull()
    expect((await loadPendingWant(w.store))?.refreshAsked).toEqual({ [OTHER]: 0, [COMMITMENT]: 0 })
  })

  it('keeps the fresh ask when Avow took a refresh whose answer never arrived', async () => {
    const w = await optionWorld()
    let took: SetupBookingRefresh | undefined
    const lost = async (r: SetupBookingRefresh): Promise<SetupRequest> => {
      took = r
      throw new Error('The connection dropped')
    }
    expect(
      await w.refresher(offering({ revision: 0, wanted: true, option: OTHER }, w.alt), lost),
    ).toBeNull()
    // Nobody knows yet which quote Avow holds, so neither is withdrawn and both ids are kept.
    expect(w.withdrawn).toEqual([])
    const between = (await loadPendingWant(w.store))?.options?.[1]
    expect(between?.askId).toBe('alt-ask')
    expect(between?.sent?.map((q) => q.askId)).toEqual(['ask-1'])
    if (!took) throw new Error('sent')
    const s = offering({ revision: 1, wanted: true, option: OTHER }, w.alt)
    const holds = {
      ...s,
      terms: {
        ...s.terms,
        alternatives: [{ booking: took.booking, buyer: wantSetupBuyer(w.alt.booking), reasons }],
      },
    } as SetupRequest
    await w.refresher(holds, lost)
    const kept = (await loadPendingWant(w.store))?.options?.[1]
    expect(kept?.askId).toBe('ask-1')
    expect(kept?.booked.booking.termsHash).toBe(took.booking.termsHash)
    // The page asked once more in the same moment, and a quote no fresher than Avow's is withdrawn too.
    expect(w.withdrawn).toEqual(['alt-ask', 'ask-2'])
  })

  it("refreshes the setup's own booking when the page names it, leaving the other option alone", async () => {
    const w = await optionWorld()
    const own = async (r: SetupBookingRefresh) => {
      w.sent.push(r)
      const s = offering({ revision: r.revision + 1, wanted: false }, w.alt)
      return { ...s, terms: { ...s.terms, booking: r.booking } } as SetupRequest
    }
    await w.refresher(offering({ revision: 0, wanted: true, option: COMMITMENT }, w.alt), own)
    expect(w.asks[0]?.commitmentId).toBe(COMMITMENT)
    const kept = await loadPendingWant(w.store)
    expect(kept?.booked?.booking.termsHash).toBe(w.sent[0]?.booking.termsHash)
    expect(kept?.options?.[1]?.booked.booking.termsHash).toBe(w.alt.booking.termsHash)
  })

  it('asks nothing for an option the folder never kept', async () => {
    const w = await optionWorld()
    const named = `0x${'c9'.repeat(32)}` as Hex
    expect(
      await w.refresher(offering({ revision: 0, wanted: true, option: named }, w.alt), w.take),
    ).toBeNull()
    expect(w.asks).toHaveLength(0)
  })
})

import { dollars, type SellerMandate, type ServiceOfferVersion } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { keepAcceptAt, keptAcceptAt, keptAcceptAts } from '../sandbox/accept-at.js'
import { sellerBargainMove } from '../sandbox/seller-bargain.js'
import { memoryStore } from '../sandbox/store.js'
import { listedTranscript } from '../test/offer-search.js'
import { acceptAtNotice, setAcceptAt } from './accept-at.js'
import { readListenArgs } from './listen.js'

const offer: ServiceOfferVersion = {
  ...listedTranscript('sandbox-seller'),
  negotiation: { open: ['unitPrice'], leadTime: null },
}
const mandate = {
  mandateId: `0x${'5a'.repeat(32)}`,
  negotiable: ['unitPrice'],
  limits: [{ category: 'service', item: null, minUnitPrice: dollars(40) }],
} as unknown as SellerMandate

/** A selling agent's folder, with the offers it publishes and the mandate in force, if any. */
function seller(
  o: { published?: ServiceOfferVersion[]; mandate?: SellerMandate | null; off?: boolean } = {},
) {
  const store = memoryStore()
  const signed = o.mandate === undefined ? mandate : o.mandate
  const services = {
    published: async () => o.published ?? [offer],
    sellerStanding: async () =>
      signed
        ? { state: 'in_force', notice: '', chain: { current: { signed: { message: signed } } } }
        : { state: o.off ? 'off' : 'missing', notice: '' },
    setAcceptAt: (item: string, price: bigint | null) => keepAcceptAt(store, item, price),
    keptAcceptAts: () => keptAcceptAts(store),
  } as unknown as Parameters<typeof setAcceptAt>[0] & Parameters<typeof acceptAtNotice>[0]
  return {
    store,
    set: (given: unknown, how?: { asking: boolean }) => setAcceptAt(services, given, how),
    notice: () => acceptAtNotice(services),
  }
}

describe('the accept-at price', () => {
  it('is kept for the offer and moves the agent as set, until none forgets it', async () => {
    const { store, set } = seller()
    const said = await set('45')
    expect(said).toEqual({ said: expect.stringMatching(/is set\. It stays in this agent's own/) })
    // A listener's output goes to a log, so the price is never said back.
    expect(JSON.stringify(said)).not.toContain('45')
    const acceptAt = await keptAcceptAt(store, 'Transcript')
    expect(acceptAt).toBe(dollars(45))
    const answer = (unitPrice: bigint) => {
      const head = {
        side: 'buyer',
        kind: 'propose',
        quantity: 2,
        leadTime: offer.rules.leadTime,
      } as const
      const move = { ...head, unitPrice }
      return sellerBargainMove({
        base: offer,
        moves: [{ move }],
        head: move,
        proposals: 1,
        rules: { proposalsMax: 6 },
        mandate,
        policy: { ...(acceptAt === undefined ? {} : { acceptAt }) },
      })
    }
    expect(answer(dollars(45))).toEqual({ move: 'accept' })
    expect(answer(dollars(30))).toEqual({ move: 'counter', change: { unitPrice: dollars(45) } })
    expect(await set('none')).toEqual({ said: expect.stringMatching(/picks its own/) })
    expect(await keptAcceptAt(store, 'Transcript')).toBeUndefined()
  })

  it.each([
    ['under the lowest price', '39.99', /has to be above the lowest price/],
    ['the lowest price itself', '40', /has to be above the lowest price/],
    ['over the listed price', '50.01', /can't be over your listed \$50/],
    ['no price', 'cheap', /in dollars a unit/],
    ['nothing', '', /in dollars a unit/],
    ['zero', 0, /in dollars a unit/],
  ])('is refused for %s, and nothing is kept', async (_, given, why) => {
    const { store, set } = seller()
    const refused = await set(given)
    expect(refused).toEqual({ stop: expect.stringMatching(why) })
    // The lowest price is never repeated back.
    expect(JSON.stringify(refused)).not.toMatch(/\$40\b/)
    expect(await keptAcceptAt(store, 'Transcript')).toBeUndefined()
  })

  it('is refused where no price can move, or where one price would stand for several offers', async () => {
    const { negotiation: _open, ...fixed } = offer
    const other = { ...offer, item: { ...offer.item, name: 'Summary' } }
    const kept = { ...mandate, negotiable: [] } as unknown as SellerMandate
    expect(await seller({ published: [fixed] }).set(45)).toHaveProperty('stop')
    expect(await seller({ published: [offer, other] }).set(45)).toHaveProperty('stop')
    expect(await seller({ mandate: kept }).set(45)).toHaveProperty('stop')
    // Before a mandate is signed there is no lowest price to hold it to, and the rule does later.
    expect(await seller({ mandate: null }).set(45)).toEqual({
      said: expect.stringMatching(/counts once your administrator signs/),
    })
    // While the agent asks to bargain, a mandate that keeps the price fixed doesn't refuse it.
    expect(await seller({ mandate: kept }).set(45, { asking: true })).toEqual({
      said: expect.stringMatching(/counts once your administrator signs/),
    })
    expect(await seller({ mandate: kept }).set(40, { asking: true })).toHaveProperty('stop')
  })

  it("is refused where a deployment holds no seller's mandates, since only the listed price sells", async () => {
    const { store, set } = seller({ mandate: null, off: true })
    expect(await set(45)).toEqual({ stop: expect.stringMatching(/sells only at the listed price/) })
    expect(await keptAcceptAts(store)).toEqual([])
  })

  it('tells its person when a price they set is no longer used as set, and never the price', async () => {
    const { store, notice } = seller()
    expect(await notice()).toBeNull()
    for (const [price, said] of [
      [dollars(45), null],
      [dollars(40), /isn't used, since your seller's mandate's lowest price/],
      [dollars(39), /isn't used, since your seller's mandate's lowest price/],
      [dollars(60), /over what the offer lists now/],
    ] as const) {
      await keepAcceptAt(store, 'Transcript', price)
      const heard = await notice()
      if (said === null) expect(heard).toBeNull()
      else expect(heard).toMatch(said)
      expect(heard ?? '').not.toMatch(/\$\d/)
    }
    await keepAcceptAt(store, 'Transcript', null)
    await keepAcceptAt(store, 'Old name', dollars(45))
    expect(await notice()).toMatch(/"Old name" isn't used, since no offer published here/)
  })

  it("stops the agent rather than bargain on another price when the kept one can't be read", async () => {
    const { store, set } = seller()
    await store.write('accept-at', '{"prices":[{"item":"Transcript","acceptAt":"-1"}]}')
    await expect(keptAcceptAt(store, 'Transcript')).rejects.toThrow(/can't be read/)
    expect(await set(45)).toHaveProperty('said')
    expect(await keptAcceptAt(store, 'Transcript')).toBe(dollars(45))
  })

  it('is a flag of listen, beside firm quotes', () => {
    expect(readListenArgs([])).toEqual({ policy: {}, acceptAt: null })
    expect(readListenArgs(['--accept-at', '1.80', '--answer-firm-quotes'])).toEqual({
      policy: { firmQuotes: true },
      acceptAt: '1.80',
    })
    for (const args of [['--accept-at'], ['--accept-at', 'low'], ['--price', '2']]) {
      expect(readListenArgs(args)).toHaveProperty('error')
    }
  })
})

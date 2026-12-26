import { dollars, type SellerMandate, type ServiceOfferVersion } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { keepAcceptAt, keptAcceptAt } from '../sandbox/accept-at.js'
import { sellerBargainMove } from '../sandbox/seller-bargain.js'
import { memoryStore } from '../sandbox/store.js'
import { listedTranscript } from '../test/offer-search.js'
import { setAcceptAt } from './accept-at.js'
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
function seller(o: { published?: ServiceOfferVersion[]; mandate?: SellerMandate | null } = {}) {
  const store = memoryStore()
  const signed = o.mandate === undefined ? mandate : o.mandate
  const services = {
    published: async () => o.published ?? [offer],
    sellerStanding: async () =>
      signed
        ? { state: 'in_force', notice: '', chain: { current: { signed: { message: signed } } } }
        : { state: 'missing', notice: '' },
    setAcceptAt: (item: string, price: bigint | null) => keepAcceptAt(store, item, price),
  } as unknown as Parameters<typeof setAcceptAt>[0]
  return { store, set: (given: unknown) => setAcceptAt(services, given) }
}

describe('the accept-at price', () => {
  it('is kept for the offer and moves the agent as set, until none forgets it', async () => {
    const { store, set } = seller()
    expect(await set('45')).toEqual({ said: expect.stringMatching(/accepts \$45 or more a unit/) })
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
    ['under the lowest price', '39.99', /can't be under the lowest price/],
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
    expect(await seller({ mandate: null }).set(45)).toHaveProperty('said')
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

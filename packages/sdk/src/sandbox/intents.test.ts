import { newPurchaseId, SANDBOX_PATHS } from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import { type Hex, toHex } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { avowPurchases } from '../test/avow-purchases.js'
import {
  AlreadyBought,
  type Attempt,
  type BuyingIntent,
  earlierSentence,
  intentDesk,
} from './intents.js'
import { memoryStore, type SandboxStore } from './store.js'

const LOCK = `0x${'b2'.repeat(20)}` as const
const T0 = 1_800_000_000n
const HOUR = 3_600n

let now: bigint
let avow: ReturnType<typeof avowPurchases>
let lock: Map<Hex, Pick<LockedBacking, 'state' | 'acceptBy'>>
let live: Set<string>
let paths: string[]

beforeEach(() => {
  now = T0
  avow = avowPurchases(() => now)
  lock = new Map()
  live = new Set()
  paths = []
})

/** A run of an agent: the folder it works in and the key it signs with. */
function agent(store: SandboxStore = memoryStore(), signer = 'agent-1') {
  const send = avow.asAgent(signer)
  return intentDesk({
    store,
    domain: { chainId: 42431, verifyingContract: LOCK },
    asAgent: (r) => {
      paths.push(r.path)
      return send(r)
    },
    held: async (id) => (lock.get(id) as LockedBacking | undefined) ?? null,
    finalizedTime: async () => now,
    orderLive: async (o) => live.has(o.orderId),
    now: () => now,
  })
}

const id = () => toHex(crypto.getRandomValues(new Uint8Array(32)))
const want = { words: '8 hours of H100 time', quantity: 8 }
const attempt = (change: Partial<Attempt> = {}): Attempt => ({
  ask: { words: null, supplier: 'sandbox-a', item: 'H100 hour', quantity: 8 },
  commitmentId: id(),
  expiresAt: now + 600n,
  order: null,
  ...change,
})
const asked = (intent: BuyingIntent = {}): BuyingIntent => ({ words: want.words, ...intent })
const lands = (c: Hex, state: LockedBacking['state'] = 'accepted') =>
  lock.set(c, { state, acceptBy: now + 900n })
/** What a call that buys hears when the purchase was made already. */
const earlier = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(error instanceof AlreadyBought)) throw new Error(`expected AlreadyBought, got ${error}`)
  return error.earlier
}
/** Buys once, to an accepted reserve on the lock. */
async function bought(desk = agent(), intent = asked()) {
  const a = attempt()
  const { purchaseId } = await desk.begin(a, intent)
  avow.approve(a.commitmentId)
  lands(a.commitmentId)
  return { purchaseId, commitmentId: a.commitmentId }
}

describe('a retry', () => {
  it('reads back the purchase from the same folder, a new folder and a second agent', async () => {
    const store = memoryStore()
    const first = await bought(agent(store))
    for (const desk of [agent(store), agent(), agent(memoryStore(), 'agent-2')]) {
      expect(await earlier(desk.before(want, {}))).toMatchObject({ ...first, state: 'booked' })
      expect(await earlier(desk.begin(attempt(), asked()))).toMatchObject(first)
    }
    expect(avow.purchases).toHaveLength(1)
  })

  it('says who made it, when, and the one step to buy another', async () => {
    const { purchaseId } = await bought()
    const mine = await agent()
      .before(want, {})
      .catch((e: Error) => e.message)
    expect(mine).toMatch(/^You already booked this at \d\d:\d\d\. Nothing new was bought\./)
    expect(mine).toContain(`another set to ${purchaseId}`)
    const theirs = await earlier(agent(memoryStore(), 'agent-2').before(want, {}))
    expect(theirs.yours).toBe(false)
    expect(earlierSentence(theirs, now)).toMatch(/^Another agent of your business already booked/)
    // A day later the clock alone would mislead, so the date comes with it.
    expect(earlierSentence(theirs, now + 86_400n)).toMatch(/already booked this on \w+ \d+ \w+,/)
  })

  it('is a new purchase an hour later', async () => {
    const store = memoryStore()
    await bought(agent(store))
    now += HOUR
    await agent(store).before(want, {})
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases).toHaveLength(2)
  })

  it('goes ahead once the first was cancelled, though the lock still holds it', async () => {
    const store = memoryStore()
    const { commitmentId } = await bought(agent(store))
    avow.settle(commitmentId)
    await agent(store).before(want, {})
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases.filter((p) => !p.closed)).toHaveLength(1)
  })

  it('finds the same goods where the words changed, and not another quantity', async () => {
    await bought()
    const reworded = agent().begin(attempt(), { words: 'GPU time please' })
    expect((await earlier(reworded)).state).toBe('booked')
    const more = attempt({ ask: { ...attempt().ask, quantity: 9 } })
    await agent().begin(more, { words: 'GPU time please' })
    expect(avow.purchases).toHaveLength(2)
  })
})

describe('buying another on purpose', () => {
  it('takes the id the answer gave, and buys one however often the call is sent', async () => {
    const store = memoryStore()
    const { purchaseId } = await bought(agent(store))
    const second = await bought(agent(store), asked({ another: purchaseId }))
    expect(second.purchaseId).not.toBe(purchaseId)
    // The answer was lost, so the same call comes again, here and from a new folder.
    for (const desk of [agent(store), agent()]) {
      const again = await earlier(desk.before(want, { another: purchaseId }))
      expect(again.purchaseId).toBe(second.purchaseId)
      expect(
        (await earlier(desk.begin(attempt(), asked({ another: purchaseId })))).purchaseId,
      ).toBe(second.purchaseId)
    }
    await agent(store).begin(attempt(), asked({ another: second.purchaseId }))
    expect(avow.purchases).toHaveLength(3)
  })

  it('takes the id of a purchase another agent made, past an older one of its own', async () => {
    const store = memoryStore()
    const mine = await bought(agent(store))
    const theirs = await bought(
      agent(memoryStore(), 'agent-2'),
      asked({ another: mine.purchaseId }),
    )
    await agent(store).before(want, { another: theirs.purchaseId })
    await agent(store).begin(attempt(), asked({ another: theirs.purchaseId }))
    expect(avow.purchases).toHaveLength(3)
  })

  it('buys as often as code asks under ids of its own, once for each', async () => {
    const store = memoryStore()
    const purchase = newPurchaseId()
    const first = await bought(agent(store), { purchase })
    expect(first.purchaseId).toBe(purchase)
    await bought(agent(store), { purchase: newPurchaseId() })
    expect((await earlier(agent(store).begin(attempt(), { purchase }))).purchaseId).toBe(purchase)
    expect(avow.purchases).toHaveLength(2)
  })

  it('refuses an id that is none, and both at once', async () => {
    await expect(agent().begin(attempt(), { another: 'yes' })).rejects.toThrow(RangeError)
    const both = { another: newPurchaseId(), purchase: newPurchaseId() }
    await expect(agent().begin(attempt(), both)).rejects.toThrow('never both')
    expect(paths).toEqual([])
  })
})

describe('a run that stopped', () => {
  it('goes on after it kept its attempt and before Avow heard of it', async () => {
    const store = memoryStore()
    const desk = agent(store)
    const a = attempt({ order: { kind: 'service', orderId: 'ab'.repeat(16) } })
    const heard = avow.answer
    // Avow is out of reach as the attempt is registered, so nobody knows whether it was.
    const cut = intentDesk({
      store,
      domain: { chainId: 42431, verifyingContract: LOCK },
      asAgent: async (r) => {
        if (r.path === SANDBOX_PATHS.purchases) throw new Error('no answer')
        return avow.asAgent('agent-1')(r)
      },
      held: async () => null,
      finalizedTime: async () => now,
      orderLive: async () => true,
      now: () => now,
    })
    await expect(cut.begin(a, asked())).rejects.toThrow('no answer')
    expect(heard).toBeDefined()
    // The kept order is carried on, and registered before anything of it is sent.
    live.add('ab'.repeat(16))
    expect(await earlier(desk.before(want, {}))).toMatchObject({
      state: 'under_way',
      order: { orderId: 'ab'.repeat(16) },
    })
    await desk.resume(a.commitmentId)
    expect(avow.purchases).toMatchObject([{ commitmentId: a.commitmentId }])
  })

  it('takes over an attempt no reserve was approved for, which then takes none', async () => {
    const first = attempt()
    const { purchaseId } = await agent().begin(first, asked())
    // The folder is gone, and the same key asks again from another machine.
    const second = attempt()
    expect(await agent().begin(second, asked())).toEqual({ purchaseId, atAvow: true })
    expect(avow.approve(first.commitmentId)).toBe(false)
    expect(avow.approve(second.commitmentId)).toBe(true)
  })

  it('never buys again while an approved reserve may still land', async () => {
    const store = memoryStore()
    const a = attempt()
    await agent(store).begin(a, asked())
    avow.approve(a.commitmentId)
    for (const desk of [agent(store), agent()]) {
      expect((await earlier(desk.before(want, {}))).state).toBe('unsettled')
      expect((await earlier(desk.begin(attempt(), asked()))).state).toBe('unsettled')
    }
    // The transaction lands after all, and the next ask reads it back.
    lands(a.commitmentId, 'reserved')
    expect((await earlier(agent(store).before(want, {}))).state).toBe('awaiting_seller')
  })

  it('buys again once the chain and Avow both show the reserve never landed', async () => {
    const store = memoryStore()
    const a = attempt()
    await agent(store).begin(a, asked())
    avow.approve(a.commitmentId)
    now += 121n
    // The chain shows it before Avow has read it, so the ask waits for Avow and sends nothing.
    expect((await earlier(agent(store).begin(attempt(), asked()))).state).toBe('unsettled')
    avow.settle(a.commitmentId)
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases.filter((p) => !p.closed)).toHaveLength(1)
  })

  it('tells a dropped confirmation from a reserve that can never land', async () => {
    const desk = agent()
    const a = attempt()
    await desk.begin(a, asked())
    avow.approve(a.commitmentId)
    expect(await desk.neverLands(a.commitmentId, now + 900n)).toBe(false)
    now += 120n
    expect(await desk.neverLands(a.commitmentId, now + 780n)).toBe(true)
    lands(a.commitmentId, 'reserved')
    expect(await desk.neverLands(a.commitmentId, now + 780n)).toBe(false)
  })
})

describe('another agent of the business', () => {
  it('is shown a purchase under way, and carries it on only with its id', async () => {
    const { purchaseId } = await agent().begin(attempt(), asked())
    const other = agent(memoryStore(), 'agent-2')
    expect(await earlier(other.before(want, {}))).toMatchObject({
      state: 'under_way',
      yours: false,
    })
    expect(await earlier(other.begin(attempt(), asked()))).toMatchObject({ purchaseId })
    await other.before(want, { purchase: purchaseId })
    expect(await other.begin(attempt(), asked({ purchase: purchaseId }))).toEqual({
      purchaseId,
      atAvow: true,
    })
    expect(avow.purchases).toHaveLength(1)
  })
})

describe('a deployment without the routes', () => {
  it('still buys, and holds a retry from the same folder to its purchase', async () => {
    avow.unserved()
    const store = memoryStore()
    const a = attempt()
    expect(await agent(store).begin(a, asked())).toMatchObject({ atAvow: false })
    lands(a.commitmentId)
    expect((await earlier(agent(store).before(want, {}))).state).toBe('booked')
    // Nothing tells another folder, and nothing says it was told.
    expect(await agent().begin(attempt(), asked())).toMatchObject({ atAvow: false })
  })

  it('starts afresh after an attempt that ended with nothing booked', async () => {
    avow.unserved()
    const store = memoryStore()
    const a = attempt()
    await agent(store).begin(a, asked())
    await agent(store).over(a.commitmentId)
    await agent(store).before(want, {})
  })
})

describe('what Avow refuses', () => {
  it('sends nothing on, and forgets the attempt', async () => {
    const store = memoryStore()
    await expect(
      agent(store).begin(attempt(), asked({ another: newPurchaseId() })),
    ).rejects.toMatchObject({ reason: 'purchase.unknown' })
    await agent(store).before(want, {})
    expect(avow.purchases).toHaveLength(0)
  })
})

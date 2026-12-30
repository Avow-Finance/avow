import {
  discloseSection,
  newPurchaseId,
  parsePurchases,
  purchaseTextKey,
  SANDBOX_PATHS,
} from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import { type Hex, toHex } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import { avowPurchases } from '../test/avow-purchases.js'
import { deployment } from '../test/sandbox-business.js'
import {
  AlreadyBought,
  ANOTHER_LASTS,
  type Attempt,
  type BuyingIntent,
  earlierSentence,
  intentDesk,
  PurchaseUnknown,
} from './intents.js'
import { memoryStore, type SandboxStore } from './store.js'
import { sandboxTerms } from './terms.js'

const LOCK = `0x${'b2'.repeat(20)}` as const
const T0 = 1_800_000_000n
const HOUR = 3_600n

let now: bigint
let avow: ReturnType<typeof avowPurchases>
let lock: Map<Hex, Pick<LockedBacking, 'state' | 'acceptBy'>>
/** The orders Avow can still fund, and with null, the ones it never heard of. */
let live: Map<string, boolean | null>
/** What happens on the chain between the read of its time and the read of the lock. */
let landing: (() => void) | null
let paths: string[]

beforeEach(() => {
  now = T0
  avow = avowPurchases(() => now)
  lock = new Map()
  live = new Map()
  landing = null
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
    finalizedTime: async () => {
      const at = now
      landing?.()
      return at
    },
    orderLive: async (o) => live.get(o.orderId) ?? (live.has(o.orderId) ? null : false),
    now: () => now,
  })
}

const id = () => toHex(crypto.getRandomValues(new Uint8Array(32)))
const want = { words: '8 hours of H100 time', quantity: 8 }
const attempt = (change: Partial<Attempt> = {}): Attempt => ({
  ask: { supplier: 'sandbox-a', item: 'H100 hour', quantity: 8, startsAt: null, place: null },
  commitmentId: id(),
  expiresAt: now + 600n,
  order: null,
  ...change,
})
const asked = (intent: BuyingIntent = {}): BuyingIntent => ({ words: want.words, ...intent })
const lands = (c: Hex, state: LockedBacking['state'] = 'accepted') =>
  lock.set(c, { state, acceptBy: now + 900n })
/** What a call that buys hears when the purchase was made already. */
const stopped = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(error instanceof AlreadyBought)) throw new Error(`expected AlreadyBought, got ${error}`)
  return error
}
const earlier = async (call: Promise<unknown>) => (await stopped(call)).earlier
/** The code an answer gives with the step to ask the person first. */
const codeFrom = async (call: Promise<unknown>) => {
  const { another } = await stopped(call)
  if (another === null) throw new Error('the answer gave no code')
  return another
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

  it('says who made it, when, and to ask the person before another', async () => {
    await bought()
    const mine = await stopped(agent().before(want, {}))
    expect(mine.message).toMatch(
      /^You already booked this at \d\d:\d\d\. Nothing new was bought\. Ask your person whether they want another one as well\./,
    )
    expect(mine.message).toContain(`another set to ${mine.another}`)
    const mineNow = earlierSentence(mine.earlier, now)
    // A day later the clock alone would mislead, so the date comes with it.
    expect(earlierSentence(mine.earlier, now + 86_400n)).not.toBe(mineNow)
    expect(earlierSentence(mine.earlier, now + 86_400n)).toMatch(/booked this on \w+ \d+ \w+,/)
  })

  it('is a new purchase an hour after the seller accepted', async () => {
    const store = memoryStore()
    const { commitmentId } = await bought(agent(store))
    avow.accept(commitmentId)
    await agent(store).accepted(commitmentId)
    now += HOUR - 1n
    await earlier(agent(store).before(want, {}))
    await earlier(agent().before(want, {}))
    now += 1n
    await agent(store).before(want, {})
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases).toHaveLength(2)
  })

  it('counts the hour from the booking, however long its orders took to be answered', async () => {
    for (const served of [true, false]) {
      now = T0
      avow = avowPurchases(() => now)
      if (!served) avow.unserved()
      const store = memoryStore()
      const { purchaseId } = await agent(store).begin(attempt(), asked())
      let last = attempt()
      for (let n = 0; n < 5; n++) {
        now += 600n
        last = attempt()
        await agent(store).begin(last, asked(), purchaseId)
      }
      avow.approve(last.commitmentId)
      lands(last.commitmentId)
      for (const minutes of [5n, 15n, 50n]) {
        const booked = now
        now += minutes * 60n
        for (const desk of served ? [agent(store), agent()] : [agent(store)]) {
          expect((await earlier(desk.before(want, {}))).purchaseId).toBe(purchaseId)
          expect((await earlier(desk.begin(attempt(), asked()))).purchaseId).toBe(purchaseId)
        }
        now = booked
      }
    }
  })

  it('goes ahead once the first was cancelled, though the lock still holds it', async () => {
    const store = memoryStore()
    const { commitmentId } = await bought(agent(store))
    avow.settle(commitmentId)
    await agent(store).before(want, {})
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases.filter((p) => !p.closed)).toHaveLength(1)
  })

  it('is a new purchase for another quantity, start time or place', async () => {
    const at = { startsAt: T0 + 9_000n, place: 'us-east' }
    const goods = (change: object) => attempt({ ask: { ...attempt().ask, ...at, ...change } })
    const desk = agent()
    const first = goods({})
    await desk.begin(first, {})
    avow.approve(first.commitmentId)
    lands(first.commitmentId)
    await earlier(desk.begin(goods({}), {}))
    for (const change of [{ quantity: 9 }, { startsAt: T0 + 9_001n }, { place: 'us-west' }]) {
      await desk.begin(goods(change), {})
    }
    expect(avow.purchases).toHaveLength(4)
  })
})

describe('the same goods asked for in other words', () => {
  const courier = (words: string) => ({ words, quantity: 1 })
  const slot = () =>
    attempt({ ask: { ...attempt().ask, item: 'Courier slot', quantity: 1, supplier: 'sandbox-c' } })

  it('buys nothing, and asks with what was booked, when and from whom', async () => {
    const store = memoryStore()
    const a = slot()
    await agent(store).begin(a, courier('a courier to the airport'))
    avow.approve(a.commitmentId)
    lands(a.commitmentId)
    const osaka = courier('a courier to Osaka')
    for (const desk of [agent(store), agent(), agent(memoryStore(), 'agent-2')]) {
      // The words alone match nothing, so the seller's offer is what brings it up.
      await desk.before(osaka, {})
      const { earlier: at, message, another } = await stopped(desk.begin(slot(), osaka))
      expect(at).toMatchObject({ likeness: 'alike', commitmentId: a.commitmentId })
      expect(message).toMatch(
        /booked 1 × "Courier slot" from sandbox business sandbox-c at \d\d:\d\d\. This request is worded differently, so nothing new was bought\. Ask your person/,
      )
      expect(message).not.toContain('already')
      expect(another).not.toBeNull()
    }
    const another = await codeFrom(agent(store).begin(slot(), osaka))
    await agent(store).before(osaka, { another })
    await agent(store).begin(slot(), { ...osaka, another })
    expect(avow.purchases).toHaveLength(2)
  })

  it('tells one request from another where only the whole line differs', async () => {
    const desk = agent()
    const intent = { words: 'courier', asked: 'a courier to the airport at 3pm' }
    await bought(desk, intent)
    const line = { words: 'courier', asked: 'a courier to Osaka at 5pm' }
    expect((await earlier(desk.before({ words: 'courier', quantity: 8 }, line))).likeness).toBe(
      'alike',
    )
    expect((await earlier(desk.begin(attempt(), intent))).likeness).toBe('same')
    // The line itself never leaves the agent.
    expect(avow.purchases[0]?.ask.asked).toBe(purchaseTextKey(intent.asked))
    expect(JSON.stringify(avow.purchases, (_, v) => String(v))).not.toContain('airport')
  })

  it("never takes the place of this agent's own open order, nor carries it on", async () => {
    const store = memoryStore()
    const order = { kind: 'service', orderId: 'ab'.repeat(16) } as const
    live.set(order.orderId, true)
    await agent(store).begin({ ...slot(), order }, courier('a courier to the airport'))
    const found = await stopped(agent(store).begin(slot(), courier('a courier to Osaka')))
    expect(found.earlier).toMatchObject({ state: 'under_way', likeness: 'alike' })
    expect(found.another).not.toBeNull()
    expect(avow.purchases).toHaveLength(1)
  })
})

describe('buying another on purpose', () => {
  it('takes the code the answer gave, and buys one however often the call is sent', async () => {
    const store = memoryStore()
    const first = await bought(agent(store))
    const another = await codeFrom(agent(store).before(want, {}))
    const second = await bought(agent(store), asked({ another }))
    expect(second.purchaseId).not.toBe(first.purchaseId)
    // The answer was lost, so the same call comes again, and much later too.
    for (const later of [0n, ANOTHER_LASTS, 5n * HOUR]) {
      now += later
      const again = await earlier(agent(store).before(want, { another }))
      expect(again.purchaseId).toBe(second.purchaseId)
      const begun = await earlier(agent(store).begin(attempt(), asked({ another })))
      expect(begun.purchaseId).toBe(second.purchaseId)
    }
    expect(avow.purchases).toHaveLength(2)
  })

  it('takes the word again for a third', async () => {
    const store = memoryStore()
    await bought(agent(store))
    const one = await codeFrom(agent(store).before(want, {}))
    await bought(agent(store), asked({ another: one }))
    const two = await codeFrom(agent(store).before(want, { another: one }))
    await agent(store).before(want, { another: two })
    await agent(store).begin(attempt(), asked({ another: two }))
    expect(avow.purchases).toHaveLength(3)
  })

  it('stands beside a purchase another agent made, past an older one of its own', async () => {
    const store = memoryStore()
    const theirs = memoryStore()
    await bought(agent(store))
    const one = await codeFrom(agent(theirs, 'agent-2').before(want, {}))
    const second = await bought(agent(theirs, 'agent-2'), asked({ another: one }))
    // The newest is shown, so the code stands beside that one.
    lock.delete(avow.purchases[0]?.commitmentId as Hex)
    avow.settle(avow.purchases[0]?.commitmentId as Hex)
    const found = await stopped(agent(store).before(want, {}))
    expect(found.earlier.purchaseId).toBe(second.purchaseId)
    const another = found.another ?? ''
    await agent(store).before(want, { another })
    await agent(store).begin(attempt(), asked({ another }))
    expect(avow.purchases).toHaveLength(3)
  })

  it('buys what the person said yes to, though something else was bought beside the same first', async () => {
    for (const served of [true, false]) {
      avow = avowPurchases(() => now)
      if (!served) avow.unserved()
      const store = memoryStore()
      const at = (startsAt: bigint | null) => attempt({ ask: { ...attempt().ask, startsAt } })
      const buys = async (a: Attempt, intent: BuyingIntent = {}) => {
        await agent(store).begin(a, intent)
        avow.approve(a.commitmentId)
        lands(a.commitmentId)
      }
      await buys(at(null))
      const [ten, eleven] = [now + 36_000n, now + 39_600n]
      await buys(at(ten), { another: await codeFrom(agent(store).begin(at(ten), {})) })
      // The person says yes to 11:00 as well, and gets it at once, never the 10:00 one back.
      const another = await codeFrom(agent(store).begin(at(eleven), {}))
      await buys(at(eleven), { another })
      // The same call again finds the 11:00 one it made.
      const again = await earlier(agent(store).begin(at(eleven), { another }))
      expect(again.ask.startsAt).toBe(eleven)
      if (served) expect(avow.purchases).toHaveLength(3)
    }
  })

  it('stands beside a newer purchase another agent made, with one of its own from this hour', async () => {
    const mine = memoryStore()
    await bought(agent(mine))
    const theirs = memoryStore()
    const beside = await codeFrom(agent(theirs, 'agent-2').begin(attempt(), asked()))
    await bought(agent(theirs, 'agent-2'), asked({ another: beside }))
    // The first answer names this folder's own, and Avow then names the newer one.
    const first = await codeFrom(agent(mine).begin(attempt(), asked()))
    const second = await codeFrom(agent(mine).begin(attempt(), asked({ another: first })))
    await agent(mine).begin(attempt(), asked({ another: second }))
    expect(avow.purchases).toHaveLength(3)
  })

  it('lapses in ten minutes, and then asks again', async () => {
    const store = memoryStore()
    await bought(agent(store))
    const another = await codeFrom(agent(store).before(want, {}))
    now += ANOTHER_LASTS
    const again = await stopped(agent(store).begin(attempt(), asked({ another })))
    expect(again.another).not.toBe(another)
    await expect(agent(store).before(want, { another })).rejects.toBeInstanceOf(AlreadyBought)
    expect(avow.purchases).toHaveLength(1)
  })

  it('is good for the one thing it was given for, its quantity included', async () => {
    const store = memoryStore()
    const nine = attempt({ ask: { ...attempt().ask, quantity: 9 } })
    await agent(store).begin(nine, asked())
    avow.approve(nine.commitmentId)
    lands(nine.commitmentId)
    // The eight come after the nine, so a code read loosely would look past the nine.
    await bought(agent(store))
    const another = await codeFrom(agent(store).before(want, {}))
    // The code for eight buys no second nine.
    const more = attempt({ ask: { ...attempt().ask, quantity: 9 } })
    await earlier(agent(store).before({ ...want, quantity: 9 }, { another }))
    await earlier(agent(store).begin(more, asked({ another })))
    // A code another folder was given counts for nothing here either.
    await earlier(agent().begin(attempt(), asked({ another })))
    expect(avow.purchases).toHaveLength(2)
  })

  it('is offered only where the answer says to ask the person', async () => {
    const store = memoryStore()
    const order = { kind: 'service', orderId: 'ab'.repeat(16) } as const
    live.set(order.orderId, true)
    const a = attempt({ order })
    await agent(store).begin(a, asked())
    const open = await stopped(agent(store).before(want, {}))
    expect(open.earlier.state).toBe('under_way')
    avow.approve(a.commitmentId)
    const landing = await stopped(agent(store).before(want, {}))
    expect(landing.earlier.state).toBe('unsettled')
    for (const answer of [open, landing]) {
      expect(answer.another).toBeNull()
      expect(answer.message).not.toContain('another')
    }
    lands(a.commitmentId, 'reserved')
    const asks = await stopped(agent(store).before(want, {}))
    expect(asks.earlier.state).toBe('awaiting_seller')
    expect(asks.message).toContain('Ask your person')
    expect(asks.another).not.toBeNull()
  })

  it('refuses a word, a purchase id and two ids at once, before anything is read', async () => {
    const [id1, id2] = [newPurchaseId(), newPurchaseId()]
    for (const another of ['yes', id1]) {
      await expect(agent().begin(attempt(), { another })).rejects.toThrow('ask your person')
    }
    const both = { newPurchase: id1, purchase: id2 }
    await expect(agent().begin(attempt(), both)).rejects.toThrow('never both')
    expect(paths).toEqual([])
  })

  it('works beside a purchase made before Avow kept any', async () => {
    const store = memoryStore()
    avow.unserved()
    const first = await bought(agent(store))
    avow.unserved(false)
    const another = await codeFrom(agent(store).before(want, {}))
    await agent(store).before(want, { another })
    const second = await bought(agent(store), asked({ another }))
    expect(second.purchaseId).not.toBe(first.purchaseId)
    const again = await earlier(agent(store).before(want, { another }))
    expect(again.purchaseId).toBe(second.purchaseId)
    expect(avow.purchases).toHaveLength(1)
  })
})

describe('an id of its own', () => {
  it('buys as often as code asks, once for each', async () => {
    const store = memoryStore()
    const newPurchase = newPurchaseId()
    const first = await bought(agent(store), { newPurchase })
    expect(first.purchaseId).toBe(newPurchase)
    await bought(agent(store), { newPurchase: newPurchaseId() })
    const again = await earlier(agent(store).begin(attempt(), { newPurchase }))
    expect(again.purchaseId).toBe(newPurchase)
    expect(avow.purchases).toHaveLength(2)
  })

  it('is refused as one to carry on when nobody opened it, on every deployment', async () => {
    for (const served of [true, false]) {
      avow = avowPurchases(() => now)
      if (!served) avow.unserved()
      const store = memoryStore()
      await bought(agent(store))
      const purchase = newPurchaseId()
      await expect(agent(store).before(want, { purchase })).rejects.toBeInstanceOf(PurchaseUnknown)
      const begun = agent(store).begin(attempt(), asked({ purchase }))
      await expect(begun).rejects.toMatchObject({ reason: 'purchase.unknown' })
      expect(avow.purchases).toHaveLength(served ? 1 : 0)
    }
  })

  it('carries on nothing but the thing it was opened for', async () => {
    const store = memoryStore()
    const { purchaseId } = await agent(store).begin(attempt(), asked())
    const other = attempt({ ask: { ...attempt().ask, item: 'Interview' } })
    const begun = agent(store).begin(other, { purchase: purchaseId })
    await expect(begun).rejects.toThrow('was for something else')
    expect(avow.purchases[0]?.commitmentId).not.toBe(other.commitmentId)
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
    live.set('ab'.repeat(16), true)
    expect(await earlier(desk.before(want, {}))).toMatchObject({
      state: 'under_way',
      order: { orderId: 'ab'.repeat(16) },
    })
    await desk.resume(a.commitmentId)
    expect(avow.purchases).toMatchObject([{ commitmentId: a.commitmentId }])
  })

  it('carries on an order still on its way to Avow, and starts afresh once it lapsed', async () => {
    for (const kind of ['service', 'thread'] as const) {
      const store = memoryStore()
      const orderId = newPurchaseId()
      const ask = { ...attempt().ask, item: `Item by ${kind}` }
      await agent(store).begin(attempt({ ask, order: { kind, orderId } }), {})
      // Another run of the folder kept the order and is sending it, so Avow hasn't heard of it.
      const kept = [{ orderId }]
      if (kind === 'service') await store.write('services', JSON.stringify({ buying: kept }))
      else await store.write('threads', JSON.stringify({ threads: kept }))
      live.set(orderId, null)
      expect(await stopped(agent(store).begin(attempt({ ask }), {}))).toMatchObject({
        another: null,
        earlier: { state: 'under_way', order: { kind, orderId } },
      })
      now += 601n
      await agent(store).begin(attempt({ ask }), {})
      // One the folder doesn't keep was never sent, so nothing waits for it.
      const gone = { ...ask, item: `Another by ${kind}` }
      const lost = newPurchaseId()
      live.set(lost, null)
      const unsent = attempt({ ask: gone, order: { kind, orderId: lost } })
      await agent(store).begin(unsent, {})
      await agent(store).begin(attempt({ ask: gone }), {})
    }
  })

  it('keeps an attempt whose answer from Avow could not be read', async () => {
    const store = memoryStore()
    const a = attempt()
    const send = avow.asAgent('agent-1')
    const desk = intentDesk({
      store,
      domain: { chainId: 42431, verifyingContract: LOCK },
      asAgent: async (r) => {
        await send(r)
        const details = { status: 200, reason: null, requestId: id(), definite: true }
        throw new AvowApiError("Avow's answer can't be used", details)
      },
      held: async () => null,
      finalizedTime: async () => now,
      orderLive: async () => false,
      now: () => now,
    })
    await expect(desk.begin(a, asked())).rejects.toThrow("can't be used")
    expect(await desk.idOf(a.commitmentId)).not.toBeNull()
    expect(avow.purchases).toHaveLength(1)
  })

  it('takes over an attempt no reserve was approved for, which then takes none', async () => {
    const first = attempt()
    const { purchaseId } = await agent().begin(first, asked())
    // The folder is gone, and the same key asks again from another machine.
    const second = attempt()
    await agent().before(want, {})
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

  it('buys again once the chain shows the reserve never landed, before Avow has read it', async () => {
    for (const store of [memoryStore(), null]) {
      now = T0
      avow = avowPurchases(() => now)
      const kept = store ?? memoryStore()
      const a = attempt()
      await agent(kept).begin(a, asked())
      avow.approve(a.commitmentId)
      const retry = () => agent(store ?? memoryStore())
      // The approval has ended, and a node running behind could still miss a reserve that landed.
      now += 179n
      expect((await earlier(retry().begin(attempt(), asked()))).state).toBe('unsettled')
      now += 1n
      await retry().before(want, {})
      const b = attempt()
      const second = await retry().begin(b, asked())
      expect(avow.purchases).toHaveLength(2)
      // It's one purchase again, however often the ask comes now.
      avow.approve(b.commitmentId)
      lands(b.commitmentId)
      expect((await earlier(retry().begin(attempt(), asked()))).purchaseId).toBe(second.purchaseId)
      expect(avow.purchases).toHaveLength(2)
    }
  })

  it('finds one that was booked behind a newer one that never landed', async () => {
    const mine = memoryStore()
    const first = await bought(agent(mine))
    const another = await codeFrom(agent(mine).begin(attempt(), asked()))
    const second = attempt()
    await agent(mine).begin(second, asked({ another }))
    avow.approve(second.commitmentId)
    now += 200n
    // Another agent asks on a path that opens its purchase with no read of the list first.
    const desk = agent(memoryStore(), 'agent-2')
    const found = await stopped(desk.begin(attempt(), asked()))
    expect(found.earlier).toMatchObject({ ...first, state: 'booked' })
    // Once its person says yes, the one that never landed stops nothing.
    await desk.begin(attempt(), asked({ another: found.another as string }))
  })

  it('finds a reserve that lands between the two reads of the chain', async () => {
    const a = attempt()
    await agent().begin(a, asked())
    avow.approve(a.commitmentId)
    now += 500n
    landing = () => lands(a.commitmentId)
    const found = await earlier(agent(memoryStore(), 'agent-2').begin(attempt(), asked()))
    expect(found.state).toBe('booked')
  })

  it('never calls a reserve booked that was released with no sign the seller accepted', async () => {
    for (const served of [true, false]) {
      avow = avowPurchases(() => now)
      if (!served) avow.unserved()
      const store = memoryStore()
      const { commitmentId } = await bought(agent(store))
      lands(commitmentId, 'released')
      const { earlier: unknown, message } = await stopped(agent(store).begin(attempt(), asked()))
      expect(unknown).toMatchObject({ state: 'ended', accepted: false })
      expect(message).not.toContain('booked')
      expect(message).toContain('Nothing here shows the seller accepted it.')
      // Whoever saw the seller accept, this folder or Avow, says so.
      if (served) avow.accept(commitmentId)
      else await agent(store).accepted(commitmentId)
      const known = await stopped(agent(store).begin(attempt(), asked()))
      expect(known.earlier.accepted).toBe(true)
      expect(known.message).toMatch(
        /^You booked this .+, and the reserve has been released since\./,
      )
      now += 90_000n
    }
  })

  it('says so when the reserve of a purchase named by its id never landed', async () => {
    const newPurchase = newPurchaseId()
    const a = attempt()
    await agent().begin(a, { newPurchase })
    avow.approve(a.commitmentId)
    now += 200n
    const found = await stopped(agent().begin(attempt(), { newPurchase }))
    expect(found.earlier.state).toBe('never_landed')
    expect(found.message).toContain('nothing was booked')
    expect(found.message).not.toContain('may still land')
    expect(found.another).toBeNull()
  })

  it('goes ahead past a reserve its seller never accepted', async () => {
    const store = memoryStore()
    const a = attempt()
    await agent(store).begin(a, asked())
    avow.approve(a.commitmentId)
    lands(a.commitmentId, 'reserved')
    now += 959n
    expect((await earlier(agent(store).before(want, {}))).state).toBe('awaiting_seller')
    now += 1n
    await agent(store).before(want, {})
    await agent(store).begin(attempt(), asked())
    expect(avow.purchases).toHaveLength(2)
  })

  it('tells a dropped confirmation from a reserve that can never land', async () => {
    const desk = agent()
    const a = attempt()
    await desk.begin(a, asked())
    avow.approve(a.commitmentId)
    expect(await desk.neverLands(a.commitmentId, now + 900n)).toBe(false)
    now += 180n
    expect(await desk.neverLands(a.commitmentId, now + 780n)).toBe(true)
    // The approval's own end says so even once the folder let the purchase go.
    await desk.over(a.commitmentId)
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
      // It hears what's bought, when and from whom, and never the words of the want.
      ask: { words: null, item: 'H100 hour', supplier: 'sandbox-a' },
      at: now,
    })
    const said = await stopped(other.before(want, {}))
    expect(said.message).toMatch(
      /^Another agent of your business already ordered 8 × "H100 hour" from sandbox business sandbox-a at/,
    )
    expect(await earlier(other.begin(attempt(), asked()))).toMatchObject({ purchaseId })
    await other.before(want, { purchase: purchaseId })
    expect(await other.begin(attempt(), asked({ purchase: purchaseId }))).toEqual({
      purchaseId,
      atAvow: true,
    })
    expect(avow.purchases).toHaveLength(1)
    // Carrying it on gives it the purchase, and never the words the first agent's person used.
    const send = avow.asAgent('agent-2')
    const listed = await send({
      domain: { chainId: 42431, verifyingContract: LOCK },
      path: SANDBOX_PATHS.purchasesRecent,
      body: { purchaseId: null },
      read: parsePurchases,
    })
    expect(listed[0]).toMatchObject({ yours: true, ask: { words: null } })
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

  // The folder alone stands between a retry and a second purchase here, so each rule is held to it.
  it('never buys beside a reserve that may still land', async () => {
    avow.unserved()
    const store = memoryStore()
    const a = attempt()
    await agent(store).begin(a, asked())
    const resource = { gpu: 'H100', count: 1, hours: 1 }
    const terms = sandboxTerms({ deployment, resource, reserve: 10_000_000n, now })
    const subject = discloseSection(terms, id(), 'subject')
    await agent(store).agreed(a.commitmentId, { termsHash: id(), subject, acceptBy: now + 900n })
    now += 959n
    expect((await earlier(agent(store).begin(attempt(), asked()))).state).toBe('unsettled')
    now += 1n
    await agent(store).begin(attempt(), asked())
  })

  it('takes a lapsed code for nothing', async () => {
    avow.unserved()
    const store = memoryStore()
    const first = await bought(agent(store))
    const another = await codeFrom(agent(store).before(want, {}))
    now += ANOTHER_LASTS
    const again = await earlier(agent(store).begin(attempt(), asked({ another })))
    expect(again.purchaseId).toBe(first.purchaseId)
  })

  it('reads back a purchase named by its id, booked or with its order open', async () => {
    avow.unserved()
    const store = memoryStore()
    const newPurchase = newPurchaseId()
    const order = { kind: 'service', orderId: 'ab'.repeat(16) } as const
    live.set(order.orderId, true)
    const a = attempt({ order })
    await agent(store).begin(a, { newPurchase })
    const open = await earlier(agent(store).begin(attempt(), { newPurchase }))
    expect(open).toMatchObject({ state: 'under_way', order })
    lands(a.commitmentId)
    const booked = await earlier(agent(store).begin(attempt(), { newPurchase }))
    expect(booked).toMatchObject({ state: 'booked', commitmentId: a.commitmentId })
  })

  it('counts the hour from when the folder saw the seller accept', async () => {
    avow.unserved()
    const store = memoryStore()
    const { commitmentId } = await bought(agent(store))
    now += 3_000n
    await agent(store).accepted(commitmentId)
    now += HOUR - 1n
    expect((await earlier(agent(store).before(want, {}))).at).toBe(T0 + 3_000n)
    now += 1n
    await agent(store).before(want, {})
  })
})

describe('what Avow refuses', () => {
  it('sends nothing on, and forgets the attempt', async () => {
    const store = memoryStore()
    const newPurchase = newPurchaseId()
    const first = await agent().begin(attempt(), asked({ newPurchase }))
    // Avow closed that purchase for a later one of the same thing.
    Object.assign(avow.purchases[0] ?? {}, { closed: true })
    await expect(
      agent(store).begin(attempt(), asked({ newPurchase: first.purchaseId })),
    ).rejects.toMatchObject({ reason: 'purchase.superseded' })
    expect(await agent(store).standing(first.purchaseId)).toEqual({ standing: null })
    await agent(store).before(want, {})
  })
})

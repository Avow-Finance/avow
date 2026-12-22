import {
  dollars,
  newPurchaseId,
  parseApiAuthorization,
  parseServiceOrder,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceOrderRequest,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AvowApiError } from '../http.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { avowPurchases } from '../test/avow-purchases.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { AlreadyBought, PurchaseUnsettled } from './intents.js'
import type { SandboxStore } from './store.js'

/** What the business's one lock holds, by commitment, whichever agent or folder reads it. */
const lock = new Map<Hex, { state: string; acceptBy: bigint }>()
const commits = vi.fn()
const clock = () => BigInt(Math.floor(Date.now() / 1000))

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async (id: Hex) => lock.get(id) ?? null,
      finalizedTime: async () => clock(),
      commit: commits,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})

const { sandboxServices } = await import('./services.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const FUNDED = `0x${'aa'.repeat(32)}` as Hex
const MANDATE = `0x${'cd'.repeat(32)}`

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 86_400n,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 7_200n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 604_800n },
  },
} as const
const offer: ServiceOfferVersion = { ...draft, supplier: SELLER }

/** One Avow for every folder: the mailbox, the purchases and a seller that quotes on sight. */
async function sandbox() {
  const avow = avowPurchases(clock)
  const orders = new Map<string, Record<string, unknown>>()
  const seller = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const sent: ServiceOrderRequest[] = []
  /** Paths whose answer is lost on the way back, once each. */
  const lost = new Set<string>()
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    const headers = init?.headers as Record<string, string>
    const signed = parseApiAuthorization(headers.authorization ?? '')
    const signer = signed?.signer.toLowerCase() ?? ''
    try {
      const answered = avow.answer(path, body, signer)
      if (answered) return json(answered)
    } catch (error) {
      if (!(error instanceof AvowApiError)) throw error
      return json({ error: { reason: error.reason, message: error.message } }, error.status)
    }
    if (path === SANDBOX_PATHS.serviceOrders) {
      if (!orders.has(body.orderId)) {
        sent.push(body)
        orders.set(body.orderId, {
          ...body,
          buyer: {
            businessId: BUYER,
            account: LOCK,
            lock: LOCK,
            chainId: deployment.chainId,
            mandateHash: MANDATE,
          },
          requestedAt: String(clock()),
          status: 'requested',
        })
        const waiting = parseServiceOrder(orders.get(body.orderId))
        if (!waiting) throw new Error("the mailbox's order didn't parse")
        await selling.sell(waiting)
      }
      return json(orders.get(body.orderId))
    }
    const id = path.split('/').find((part) => orders.has(part)) ?? ''
    const order = orders.get(id)
    if (!order) return json({ error: { reason: 'order.unknown', message: 'No order' } }, 404)
    if (path.endsWith('/quote')) Object.assign(order, { status: 'quoted', quote: body })
    if (path.endsWith('/reserved')) {
      const reserve = { ...body, amount: String(dollars(50)), acceptBy: String(clock() + 600n) }
      Object.assign(order, { status: 'accepted', reserve, acceptedIn: FUNDED })
      lock.set(order.commitmentId as Hex, { state: 'accepted', acceptBy: clock() + 600n })
      if (lost.delete('/reserved')) throw new Error('the answer was lost')
    }
    return json(order)
  }) as typeof globalThis.fetch
  const selling = await sandboxServices({ store: seller.store, fetch })
  await selling.publish(draft)
  return {
    avow,
    sent,
    folder: async () =>
      (await folderWithAgent(BUYER, { suppliers: [SELLER], categories: [SERVICE_CATEGORY] })).store,
    agent: (store: SandboxStore) => sandboxServices({ store, fetch }),
  }
}

/** Avow approves the reserve for a current attempt and the transaction lands, as `commit` does. */
const landing =
  (s: Awaited<ReturnType<typeof sandbox>>) => async (q: { agreement: { commitmentId: Hex } }) => {
    const { commitmentId } = q.agreement
    if (!s.avow.approve(commitmentId)) {
      return { ok: false, reason: 'purchase.superseded', layer: 'avow' }
    }
    lock.set(commitmentId, { state: 'reserved', acceptBy: clock() + 900n })
    return { ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] }
  }

beforeEach(() => {
  lock.clear()
  commits.mockReset()
  vi.restoreAllMocks()
})

const units = { offer, quantity: 2, pollEvery: 1 } as const

describe('an order bought once', () => {
  it('is read back with its receipt when the same order comes again', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const store = await s.folder()
    expect((await (await s.agent(store)).buy(units)).ok).toBe(true)
    // A new process on the folder, and a fresh folder of another agent of the business.
    for (const [folder, yours] of [
      [store, true],
      [await s.folder(), false],
    ] as const) {
      const error = await (await s.agent(folder)).buy(units).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(AlreadyBought)
      expect((error as AlreadyBought).earlier).toMatchObject({ state: 'booked', yours })
    }
    const again = await (await s.agent(store)).order(units).catch((e: Error) => e.message)
    expect(again).toMatch(/already booked this at \d\d:\d\d\. Here's the receipt: http\S+#receipt=/)
    expect(s.sent).toHaveLength(1)
    expect(commits).toHaveBeenCalledTimes(1)
  })

  it('is bought again at one word, and once for each id code gives it', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const agent = await s.agent(await s.folder())
    const first = await agent.buy(units)
    const another = (await agent.purchaseId(first.order.commitmentId)) ?? ''
    expect((await agent.buy({ ...units, another })).ok).toBe(true)
    await expect(agent.buy({ ...units, another })).rejects.toBeInstanceOf(AlreadyBought)
    const purchase = newPurchaseId()
    expect((await agent.buy({ ...units, purchase })).ok).toBe(true)
    await expect(agent.buy({ ...units, purchase })).rejects.toBeInstanceOf(AlreadyBought)
    expect(s.sent).toHaveLength(3)
  })
})

describe('a run that stops part way', () => {
  it('carries its order on once it was sent, and opens no second', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const store = await s.folder()
    const placed = await (await s.agent(store)).order(units)
    const next = await s.agent(store)
    // Asking afresh finds the open order, and resuming funds it.
    await expect(next.order(units)).rejects.toThrow(/still open|under way/)
    expect((await next.buy({ resume: placed.orderId, pollEvery: 1 })).ok).toBe(true)
    expect(s.sent).toHaveLength(1)
  })

  it('never reports a reserve that may still land as refused, and never orders beside it', async () => {
    const s = await sandbox()
    const store = await s.folder()
    // Avow approved the reserve, and the process died before it saw the transaction land.
    commits.mockImplementationOnce(async (q: { agreement: { commitmentId: Hex } }) => {
      s.avow.approve(q.agreement.commitmentId)
      throw new Error('the process stopped')
    })
    const first = await s.agent(store)
    await expect(first.buy(units)).rejects.toThrow('the process stopped')
    const [kept] = await first.unfinished()
    if (!kept) throw new Error('the folder kept no order')
    // The restarted run asks for the reserve again, and an Avow from before the fix says replayed.
    commits.mockResolvedValue({ ok: false, reason: 'message.replayed', layer: 'avow' })
    const next = await s.agent(store)
    const resumed = next.buy({ resume: kept.orderId, pollEvery: 1 })
    await expect(resumed).rejects.toBeInstanceOf(PurchaseUnsettled)
    expect(await next.unfinished()).toHaveLength(1)
    // Another folder of the business hears the same, and orders nothing.
    const elsewhere = (await s.agent(await s.folder())).buy(units)
    await expect(elsewhere).rejects.toMatchObject({ earlier: { state: 'unsettled' } })
    // The first transaction lands after all, and the order is seen through to one commitment.
    lock.set(kept.commitmentId, { state: 'reserved', acceptBy: clock() + 900n })
    expect((await next.buy({ resume: kept.orderId, pollEvery: 1 })).ok).toBe(true)
    expect(s.sent).toHaveLength(1)
    expect(lock.size).toBe(1)
  })

  it('says refused once the chain shows the reserve never can land, and may then buy again', async () => {
    const s = await sandbox()
    const store = await s.folder()
    commits.mockImplementationOnce(async (q: { agreement: { commitmentId: Hex } }) => {
      s.avow.approve(q.agreement.commitmentId, 0n)
      s.avow.settle(q.agreement.commitmentId)
      return { ok: false, reason: 'message.replayed', layer: 'avow' }
    })
    const agent = await s.agent(store)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    const now = clock()
    // Settled as over, Avow gives no approval's end, so the seller's deadline is the last word.
    await expect(agent.buy(units)).rejects.toBeInstanceOf(PurchaseUnsettled)
    vi.spyOn(Date, 'now').mockReturnValue(Number(now + 1_000n) * 1000)
    const [kept] = await agent.unfinished()
    commits.mockResolvedValue({ ok: false, reason: 'message.replayed', layer: 'avow' })
    const ended = await agent.buy({ resume: kept?.orderId ?? '', pollEvery: 1 })
    expect(ended).toMatchObject({ ok: false, reason: 'chain.reserve_missing' })
    commits.mockImplementation(landing(s))
    expect((await agent.buy(units)).ok).toBe(true)
    expect(lock.size).toBe(1)
  })
})

describe('two at once', () => {
  it('buy one between two runs of one folder', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const store = await s.folder()
    const runs = [await s.agent(store), await s.agent(store)]
    const ended = await Promise.allSettled(runs.map((r) => r.buy(units)))
    expect(ended.filter((e) => e.status === 'fulfilled')).toHaveLength(1)
    expect(s.sent).toHaveLength(1)
    expect(lock.size).toBe(1)
  })

  it('fund one between two machines with the same key', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const one = await s.folder()
    // The same folder copied to a second machine before either bought anything.
    const items = new Map<string, string>()
    const agentItem = await one.read('agent')
    if (agentItem) items.set('agent', agentItem)
    const two: SandboxStore = {
      read: async (i) => items.get(i) ?? null,
      write: async (i, text) => void items.set(i, text),
    }
    const placed = await (await s.agent(one)).order(units)
    expect((await (await s.agent(two)).buy(units)).ok).toBe(true)
    // The first machine's order gave way, so it reserves nothing and hears why.
    const late = (await s.agent(one)).buy({ resume: placed.orderId, pollEvery: 1 })
    await expect(late).rejects.toMatchObject({ reason: 'purchase.superseded' })
    expect(lock.size).toBe(1)
    await expect((await s.agent(one)).buy(units)).rejects.toMatchObject({
      earlier: { state: 'booked', yours: true },
    })
  })
})

describe('a deployment without the routes', () => {
  it('buys as before, and reads a retry back from the folder alone', async () => {
    const s = await sandbox()
    s.avow.unserved()
    commits.mockImplementation(async (q: { agreement: { commitmentId: Hex } }) => {
      lock.set(q.agreement.commitmentId, { state: 'reserved', acceptBy: clock() + 900n })
      return { ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] }
    })
    const store = await s.folder()
    expect((await (await s.agent(store)).buy(units)).ok).toBe(true)
    await expect((await s.agent(store)).buy(units)).rejects.toMatchObject({
      earlier: { state: 'booked', receipt: expect.stringContaining('#receipt=') },
    })
    expect((await (await s.agent(await s.folder())).buy(units)).ok).toBe(true)
  })
})

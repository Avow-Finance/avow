import { newPurchaseId, SANDBOX_PATHS } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sameKeyElsewhere } from '../test/killed-process.js'
import { LOCK } from '../test/sandbox-business.js'
import { FUNDED, offer, sharedSandbox } from '../test/shared-sandbox.js'
import { AlreadyBought, PurchaseUnknown, PurchaseUnsettled } from './intents.js'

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
      signsOnly: async () => false,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})

// The buyer's mandate check of a thread's terms reads Avow and the chain.
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({ checkOrder: async () => ({ passes: true }) }),
}))

const { sandboxServices } = await import('./services.js')

const sandbox = () => sharedSandbox({ sandboxServices, lock, clock })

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
    expect((await agent.buy(units)).ok).toBe(true)
    const again = (await agent.buy(units).catch((e: unknown) => e)) as AlreadyBought
    const another = again.another ?? ''
    expect((await agent.buy({ ...units, another })).ok).toBe(true)
    await expect(agent.buy({ ...units, another })).rejects.toBeInstanceOf(AlreadyBought)
    const newPurchase = newPurchaseId()
    expect((await agent.buy({ ...units, newPurchase })).ok).toBe(true)
    await expect(agent.buy({ ...units, newPurchase })).rejects.toBeInstanceOf(AlreadyBought)
    expect(s.sent).toHaveLength(3)
  })

  it('sends nothing under a purchase id nobody opened, whichever way it is asked for', async () => {
    const s = await sandbox()
    commits.mockImplementation(landing(s))
    const agent = await s.agent(await s.folder())
    expect((await agent.buy(units)).ok).toBe(true)
    const purchase = newPurchaseId()
    const want = { what: 'Transcript', quantity: 2, deliverBy: clock() + 300_000n, maxTotal: 1n }
    for (const call of [
      () => agent.order({ ...units, purchase }),
      () => agent.buy({ ...units, purchase }),
      () => agent.openThread({ offer, quantity: 2, purchase }),
      () => agent.negotiate({ offer, quantity: 2, purchase }),
      () => agent.checkWant(want, { purchase }),
      () => agent.want(want, { purchase }),
      () => agent.want(want, { purchase, tender: true }),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(PurchaseUnknown)
    }
    expect(s.sent).toHaveLength(1)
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
    // Any other refusal says no more about the reserve Avow approved before it.
    commits.mockResolvedValue({ ok: false, reason: 'message.expired', layer: 'avow' })
    const refused = next.buy({ resume: kept.orderId, pollEvery: 1 })
    await expect(refused).rejects.toBeInstanceOf(PurchaseUnsettled)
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

  it('waits for the chain where nothing says whether Avow approved the reserve', async () => {
    const s = await sandbox()
    s.avow.unserved()
    const store = await s.folder()
    commits.mockRejectedValueOnce(new Error('the process stopped'))
    const first = await s.agent(store)
    await expect(first.buy(units)).rejects.toThrow('the process stopped')
    const [kept] = await first.unfinished()
    commits.mockResolvedValue({ ok: false, reason: 'message.expired', layer: 'avow' })
    const next = (await s.agent(store)).buy({ resume: kept?.orderId ?? '', pollEvery: 1 })
    await expect(next).rejects.toBeInstanceOf(PurchaseUnsettled)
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
    const two = await sameKeyElsewhere(one)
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

/** Something one run waits on until the test gives it. */
function signal() {
  let give = () => {}
  const given = new Promise<void>((resolve) => {
    give = resolve
  })
  return { given, give: () => give() }
}

describe('a second run that asks while the first registers its attempt', () => {
  for (const served of [true, false]) {
    it(`buys nothing more, with the routes ${served ? 'served' : 'absent'}`, async () => {
      const s = await sandbox()
      if (!served) s.avow.unserved()
      commits.mockImplementation(async (q: { agreement: { commitmentId: Hex } }) => {
        if (served) return landing(s)(q)
        lock.set(q.agreement.commitmentId, { state: 'reserved', acceptBy: clock() + 900n })
        return { ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] }
      })
      const reached = signal()
      const gate = signal()
      let registering = true
      const slow = (async (url: string, init?: RequestInit) => {
        if (registering && new URL(url).pathname === SANDBOX_PATHS.purchases) {
          registering = false
          reached.give()
          await gate.given
        }
        return s.fetch(url, init)
      }) as typeof fetch
      const store = await s.folder()
      const words = 'two transcripts'
      const one = await sandboxServices({ store, fetch: slow })
      const two = await s.agent(store)
      const buying = one.buy({ ...units, words, builtAt: clock() })
      await reached.given
      // The MCP server's `want` asks this first, while the other run is still registering.
      await two.checkWant({ what: words, quantity: 2 } as Parameters<typeof two.checkWant>[0])
      gate.give()
      const second = two.buy({ ...units, words, builtAt: clock() })
      await expect(second).rejects.toBeInstanceOf(AlreadyBought)
      expect((await buying).ok).toBe(true)
      expect(lock.size).toBe(1)
    })
  }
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

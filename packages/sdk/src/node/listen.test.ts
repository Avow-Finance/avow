import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrderDeclineRequest } from '@avow-finance/spec'
import { afterEach, describe, expect, it } from 'vitest'
import { listenFor } from '../sandbox/mailbox-context.js'
import type { KeptJobSale } from '../sandbox/seller-sales.js'
import type { Quoted } from '../sandbox/service-quoted.js'
import { SERVICE_ORDERS_UNSERVED } from '../sandbox/services.js'
import { memoryStore, type SandboxStoreItem } from '../sandbox/store.js'
import { folderAgent } from './agent-home.js'
import {
  countRead,
  countStep,
  keptSales,
  LISTEN_EXIT,
  type ListenDeps,
  NotConnected,
  newTally,
  notConnectedWords,
  outstandingOf,
  runListener,
  statusLine,
  stepLine,
  stopLines,
  toldOnce,
} from './listen.js'
import { LISTEN_LOCK, machineFacts, takeListenLock } from './listen-lock.js'

const made: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'avow-listen-'))
  made.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("a listener's status", () => {
  it('counts quotes, acceptances and declines, and says when Avow last answered', () => {
    const tally = newTally(new Date('2026-11-28T10:00:00Z'))
    countStep(tally, { step: 'quoted' })
    countStep(tally, { step: 'accepted' })
    countStep(tally, { step: 'declined' })
    countStep(tally, { step: 'compute' })
    countRead(tally, { ok: true, orders: 2 }, new Date('2026-11-28T10:05:00Z'))
    expect(statusLine(tally)).toBe(
      'Listening since 10:00:00 UTC. 1 quoted, 1 accepted, 1 declined, 0 failed. Avow last answered at 10:05:00.',
    )
    countRead(tally, { ok: false, error: new Error('fetch failed') }, new Date())
    expect(statusLine(tally)).toContain(
      "Avow hasn't answered since 10:05:00, and it keeps trying (fetch failed)",
    )
  })

  it('names the reason code its buyer hears when a step declines', () => {
    expect(stepLine({ orderId: 'o1' }, { step: 'quoted' })).toBe('o1: quoted')
    const decline = {
      reason: 'capacity.exhausted',
      retryAt: null,
      available: 2,
      current: null,
    } as const
    const line = stepLine({ orderId: 'o1' }, { step: 'declined', decline })
    expect(line.startsWith('o1: declined. Reason code capacity.exhausted.')).toBe(true)
    expect(line).toContain('The supplier would take 2 units.')
  })

  it('says where a person decides a sale the mandate hands to one, and that the buyer hears nothing new', () => {
    const link = `https://console.example/#sign-${'ab'.repeat(16)}`
    const asked = { request: {} as never, link }
    const line = stepLine({ orderId: 'o1' }, { step: 'awaiting_approval', asked, link })
    expect(line).toContain(link)
    expect(line).toMatch(/approve this one sale/)
    expect(line).toMatch(/its buyer hears nothing new/)
    const elsewhere = stepLine({ orderId: 'o1' }, { step: 'awaiting_approval', asked: null, link })
    expect(elsewhere).toMatch(/Another agent of your business already asked/)
    expect(elsewhere).toContain(link)
    // A buyer can send the same order again, so the ask's link is printed once.
    const told = new Set<string>()
    const asking = { request: { id: 'ab'.repeat(16) } as never, link }
    expect(
      toldOnce(told, { orderId: 'o1' }, { step: 'awaiting_approval', asked: asking, link }),
    ).toContain(link)
    const again = toldOnce(
      told,
      { orderId: 'o2' },
      { step: 'awaiting_approval', asked: asking, link },
    )
    expect(again).not.toContain(link)
    expect(again).toMatch(/^o2: waits on the same ask/)
    // Waiting is no step a listener counts.
    const tally = newTally(new Date())
    countStep(tally, { step: 'awaiting_approval' })
    expect([tally.quoted, tally.accepted, tally.declined]).toEqual([0, 0, 0])
  })

  it('hears every read of the inbox, a failed one included', async () => {
    const stop = new AbortController()
    const reads: boolean[] = []
    let calls = 0
    await listenFor({
      inbox: async () => {
        calls += 1
        if (calls === 1) throw new Error('down')
        stop.abort()
        return []
      },
      sell: async () => {},
      onRead: (read) => reads.push(read.ok),
      every: 1,
      signal: stop.signal,
    })
    expect(reads).toEqual([false, true])
  })

  it('takes no new step once it is asked to stop', async () => {
    const stop = new AbortController()
    const sold: string[] = []
    await listenFor({
      inbox: async () => [
        { orderId: 'first', status: 'requested' as const },
        { orderId: 'second', status: 'requested' as const },
      ],
      sell: async (order) => {
        sold.push(order.orderId)
        stop.abort('SIGTERM')
      },
      every: 1,
      signal: stop.signal,
    })
    expect(sold).toEqual(['first'])
  })
})

const quote = (q: Partial<Quoted> & { orderId: string }): Quoted => ({
  item: 'Transcript',
  at: 0n,
  until: 2_000n,
  accepted: false,
  hashes: [],
  sale: null,
  ...q,
})

const job = (j: Partial<KeptJobSale> & { orderId: string }): KeptJobSale => ({
  item: 'fine-tune',
  until: 2_000n,
  accepted: false,
  deliverBy: 5_000n,
  ...j,
})

const sales = (quotes: Quoted[], jobs: KeptJobSale[]) => keptSales(quotes, jobs)

describe('what still waits when a listener stops', () => {
  const outstanding = outstandingOf(
    [
      { orderId: 'new', status: 'requested' },
      { orderId: 'funded', status: 'reserved', reserve: { acceptBy: 1_900n } },
    ],
    sales(
      [
        quote({ orderId: 'funded' }),
        quote({ orderId: 'waiting' }),
        quote({ orderId: 'lapsed', until: 500n }),
        quote({
          orderId: 'owed',
          accepted: true,
          sale: { units: 1, price: 1n, deliverBy: 9_000n },
        }),
        quote({
          orderId: 'delivered',
          accepted: true,
          sale: { units: 1, price: 1n, deliverBy: 1n },
        }),
      ],
      [job({ orderId: 'job-quoted' }), job({ orderId: 'job-owed', accepted: true })],
    ),
    1_000n,
  )

  it('sorts services and jobs into ones to accept, to quote, waiting on the buyer, and owed', () => {
    expect(outstanding).toEqual({
      toQuote: ['new'],
      toAccept: [{ orderId: 'funded', acceptBy: 1_900n }],
      quoted: [
        { orderId: 'waiting', item: 'Transcript', until: 2_000n },
        { orderId: 'job-quoted', item: 'fine-tune', until: 2_000n },
      ],
      owed: [
        { orderId: 'owed', item: 'Transcript', deliverBy: 9_000n },
        { orderId: 'job-owed', item: 'fine-tune', deliverBy: 5_000n },
      ],
    })
  })

  it('says why it stopped, what waits and how to resume', () => {
    const lines = stopLines(
      { code: 'listen.stopped', detail: 'It was asked to stop with SIGTERM.' },
      outstanding,
      '/srv/seller',
    ).join('\n')
    expect(lines).toContain('reason code listen.stopped')
    expect(lines).toContain('1 funded order waits for this business to accept')
    expect(lines).toContain('  funded, accept by 1970-01-01T00:31:40.000Z')
    expect(lines).toContain('1 new order waits for a quote')
    expect(lines).toContain('2 quotes wait for the buyer to fund')
    expect(lines).toContain('2 accepted commitments stand')
    expect(lines).toContain('run npx avow-sandbox listen in /srv/seller')
  })

  it('says nothing waits when nothing does', () => {
    const none = { toQuote: [], toAccept: [], quoted: [], owed: [] }
    expect(stopLines({ code: 'listen.stopped', detail: '' }, none, '/f')).toContain(
      'Nothing waits on this business.',
    )
  })

  it("says it couldn't read what waits, and never that nothing does", () => {
    const lines = stopLines(
      { code: 'listen.stopped', detail: '' },
      { unread: 'fetch failed' },
      '/f',
    )
    expect(lines.join('\n')).toContain("couldn't read what still waits")
    expect(lines).not.toContain('Nothing waits on this business.')
  })
})

/**
 * A listener's world. Its services listen through the real `listenFor` over the orders given, and
 * the first order sold stops the listener, as a process manager's SIGTERM would.
 */
function world(o: {
  sells?: boolean
  steps?: { step: string; decline?: OrderDeclineRequest }[]
  folder?: string
  open?: () => Promise<never>
  stopRead?: Error
  realLock?: boolean
  policy?: { firmQuotes?: boolean }
  /** The accept-at prices the folder keeps. */
  prices?: { item: string; acceptAt: bigint }[]
  threads?: (p: Record<string, unknown>) => Promise<void>
}) {
  const stop = new AbortController()
  const logs: string[] = []
  const errors: string[] = []
  const sold: string[] = []
  let locked = false
  let released = false
  let stopped = false
  const orders = [
    { orderId: 'o1', status: 'requested' as const },
    { orderId: 'o2', status: 'requested' as const },
  ]
  const services = {
    sells: o.sells ?? true,
    published: async () => [],
    setAcceptAt: async () => {},
    keptAcceptAts: async () => o.prices ?? [],
    inbox: async () => {
      if (stopped && o.stopRead) throw o.stopRead
      return orders
    },
    quotes: async () => [],
    sellerStanding: async () => ({ state: 'off' as const, notice: 'No mandate.' }),
    listenThreads: o.threads ?? (async () => {}),
    listen: (p: Parameters<typeof listenFor>[0]) =>
      listenFor({
        ...p,
        inbox: services.inbox,
        every: 1,
        sell: async (order: { orderId: string }, onStep: (step: { step: string }) => void) => {
          sold.push(order.orderId)
          for (const step of o.steps ?? []) onStep(step)
          stopped = true
          stop.abort('SIGTERM')
          throw new Error('Over capacity')
        },
      }),
  }
  const mailbox = { businessId: 'biz_test', inbox: async () => [], listen: async () => {} }
  const jobSales = async () => [job({ orderId: 'job-owed', accepted: true, deliverBy: 10n ** 12n })]
  const deps = {
    agent: o.folder ?? '/srv/seller',
    open: o.open ?? (async () => ({ mailbox, services, jobSales })),
    out: {
      log: (l: string) => logs.push(l),
      error: (l: string) => errors.push(l),
      status: () => {},
    },
    signal: stop.signal,
    ...(o.policy ? { policy: o.policy } : {}),
    ...(o.realLock
      ? {}
      : {
          lock: async () => {
            locked = true
            return { ok: true as const, release: () => (released = true) }
          },
        }),
  } as unknown as ListenDeps
  return { deps, logs, errors, sold, lock: () => ({ locked, released }) }
}

describe('a listener', () => {
  it('stops on a signal after the step it was taking, says why with what waits, and lets the folder go', async () => {
    const w = world({
      steps: [
        { step: 'quoted' },
        {
          step: 'declined',
          decline: { reason: 'offer.withdrawn', retryAt: null, available: null, current: null },
        },
      ],
    })
    const stop = await runListener(w.deps)
    expect(stop.code).toBe('listen.stopped')
    expect(LISTEN_EXIT[stop.code]).toBe(0)
    expect(w.sold).toEqual(['o1'])
    const said = w.logs.join('\n')
    expect(said).toContain('a test business that sells for test dollars')
    expect(said).toContain('o1: declined. Reason code offer.withdrawn.')
    expect(said).toContain('with SIGTERM. It finished the step it was taking and started no other.')
    expect(said).toContain('2 new orders wait for a quote')
    expect(said).toContain('job-owed for fine-tune')
    expect(w.errors).toEqual(['o1: Over capacity'])
    expect(w.lock()).toEqual({ locked: true, released: true })
  })

  it('hands its firm quote policy to the thread listener and says what Avow keeps of the opt-in', async () => {
    let seen: Record<string, unknown> = {}
    const w = world({
      policy: { firmQuotes: true },
      threads: async (p) => {
        seen = p
        const report = p.onFirmQuoteOptIn as (sent: unknown) => void
        const kept = { message: { answers: true } }
        report({ step: { kind: 'kept', standing: { answers: true, kept } } })
        report({ error: new Error('fetch failed') })
      },
    })
    await runListener(w.deps)
    expect(seen.policy).toEqual({ firmQuotes: true })
    expect(w.logs.join('\n')).toContain("Avow keeps this agent's signed opt-in")
    expect(w.errors).toContain('Firm quote opt-in: fetch failed')
  })

  it('tells its person once when a price they set is no longer used, and never the price', async () => {
    const w = world({ prices: [{ item: 'Transcript', acceptAt: 45_000_000n }] })
    await runListener(w.deps)
    const said = w.logs.filter((l) => l.includes('The accept-at price you set for "Transcript"'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain("isn't used")
    expect(said[0]).not.toContain('45')
  })

  it("says so when it can't read what waits as it stops", async () => {
    const w = world({ stopRead: new Error('fetch failed') })
    await runListener(w.deps)
    const said = w.logs.join('\n')
    expect(said).toContain("couldn't read what still waits")
    expect(said).not.toContain('Nothing waits')
  })

  it('reads a sandbox that carries no service orders as having none waiting', async () => {
    const w = world({ stopRead: new Error(SERVICE_ORDERS_UNSERVED) })
    await runListener(w.deps)
    expect(w.logs.join('\n')).toContain('job-owed for fine-tune')
  })

  it('gives the reason first when no business has approved the agent yet, and how to go on', async () => {
    const key = `0x${'11'.repeat(32)}`
    const dir = folder()
    const place = folderAgent(dir)
    const said = async (items: Partial<Record<SandboxStoreItem, object>>) => {
      const store = memoryStore()
      for (const [item, held] of Object.entries(items)) {
        await store.write(item as SandboxStoreItem, JSON.stringify(held))
      }
      const w = world({ folder: dir })
      const words = await notConnectedWords(store, place)
      const stop = await runListener({
        ...w.deps,
        open: async () => {
          throw new NotConnected(words ?? '')
        },
      })
      expect(stop.code).toBe('listen.not_connected')
      expect(LISTEN_EXIT[stop.code]).toBe(1)
      expect(w.logs.join('\n')).not.toContain("couldn't open the folder")
      expect(w.logs.at(-1)).toContain("Once it's approved, run npx avow-sandbox listen")
      return w.logs[0]
    }
    expect(await said({})).toMatch(
      /^This agent isn't connected to a business yet, so it can't sell/,
    )
    const asked = { agentKey: key, businessId: 'sandbox-x', label: 'Night desk', signingKey: key }
    const waits = await said({ request: asked })
    expect(waits).toMatch(/^Your business hasn't approved this agent yet, so it can't sell/)
    expect(waits).toContain("connect --business sandbox-x --name 'Night desk' --sell")
    const setup = { agentKey: key, requestId: 'ab'.repeat(16), label: 'x' }
    expect(await said({ setup })).toMatch(
      /^This agent's setup isn't approved yet, so it can't sell/,
    )
  })

  it("stops with exit code 2 and takes no lock when the agent can't sell", async () => {
    const w = world({ sells: false })
    const stop = await runListener(w.deps)
    expect(stop.code).toBe('listen.not_seller')
    expect(LISTEN_EXIT[stop.code]).toBe(2)
    expect(w.logs.join('\n')).toContain('connect --sell')
    expect(w.lock().locked).toBe(false)
  })

  it('refuses to run beside another listener, and names the file to clear', async () => {
    const dir = folder()
    const first = world({ folder: dir, realLock: true })
    // The lock names a process that runs, this one's parent, as if another listener held it.
    const facts = machineFacts()
    const held = await takeListenLock(join(dir, '.avow'), {
      ...facts,
      me: { ...facts.me, pid: process.ppid, start: facts.startOf(process.ppid) },
    })
    expect(held.ok).toBe(true)
    const stop = await runListener(first.deps)
    expect(stop).toMatchObject({ code: 'listen.already_running' })
    expect(LISTEN_EXIT[stop.code]).toBe(2)
    expect(first.logs.join('\n')).toContain(`remove ${join(dir, '.avow', LISTEN_LOCK)}`)
  })

  it("fails with stop lines when it can't take the folder's lock", async () => {
    const dir = folder()
    // .avow is a file, so the lock can't be written in it.
    writeFileSync(join(dir, '.avow'), '')
    const w = world({ folder: dir, realLock: true })
    const stop = await runListener(w.deps)
    expect(stop.code).toBe('listen.failed')
    expect(LISTEN_EXIT[stop.code]).toBe(1)
    expect(stop.detail).toContain("couldn't take the folder's lock")
    expect(w.logs.at(-1)).toContain('To resume')
  })

  it('stops the other inbox when one fails, so nothing takes a step after the stop lines', async () => {
    let steps = 0
    const services = {
      sells: true,
      published: async () => [],
      setAcceptAt: async () => {},
      keptAcceptAts: async () => [],
      inbox: async () => [{ orderId: 'o1', status: 'requested' as const }],
      quotes: async () => [],
      sellerStanding: async () => ({ state: 'off' as const, notice: 'No mandate.' }),
      listenThreads: async () => {},
      listen: (p: Parameters<typeof listenFor>[0]) =>
        listenFor({
          ...p,
          inbox: services.inbox,
          every: 1,
          sell: async () => {
            steps += 1
          },
        }),
    }
    const mailbox = {
      businessId: 'biz_test',
      inbox: async () => [],
      listen: async () => {
        await new Promise((done) => setTimeout(done, 20))
        throw new Error("The jobs file holds something it can't read.")
      },
    }
    const logs: string[] = []
    const stop = await runListener({
      agent: '/srv/seller',
      open: async () => ({ mailbox, services, jobSales: async () => [] }),
      out: { log: (l: string) => logs.push(l), error: () => {}, status: () => {} },
      signal: new AbortController().signal,
      lock: async () => ({ ok: true as const, release: () => {} }),
    } as unknown as ListenDeps)
    expect(stop.code).toBe('listen.failed')
    const after = steps
    await new Promise((done) => setTimeout(done, 50))
    expect(steps).toBe(after)
  })

  it('waits for the step the other inbox is taking before it says it failed', async () => {
    let open = () => {}
    const gate = new Promise<void>((done) => {
      open = done
    })
    let started = () => {}
    const selling = new Promise<void>((done) => {
      started = done
    })
    const services = {
      sells: true,
      published: async () => [],
      setAcceptAt: async () => {},
      keptAcceptAts: async () => [],
      inbox: async () => [{ orderId: 'o1', status: 'requested' as const }],
      quotes: async () => [],
      sellerStanding: async () => ({ state: 'off' as const, notice: 'No mandate.' }),
      listenThreads: async () => {},
      listen: (p: Parameters<typeof listenFor>[0]) =>
        listenFor({
          ...p,
          inbox: services.inbox,
          every: 1,
          sell: async () => {
            started()
            await gate
          },
        }),
    }
    const mailbox = {
      businessId: 'biz_test',
      inbox: async () => [],
      listen: async () => {
        await selling
        throw new Error("The jobs file holds something it can't read.")
      },
    }
    let released = false
    let ended = false
    const run = runListener({
      agent: '/srv/seller',
      open: async () => ({ mailbox, services, jobSales: async () => [] }),
      out: { log: () => {}, error: () => {}, status: () => {} },
      signal: new AbortController().signal,
      lock: async () => ({ ok: true as const, release: () => (released = true) }),
    } as unknown as ListenDeps).then((stop) => {
      ended = true
      return stop
    })
    await selling
    await new Promise((done) => setTimeout(done, 30))
    // The step is still under way, so the listener hasn't said it stopped or let the folder go.
    expect(ended).toBe(false)
    expect(released).toBe(false)
    open()
    expect((await run).code).toBe('listen.failed')
    expect(released).toBe(true)
  })

  it("fails with stop lines when it can't open the folder", async () => {
    const w = world({
      open: async () => {
        throw new Error("The sandbox's services file holds something it can't read.")
      },
    })
    const stop = await runListener(w.deps)
    expect(stop.code).toBe('listen.failed')
    expect(stop.detail).toContain("couldn't open the folder")
    expect(w.logs.at(-1)).toContain('To resume')
  })
})

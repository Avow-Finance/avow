import {
  dollars,
  parseServiceOrder,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceOrder,
} from '@avow-finance/spec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { WithdrawalUnconfirmed } from './dropped.js'
import { orderAgainBefore, PURCHASE_WINDOW, RESEND_LEAST } from './purchases.js'

const commits = vi.fn()

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async () => LOCK,
    getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
  }),
}))
// Funding goes to Avow and the chain, so the tests stand in for the two calls that do.
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => null,
      commit: commits,
      signsOnly: async () => false,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})

const { sandboxServices } = await import('./services.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const HOUR = 3600n
const T0 = 1_800_000_000n
const FUNDED = `0x${'aa'.repeat(32)}`

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
} as const
const offer: ServiceOfferVersion = { ...draft, supplier: SELLER }

const folder = (businessId: string, sells = false) =>
  folderWithAgent(businessId, { sells, suppliers: [SELLER], categories: [SERVICE_CATEGORY] })

const clock = () => BigInt(Math.floor(Date.now() / 1000))
const at = (seconds: bigint) => vi.setSystemTime(Number(seconds) * 1000)

interface Held {
  request: Record<string, unknown>
  status: 'requested' | 'quoted' | 'withdrawn' | 'reserved' | 'accepted'
  quote: unknown
}

/**
 * Avow's mailbox for every order between one buyer and one seller, as far as these tests go. An
 * unquoted order lapses at its expiry, a lapsed one can't be withdrawn or quoted, and a withdrawn
 * one can't be quoted. `onRead` runs when the buyer reads an order that's still open, and by
 * default moves the clock to its expiry, as a supplier that never answers would.
 */
async function mailbox() {
  const buyer = await folder(BUYER)
  const seller = await folder(SELLER, true)
  const orders = new Map<string, Held>()
  const sent: Record<string, unknown>[] = []
  const paths: string[] = []
  let dropNext = 0
  let maxOpen = 0
  const hooks = {
    onRead: (_: string): void | Promise<void> => {},
    onWithdraw: (_: string): void => {},
    /** How many answers to a new order to lose before one gets through. */
    lose(n: number) {
      dropNext = n
    },
  }
  const lapsed = (o: Held) =>
    o.status === 'requested' && clock() >= BigInt(String(o.request.expiry))
  const view = (o: Held) => ({
    ...o.request,
    buyer: {
      businessId: BUYER,
      account: LOCK,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: `0x${'cd'.repeat(32)}`,
    },
    requestedAt: '1800000000',
    ...(lapsed(o)
      ? { status: 'expired', quote: null }
      : o.status === 'requested'
        ? { status: 'requested' }
        : o.status === 'withdrawn'
          ? { status: 'withdrawn', quote: o.quote, withdrawnAt: `${clock()}` }
          : o.status === 'quoted'
            ? { status: 'quoted', quote: o.quote }
            : {
                status: o.status,
                quote: o.quote,
                reserve: {
                  fundedIn: FUNDED,
                  amount: String(dollars(50)),
                  acceptBy: `${clock() + 600n}`,
                },
                ...(o.status === 'accepted' ? { acceptedIn: null } : {}),
              }),
  })
  const expired = () => json({ error: { reason: 'message.expired', message: 'Lapsed' } }, 410)
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    paths.push(path)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.serviceOrders) {
      const id = String(body.orderId)
      if (!orders.has(id)) {
        orders.set(id, { request: body, status: 'requested', quote: null })
        sent.push(body)
        const open = [...orders.values()].filter((o) => o.status === 'requested' && !lapsed(o))
        maxOpen = Math.max(maxOpen, open.length)
      }
      if (dropNext > 0) {
        dropNext -= 1
        throw new TypeError('fetch failed')
      }
      return json(view(orders.get(id) as Held))
    }
    if (path === SANDBOX_PATHS.serviceInbox) {
      const open = [...orders.values()].filter((o) => o.status === 'requested' && !lapsed(o))
      return json({ orders: open.map(view) })
    }
    const [, id, step] = path.match(/service-orders\/([0-9a-f]{32})(?:\/(\w+))?$/) ?? []
    const o = id ? orders.get(id) : undefined
    if (!o || !id)
      return json({ error: { reason: 'order.unknown', message: 'No such order' } }, 404)
    if (step === 'withdraw') {
      hooks.onWithdraw(id)
      if (lapsed(o)) return expired()
      if (o.status === 'requested' || o.status === 'quoted') o.status = 'withdrawn'
      return json(view(o))
    }
    if (step === 'quote') {
      if (lapsed(o) || o.status !== 'requested') return expired()
      o.status = 'quoted'
      o.quote = body
      return json(view(o))
    }
    if (step === 'reserved') {
      o.status = 'accepted'
      return json({ ...view({ ...o, status: 'reserved' }) })
    }
    if (o.status === 'requested' && !lapsed(o)) await hooks.onRead(id)
    return json(view(o))
  }) as typeof globalThis.fetch
  const buying = await sandboxServices({ store: buyer.store, fetch })
  const selling = await sandboxServices({ store: seller.store, fetch })
  await selling.publish(draft)
  /** The seller's agent quotes an order, as `sell` does. */
  const quote = async (id: string) => {
    const shown = parseServiceOrder(view(orders.get(id) as Held))
    if (!shown) throw new Error("the mailbox's order didn't parse")
    await selling.sell(shown as ServiceOrder)
  }
  // By default nobody answers, so each order lapses as the buyer reads it.
  hooks.onRead = (id) => {
    at(BigInt(String(orders.get(id)?.request.expiry)))
  }
  /** A quote the seller's agent sends for an order, as Avow answers it, by status. */
  const lateQuote = async (id: string) =>
    (await fetch(`${deployment.apiUrl}${SANDBOX_PATHS.serviceQuote(id)}`, { method: 'POST' }))
      .status
  return {
    buying,
    selling,
    orders,
    sent,
    paths,
    hooks,
    quote,
    lateQuote,
    store: buyer.store,
    fetch,
    /** The most orders open at once so far. */
    maxOpen: () => maxOpen,
  }
}

const builtAt = (o: Record<string, unknown>) => BigInt(String(o.builtAt))
const expiry = (o: Record<string, unknown>) => BigInt(String(o.expiry))

beforeEach(() => {
  commits.mockReset()
  commits.mockResolvedValue({ ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] })
  vi.useFakeTimers({ toFake: ['Date'] })
  at(T0)
})
afterEach(() => vi.useRealTimers())

describe('a purchase whose supplier has not answered', () => {
  it('withdraws each lapsed order and sends it again, for an hour from the first', async () => {
    const m = await mailbox()
    const steps: string[] = []
    const outcome = await m.buying.buy({
      offer,
      quantity: 2,
      pollEvery: 1,
      onStep: (s) => steps.push(s.step),
    })
    // It ends as a lapse, with nothing to send again, once the hour has no minute left.
    expect(outcome).toMatchObject({ ok: false, reason: 'order.expired' })
    expect(outcome).not.toHaveProperty('againFor')
    expect(m.sent.map(builtAt)).toEqual([0n, 600n, 1200n, 1800n, 2400n, 3000n].map((s) => T0 + s))
    for (const o of m.sent) {
      expect(o).toMatchObject({ offer: wire(offer), quantity: 2 })
      expect(expiry(o)).toBeLessThanOrEqual(T0 + PURCHASE_WINDOW)
    }
    expect(new Set(m.sent.map((o) => o.commitmentId)).size).toBe(6)
    expect(steps).toEqual(['ordered', ...Array(5).fill('ordered_again')])
    // Each order is withdrawn before the next is sent, and the last is left as it lapsed.
    const ids = m.sent.map((o) => String(o.orderId))
    for (let i = 0; i < 5; i++) {
      const withdrew = m.paths.indexOf(SANDBOX_PATHS.serviceWithdraw(ids[i] as string))
      const next = m.paths.lastIndexOf(SANDBOX_PATHS.serviceOrders)
      expect(withdrew).toBeGreaterThan(-1)
      expect(m.paths.indexOf(SANDBOX_PATHS.serviceOrders, withdrew)).toBeGreaterThan(withdrew)
      expect(next).toBeGreaterThan(withdrew)
    }
    expect(m.paths).not.toContain(SANDBOX_PATHS.serviceWithdraw(ids[5] as string))
    expect(await m.buying.unfinished()).toEqual([])
  })

  it('sends no order again for one its person dropped as it lapsed', async () => {
    const m = await mailbox()
    const lapse = m.hooks.onRead
    m.hooks.onRead = async (id) => {
      await lapse(id)
      // Avow takes back no lapsed order, so it refuses this.
      await expect(m.buying.withdrawOrder(id)).rejects.toBeInstanceOf(WithdrawalUnconfirmed)
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.sent).toHaveLength(1)
    expect(commits).not.toHaveBeenCalled()
  })

  it('drops the next order too when it was being sent as its person dropped the last', async () => {
    const m = await mailbox()
    let dropping: Promise<unknown> | null = null
    // The first withdrawal is the buyer's own, of the lapsed order it's about to send again.
    m.hooks.onWithdraw = (id) => {
      dropping ??= m.buying.withdrawOrder(id).catch((error: unknown) => error)
    }
    const lapse = m.hooks.onRead
    m.hooks.onRead = async (id) => {
      if (m.sent.length === 1) return lapse(id)
      await m.quote(id)
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.sent).toHaveLength(2)
    expect(commits).not.toHaveBeenCalled()
    expect(await dropping).toMatchObject({ orderId: m.sent[1]?.orderId, status: 'withdrawn' })
  })

  it('drops the order that stands when its person names the one it replaced', async () => {
    const m = await mailbox()
    const lapse = m.hooks.onRead
    m.hooks.onRead = async (id) => {
      const [first] = m.sent
      if (m.sent.length === 1) return lapse(id)
      await m.buying.withdrawOrder(String(first?.orderId))
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.sent).toHaveLength(2)
    expect(m.orders.get(String(m.sent[1]?.orderId))?.status).toBe('withdrawn')
  })

  it('ends as a lapse, never a refusal, with less than a minute of the hour left', async () => {
    const m = await mailbox()
    m.hooks.onRead = () => {
      at(T0 + PURCHASE_WINDOW - RESEND_LEAST + 1n)
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.expired' })
    expect(m.sent).toHaveLength(1)
  })

  it('quotes and funds one order of the purchase, exactly once', async () => {
    const m = await mailbox()
    m.hooks.onRead = async (id) => {
      // The seller answers the third order.
      if (m.sent.findIndex((o) => o.orderId === id) === 2) await m.quote(id)
      else at(BigInt(String(m.orders.get(id)?.request.expiry)))
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(m.sent).toHaveLength(3)
    expect(commits).toHaveBeenCalledTimes(1)
    expect(commits.mock.calls[0]?.[0].agreement.commitmentId).toBe(m.sent[2]?.commitmentId)
    const quoted = [...m.orders.values()].filter((o) => o.quote !== null)
    expect(quoted).toHaveLength(1)
  })

  it('funds a quote that reached the old order before it lapsed, and sends nothing again', async () => {
    const m = await mailbox()
    m.hooks.onRead = (id) => m.quote(id)
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(m.sent).toHaveLength(1)
    expect(commits).toHaveBeenCalledTimes(1)
  })

  it('takes no late quote on an order it withdrew, and funds the one sent again', async () => {
    const m = await mailbox()
    let first: string | null = null
    m.hooks.onRead = async (id) => {
      if (first === null) {
        first = id
        at(BigInt(String(m.orders.get(id)?.request.expiry)))
        return
      }
      // The seller's quote of the first order comes after the buyer withdrew it, and is refused.
      expect(await m.lateQuote(first)).toBe(410)
      await m.quote(id)
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(m.sent).toHaveLength(2)
    expect(m.orders.get(first as unknown as string)?.quote).toBeNull()
    expect(commits).toHaveBeenCalledTimes(1)
    expect(commits.mock.calls[0]?.[0].agreement.commitmentId).toBe(m.sent[1]?.commitmentId)
  })

  it('sends an order again once when the answer to it was lost, and carries on', async () => {
    const m = await mailbox()
    let reads = 0
    m.hooks.onRead = async (id) => {
      reads += 1
      // The answer to the second order is lost once, and the same bytes are sent again.
      if (reads === 1) m.hooks.lose(1)
      if (m.sent.findIndex((o) => o.orderId === id) === 1) await m.quote(id)
      else at(BigInt(String(m.orders.get(id)?.request.expiry)))
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(m.sent).toHaveLength(2)
    expect(m.paths.filter((p) => p === SANDBOX_PATHS.serviceOrders)).toHaveLength(3)
    expect(commits).toHaveBeenCalledTimes(1)
  }, 15_000)

  it('carries the hour across two calls, from the first order', async () => {
    const m = await mailbox()
    const placed = await m.buying.order({ offer, quantity: 2 })
    const paused = await m.buying.buy({ resume: placed.orderId, pollEvery: 1 })
    expect(paused).toMatchObject({
      ok: false,
      reason: 'order.expired',
      againFor: placed.orderId,
      orderAgainBefore: T0 + PURCHASE_WINDOW,
    })
    expect(m.sent).toHaveLength(1)
    // Half an hour later a new call carries on the same purchase, and stops at the same hour.
    at(T0 + 1800n)
    await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(m.sent.map(builtAt)).toEqual([0n, 1800n, 2400n, 3000n].map((s) => T0 + s))
    expect(Math.max(...m.sent.map((o) => Number(expiry(o))))).toBeLessThanOrEqual(
      Number(T0 + PURCHASE_WINDOW),
    )
    // Named past its hour, the purchase isn't sent again.
    await expect(m.buying.order({ offer, quantity: 2, againFor: placed.orderId })).rejects.toThrow(
      /can't be sent again/,
    )
  })

  it('never sends again an order built at a moment it was given, so its deadline holds', async () => {
    const m = await mailbox()
    const outcome = await m.buying.buy({ offer, quantity: 2, builtAt: T0, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.expired' })
    expect(outcome).not.toHaveProperty('againFor')
    expect(m.sent).toHaveLength(1)
    const first = String(m.sent[0]?.orderId)
    expect(await m.buying.purchaseOf(first)).toMatchObject({ fixed: true, orderAgainBefore: null })
    // Asked by name, it's refused, and an order of the same units starts a purchase of its own.
    await expect(m.buying.order({ offer, quantity: 2, againFor: first })).rejects.toThrow(/card/)
    at(T0 + 900n)
    const fresh = await m.buying.order({ offer, quantity: 2, builtAt: T0 + 900n })
    expect(fresh.builtAt).toBe(T0 + 900n)
    expect(m.sent.map(builtAt)).toEqual([T0, T0 + 900n])
    expect(m.paths).not.toContain(SANDBOX_PATHS.serviceWithdraw(first))
  })

  it('looks the same to the buyer whether the seller is offline or waiting on its own rules', async () => {
    const seen = async (sellerReads: boolean) => {
      at(T0)
      const m = await mailbox()
      const steps: string[] = []
      m.hooks.onRead = async (id) => {
        // A seller that reads its inbox and leaves the order open, as one waiting on a person does.
        if (sellerReads) await m.selling.inbox()
        at(BigInt(String(m.orders.get(id)?.request.expiry)))
      }
      const placed = await m.buying.order({ offer, quantity: 2 })
      const outcome = await m.buying.buy({
        resume: placed.orderId,
        pollEvery: 1,
        onStep: (s) => steps.push(s.step),
      })
      const buyerPaths = m.paths.filter((p) => !p.endsWith('service-inbox'))
      return {
        steps,
        outcome: { ...outcome, order: { status: outcome.order.status } },
        paths: buyerPaths.map((p) => p.replace(/[0-9a-f]{32}/, 'ID')),
        againFor: 'againFor' in outcome,
      }
    }
    const offline = await seen(false)
    const asking = await seen(true)
    expect(asking.steps).toEqual(offline.steps)
    expect(asking.paths).toEqual(offline.paths)
    expect(asking.againFor).toBe(true)
    expect({ ...asking.outcome, againFor: null }).toEqual({ ...offline.outcome, againFor: null })
  })
})

describe('two agents on one folder', () => {
  it('send one order of a purchase at a time, and never two open at once', async () => {
    const m = await mailbox()
    // A second instance on the same folder orders the same units while the first replaces its
    // lapsed order, which is the moment the folder's purchase changes hands.
    const other = await sandboxServices({ store: m.store, fetch: m.fetch })
    const tries: Promise<unknown>[] = []
    m.hooks.onWithdraw = () => {
      tries.push(
        other.order({ offer, quantity: 2 }).then(
          () => 'sent',
          (e: Error) => e.message,
        ),
      )
    }
    let reads = 0
    m.hooks.onRead = async (id) => {
      reads += 1
      // The third order is quoted, after two were replaced.
      if (reads === 3) await m.quote(id)
      else at(BigInt(String(m.orders.get(id)?.request.expiry)))
    }
    const outcome = await m.buying.buy({ offer, quantity: 2, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    const answers = await Promise.all(tries)
    expect(answers).toHaveLength(2)
    for (const a of answers) expect(a).toMatch(/still open, so nothing more was sent/)
    expect(m.sent).toHaveLength(3)
    expect(m.maxOpen()).toBe(1)
    expect(commits).toHaveBeenCalledTimes(1)
  })
})

describe('a folder that lost track of its open order', () => {
  it('sends nothing beside an order Avow still holds open', async () => {
    const m = await mailbox()
    // Nobody answers, and the order stays open as the buyer reads it.
    m.hooks.onRead = () => {}
    const placed = await m.buying.order({ offer, quantity: 2 })
    // The folder forgets the order it sent, as a lost or older services file would.
    const kept = JSON.parse((await m.store.read('services')) ?? '{}')
    await m.store.write('services', JSON.stringify({ ...kept, buying: [] }))
    expect(await m.buying.unfinished()).toEqual([])
    await expect(m.buying.order({ offer, quantity: 2 })).rejects.toThrow(
      `Order ${placed.orderId} of this purchase is still open`,
    )
    await expect(m.buying.order({ offer, quantity: 2, againFor: placed.orderId })).rejects.toThrow(
      'still open',
    )
    expect(m.sent).toHaveLength(1)
    expect(m.paths).not.toContain(SANDBOX_PATHS.serviceWithdraw(placed.orderId))
  })
})

describe('when a purchase can be sent again', () => {
  const purchase = { first: 'ab'.repeat(16), offer: `0x${'11'.repeat(32)}` as const, quantity: 1 }
  it('is until an hour after its first order, with at least a minute left, and never from a card', () => {
    const p = { ...purchase, firstBuiltAt: T0, fixed: false, orders: [purchase.first] }
    expect(orderAgainBefore(p, T0)).toBe(T0 + PURCHASE_WINDOW)
    expect(orderAgainBefore(p, T0 + PURCHASE_WINDOW - RESEND_LEAST)).toBe(T0 + PURCHASE_WINDOW)
    expect(orderAgainBefore(p, T0 + PURCHASE_WINDOW - RESEND_LEAST + 1n)).toBeNull()
    expect(orderAgainBefore({ ...p, fixed: true }, T0)).toBeNull()
  })
})

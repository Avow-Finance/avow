import {
  dollars,
  type Mandate,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  SETUP_BUDGET_CATEGORIES,
  SETUP_BUDGET_WEEK,
  serviceOfferTerms,
  toWire,
} from '@avow-finance/spec'
import { zeroAddress, zeroHash } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { testPing, testSellersList } from '../test/test-sellers.js'
import { choiceOf } from './choices.js'
import { wantOfChange } from './want-report.js'
import { saveWantTender } from './want-tender.js'

const checks = vi.fn()

/** The buyer's mandate, which names some other seller, read when a want looks for its changes. */
const mandate: Mandate = {
  mandateId: zeroHash,
  businessId: 'sandbox-buyer',
  agentId: 'agt_buyer',
  account: zeroAddress,
  agentKey: zeroAddress,
  actions: ['reserve'],
  currency: 'USD',
  capPerCommitment: dollars(50),
  capOpenReserves: dollars(100),
  suppliers: [`sandbox-${'ee'.repeat(20)}`],
  categories: [SERVICE_CATEGORY],
  paymentLimits: [{ token: zeroAddress, amount: dollars(100), period: 86_400n }],
  approvalRule: { kind: 'never' },
  expiry: 4_000_000_000n,
  nonce: 1n,
}

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
/** The mandate the folder's key was put on with, which a test may shape as a weekly budget. */
let folderMandate: Mandate = mandate

// The buyer's mandate check and its search read Avow and the chain, so the tests say what they
// answer. The directory lists nothing here, so the test seller's ping is the one fit.
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({
    checkOrder: checks,
    mandate: {
      message: { ...folderMandate, agentKey: '0x00000000000000000000000000000000000a6e47' },
    },
    searchOffers: async () => ({ ok: false, reason: 'offer.listing_unavailable', notice: '' }),
  }),
}))

const { sandboxServices } = await import('./services.js')
const { saveWantPreference } = await import('./want-pick.js')

const BUYER = 'sandbox-buyer'
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const now = () => BigInt(Math.floor(Date.now() / 1000))
const want = { what: 'ping', quantity: 1, deliverBy: now() + 3600n, maxTotal: dollars(5) }

/** Avow for a buyer whose orders the seller declines at once, counting each order sent. */
async function buyer(
  listed: unknown = testSellersList,
  landed: Partial<Parameters<typeof folderWithAgent>[1]> = {},
) {
  const { store } = await folderWithAgent(BUYER, {
    suppliers: [testPing.supplier],
    categories: [SERVICE_CATEGORY],
    ...landed,
  })
  const sent: Record<string, unknown>[] = []
  /** What the agent told Avow of its wants, each by the path it went to. */
  const reported: { path: string; body: Record<string, unknown> }[] = []
  const declined = (order: Record<string, unknown>) => ({
    ...order,
    buyer: {
      businessId: BUYER,
      account: LOCK,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: `0x${'cd'.repeat(32)}`,
    },
    requestedAt: String(now()),
    status: 'declined',
    quote: null,
    decline: {
      reason: 'proposal.unacceptable',
      retryAt: null,
      available: null,
      current: null,
      declinedAt: String(now()),
    },
  })
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json({ ...wire(deployment), testSellers: listed })
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.serviceOrders) {
      sent.push(body)
      return json(declined(body))
    }
    if (path.startsWith(SANDBOX_PATHS.wants)) {
      reported.push({ path, body })
      return json({ recorded: true })
    }
    const order = sent[0]
    if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
      return json(declined(order))
    }
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return { services: await sandboxServices({ store, fetch }), sent, store, reported }
}

describe('a want from code', () => {
  it('orders the fit the mandate check passed through buy, built when it was checked', async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: true,
      authorized: { perCommitment: dollars(5), atOnce: dollars(50), suppliers: [], until: 0n },
      price: dollars(1),
      amounts: {
        needed: dollars(1),
        left: dollars(49),
        authority: dollars(50),
        capPerCommitment: dollars(5),
        price: dollars(1),
        priceCapPerCommitment: null,
        pricePeriodLimit: null,
        dailyLimit: null,
        dailyLeft: null,
      },
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }))
    const { services, sent, store, reported } = await buyer()
    const chosen: unknown[] = []
    const outcome = await services.want(want, {
      pollEvery: 10,
      onChoice: (c) => chosen.push(c.builtAt),
    })
    // Why it chose this seller is kept with the order, for whoever asks once it's funded.
    expect(await choiceOf(store, sent[0]?.commitmentId as `0x${string}`)).toBe(
      'This agent took the best offer its limits allowed, by lowest total price and then earliest delivery.',
    )
    // The choice names the agent's key from its mandate, for the link that stops new commitments.
    expect(outcome).toMatchObject({
      choice: { agentKey: '0x00000000000000000000000000000000000a6e47' },
    })
    expect(checks).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ quantity: 1, builtAt: String(chosen[0]) })
    expect(sent[0]?.offer).toEqual(wire(testPing))
    expect(outcome).toMatchObject({
      kind: 'booked',
      outcome: { ok: false, reason: 'proposal.unacceptable' },
    })
    // Avow hears what was asked and picked, then the commitment the order named.
    const [report, link, ...rest] = reported
    expect(rest).toEqual([])
    expect(report).toMatchObject({
      path: SANDBOX_PATHS.wants,
      body: {
        asked: { want: { what: 'ping', quantity: 1 } },
        searched: { directory: false, testSellers: true, fits: 1 },
        picked: { option: { seller: testPing.supplier }, how: { by: 'ranking' } },
      },
    })
    expect(link).toEqual({
      path: SANDBOX_PATHS.wantLinks(String(report?.body.wantId)),
      body: { commitmentId: sent[0]?.commitmentId },
    })
  })

  it('books the one fit as it would when a tender is asked for and one seller fits', async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: true,
      authorized: { perCommitment: dollars(5), atOnce: dollars(50), suppliers: [], until: 0n },
      price: dollars(1),
      amounts: null,
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }))
    const { services, sent } = await buyer()
    const tendered: unknown[] = []
    const outcome = await services.want(want, {
      tender: true,
      pollEvery: 10,
      onTender: (t) => tendered.push(t),
    })
    expect(tendered).toEqual([])
    expect(sent).toHaveLength(1)
    expect(outcome).toMatchObject({ kind: 'booked' })
  })

  it('posts no tender for another want while one is kept, and refuses it', async () => {
    checks.mockReset()
    const { services, sent, store } = await buyer()
    await saveWantTender(store, {
      want: { ...want, what: 'another thing' },
      noticeHash: `0x${'ab'.repeat(32)}`,
      item: 'Test ping',
      startedAt: now(),
      closesAt: now() + 300n,
      invited: [],
    })
    await expect(services.want(want, { tender: true })).rejects.toThrow(
      'A tender for an earlier want, "another thing", is still open',
    )
    expect(checks).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('sends nothing when the mandate refuses every fit, and says what would have to change', async () => {
    checks.mockReset()
    // Refused until the seller is named, then passing under that change.
    checks.mockImplementation(async (o) => {
      const terms = serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement)
      return o.assume?.suppliers?.add.includes(testPing.supplier)
        ? { passes: true, price: dollars(1), amounts: null, terms }
        : {
            passes: false,
            code: 'mandate.supplier_not_allowed',
            layer: 'sdk',
            price: dollars(1),
            amounts: null,
            terms,
          }
    })
    const { services, sent, store, reported } = await buyer()
    const outcome = await services.want(want)
    expect(reported.map((r) => r.body)).toMatchObject([
      { picked: null, passedOver: [{ refused: 'mandate.supplier_not_allowed' }] },
    ])
    // The request that asks for exactly this change is then named under the want.
    const change = outcome.kind === 'needs_approval' ? outcome.lift.request : null
    expect(change && (await wantOfChange(store, change))).toBe(reported[0]?.body.wantId)
    expect(outcome).toMatchObject({
      kind: 'needs_approval',
      best: { change: { kind: 'name_supplier', supplier: testPing.supplier } },
      lift: {
        changes: [{ kind: 'name_supplier', supplier: testPing.supplier }],
        request: { suppliers: { add: [testPing.supplier], remove: [] } },
      },
    })
    expect(sent).toEqual([])
  })
})

describe('a want from an agent set up for one booking, wired from the folder', () => {
  it('names no change, though a newer mandate has replaced the one its key was put on with', async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
      price: dollars(1),
      amounts: null,
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }))
    const { services, sent } = await buyer(testSellersList, {
      caps: { perCommitment: dollars(1), atOnce: dollars(1) },
      approvalRule: { kind: 'always' },
      oneTimeLimit: dollars(1),
    })
    try {
      folderMandate = { ...mandate, capOpenReserves: dollars(900) }
      expect(await services.want(want)).toMatchObject({
        kind: 'refused',
        oneBooking: true,
        best: { change: null, refusal: { code: 'mandate.over_open_reserves_cap' } },
      })
    } finally {
      folderMandate = mandate
    }
    // It checked once, and looked for no change to ask for.
    expect(checks).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
  })
})

describe('a want under a weekly budget, wired from the folder', () => {
  /** The first mandate a weekly budget lands: one figure for each limit, and a total a week. */
  const budget: Mandate = {
    ...mandate,
    categories: [...SETUP_BUDGET_CATEGORIES],
    capPerCommitment: dollars(20),
    capOpenReserves: dollars(20),
    priceCapPerCommitment: dollars(20),
    pricePeriodLimit: { amount: dollars(60), period: SETUP_BUDGET_WEEK },
  }
  const FAST = `sandbox-${'b2'.repeat(20)}`
  const fast = {
    ...testPing,
    supplier: FAST,
    unitPrice: dollars(2),
  }
  const slow = { ...testPing, rules: { ...testPing.rules, leadTime: 1_800n } }
  const two = [
    { businessId: slow.supplier, name: 'Test Seller One (test business)', offers: [toWire(slow)] },
    { businessId: FAST, name: 'Fast Seller (test business)', offers: [toWire(fast)] },
  ]

  it("reads the key's first mandate and the kept pick, booking the soonest and naming the other", async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: true,
      authorized: { perCommitment: dollars(20), atOnce: dollars(20), suppliers: [], until: 0n },
      price: dollars(1),
      amounts: null,
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }))
    const { services, store } = await buyer(two)
    await saveWantPreference(store, 'soonest')
    try {
      folderMandate = budget
      const under = await services.findForWant(want)
      expect(under).toMatchObject({
        kind: 'book',
        candidate: { version: { supplier: FAST } },
        picked: { pick: 'soonest', by: 'preference' },
      })
      expect(under.kind === 'book' && under.picked?.behind.map((c) => c.version.supplier)).toEqual([
        testPing.supplier,
      ])
    } finally {
      folderMandate = mandate
    }
    // Under any other mandate the kept pick isn't read, and the cheapest ranks first.
    const other = await buyer(two)
    await saveWantPreference(other.store, 'soonest')
    expect(await other.services.findForWant(want)).toMatchObject({
      kind: 'book',
      candidate: { version: { supplier: testPing.supplier } },
      picked: null,
    })
  })
})

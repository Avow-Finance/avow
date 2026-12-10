import { dollars, SANDBOX_PATHS, SERVICE_CATEGORY, serviceOfferTerms } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { testPing, testSellersList } from '../test/test-sellers.js'

const checks = vi.fn()

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
// The buyer's mandate check and its search read Avow and the chain, so the tests say what they
// answer. The directory lists nothing here, so the test seller's ping is the one fit.
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({
    checkOrder: checks,
    searchOffers: async () => ({ ok: false, reason: 'offer.listing_unavailable', notice: '' }),
  }),
}))

const { sandboxServices } = await import('./services.js')

const BUYER = 'sandbox-buyer'
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const now = () => BigInt(Math.floor(Date.now() / 1000))
const want = { what: 'ping', quantity: 1, deliverBy: now() + 3600n, maxTotal: dollars(5) }

/** Avow for a buyer whose orders the seller declines at once, counting each order sent. */
async function buyer() {
  const { store } = await folderWithAgent(BUYER, {
    suppliers: [testPing.supplier],
    categories: [SERVICE_CATEGORY],
  })
  const sent: Record<string, unknown>[] = []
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
    if (path === '/config.json') return json({ ...wire(deployment), testSellers: testSellersList })
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.serviceOrders) {
      sent.push(body)
      return json(declined(body))
    }
    const order = sent[0]
    if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
      return json(declined(order))
    }
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return { services: await sandboxServices({ store, fetch }), sent }
}

describe('a want from code', () => {
  it('orders the fit the mandate check passed through buy, built when it was checked', async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: true,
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
    const { services, sent } = await buyer()
    const chosen: unknown[] = []
    const outcome = await services.want(want, {
      pollEvery: 10,
      onChoice: (c) => chosen.push(c.builtAt),
    })
    expect(checks).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ quantity: 1, builtAt: String(chosen[0]) })
    expect(sent[0]?.offer).toEqual(wire(testPing))
    expect(outcome).toMatchObject({
      kind: 'booked',
      outcome: { ok: false, reason: 'proposal.unacceptable' },
    })
  })

  it('sends nothing when the mandate refuses every fit, and says what would have to change', async () => {
    checks.mockReset()
    checks.mockImplementation(async (o) => ({
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
      price: dollars(1),
      amounts: null,
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }))
    const { services, sent } = await buyer()
    const outcome = await services.want(want)
    expect(outcome).toMatchObject({
      kind: 'needs_approval',
      best: { change: { kind: 'name_supplier', supplier: testPing.supplier } },
    })
    expect(sent).toEqual([])
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { h100, hash } from '../test/offers.js'
import { runScript } from '../test/run.js'

type Step = (order: { orderId: string }, step: { step: string }) => void

/** The selling agent's services as this script reaches them, and what it published and heard. */
const sdk = vi.hoisted(() => ({
  sells: true,
  published: [] as unknown[],
  drafts: [] as { item: { name: string }; unitPrice: bigint }[],
  standing: { state: 'in_force', notice: "This agent sells under a seller's mandate in force." },
  listened: 0,
}))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  fileStore: () => ({}),
  salesReport: async () => ({
    sales: [{ units: 1, item: 'Transcript', price: 40_000_000n, state: 'accepted' }],
    due: [{}],
  }),
  sandboxServices: async () => ({
    sells: sdk.sells,
    published: async () => sdk.published,
    publish: async (draft: (typeof sdk.drafts)[number]) => {
      sdk.drafts.push(draft)
      return { id: hash('cd') }
    },
    sellerStanding: async () => sdk.standing,
    // A listener answers what waits and returns once it's stopped, as Ctrl+C stops it.
    listen: async (o: { onStep: Step }) => {
      sdk.listened += 1
      o.onStep({ orderId: 'o1' }, { step: 'quoted' })
      o.onStep({ orderId: 'o1' }, { step: 'accepted' })
    },
    listenThreads: async (o: { onStep: Step }) => {
      sdk.listened += 1
      o.onStep({ orderId: 't1' }, { step: 'countered' })
    },
  }),
}))

beforeEach(() => {
  sdk.sells = true
  sdk.published = []
  sdk.drafts.length = 0
  sdk.listened = 0
  sdk.standing = {
    state: 'in_force',
    notice: "This agent sells under a seller's mandate in force.",
  }
})

describe('the sell something guide', () => {
  it("publishes the guide's offer, listens for orders and threads, and prints what sold", async () => {
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.drafts).toHaveLength(1)
    expect(sdk.drafts[0]).toMatchObject({
      item: { name: 'Transcript' },
      unitPrice: 50_000_000n,
      rules: { lateCancellationBps: 2000, noShowBps: 5000, dailyCapacity: 10 },
      negotiation: { open: ['unitPrice'] },
    })
    expect(sdk.listened).toBe(2)
    expect(ran.lines).toEqual([
      `Published offer ${hash('cd')}, Transcript at $50 a unit.`,
      "This agent sells under a seller's mandate in force.",
      'Listening for orders and for buyers who bargain. Ctrl+C stops.',
      'Order o1: quoted.',
      'Order o1: accepted.',
      'Thread order t1: countered.',
      'Sold 1 of Transcript for $40, accepted.',
      '1 accepted commitment to deliver.',
    ])
    expect(ran.exitCode).toBe(0)
  })

  it('publishes nothing twice, and sells nothing while Avow holds no mandate for the key', async () => {
    sdk.published = [{ ...h100, item: { ...h100.item, name: 'Transcript' } }]
    sdk.standing = { state: 'missing', notice: "Avow holds no seller's mandate for this key." }
    const ran = await runScript(() => import('./main.js'))
    expect(sdk.drafts).toEqual([])
    expect(sdk.listened).toBe(0)
    expect(ran.lines).toEqual([
      "Avow holds no seller's mandate for this key.",
      'Run npx avow-sandbox ask-to-sell for guided setup, then run this again.',
    ])
    expect(ran.exitCode).toBe(1)
  })

  it('stops before anything when the agent holds no signing key', async () => {
    sdk.sells = false
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toContain('npx avow-sandbox connect --sell')
    expect(sdk.drafts).toEqual([])
    expect(sdk.listened).toBe(0)
  })
})

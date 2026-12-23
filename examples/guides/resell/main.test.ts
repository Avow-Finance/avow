import { DEMO_GPU_SUPPLIER } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hash } from '../test/offers.js'
import { runScript } from '../test/run.js'

type Step = (order: { orderId: string }, step: Record<string, unknown>) => void

/** The reseller's agent as this script reaches it: what it publishes, holds and hears. */
const sdk = vi.hoisted(() => ({
  jobs: [] as { work: { kind: string }; compute: object; price: bigint }[],
  written: [] as string[],
  standing: 'in_force',
  suppliers: [] as { id: string }[],
  listened: 0,
}))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  writeFileSync: (file: string) => {
    sdk.written.push(file)
  },
}))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  sandboxServices: async () => ({
    published: async () => [],
    publish: async (draft: (typeof sdk.jobs)[number]) => {
      sdk.jobs.push(draft)
      return { id: hash('cd'), version: { ...draft, supplier: 'sandbox-seller' } }
    },
    sellerStanding: async () => ({
      state: sdk.standing,
      notice: `The standing is ${sdk.standing}.`,
    }),
  }),
  sandboxAgent: async () => ({ suppliers: sdk.suppliers }),
  sandboxMailbox: async () => ({
    listen: async (o: { onStep: Step }) => {
      sdk.listened += 1
      o.onStep({ orderId: 'j1' }, { step: 'compute', reservedIn: hash('aa') })
      o.onStep({ orderId: 'j1' }, { step: 'quoted' })
      o.onStep({ orderId: 'j1' }, { step: 'accepted', acceptedIn: null })
      o.onStep({ orderId: 'j2' }, { step: 'declined', decline: { reason: 'capacity.exhausted' } })
    },
  }),
}))

beforeEach(() => {
  sdk.jobs.length = 0
  sdk.written.length = 0
  sdk.standing = 'in_force'
  sdk.suppliers = [{ id: DEMO_GPU_SUPPLIER }]
  sdk.listened = 0
})

describe('the resell what you buy guide', () => {
  it('publishes the job, then books the compute, quotes terms that name it and accepts', async () => {
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.jobs).toEqual([
      expect.objectContaining({
        work: expect.objectContaining({ kind: 'test fine-tuning' }),
        compute: { gpu: 'H100', count: 1, region: 'demo' },
        price: 40_000_000n,
      }),
    ])
    expect(sdk.written).toEqual(['test-fine-tuning.offer.json'])
    expect(ran.lines).toEqual([
      `Published job ${hash('cd')}, and wrote test-fine-tuning.offer.json for the buyer.`,
      'The standing is in_force.',
      'Listening for job orders. Ctrl+C stops between orders.',
      expect.stringMatching(/^Order j1: booked the compute in your own lock\. https:\/\//),
      'Order j1: quoted terms that name that booking as the one the job relies on.',
      "Order j1: accepted on the buyer's lock.",
      'Order j2: declined, and the buyer hears capacity.exhausted.',
    ])
    expect(ran.exitCode).toBe(0)
  })

  it("listens for nothing without a seller's mandate in force or the demo supplier named", async () => {
    sdk.standing = 'missing'
    const unsigned = await runScript(() => import('./main.js'))
    sdk.standing = 'in_force'
    sdk.suppliers = []
    const unnamed = await runScript(() => import('./main.js'))
    for (const ran of [unsigned, unnamed]) {
      expect(ran.lines.at(-1)).toContain("Selling needs a seller's mandate in force")
      expect(ran.exitCode).toBe(1)
    }
    expect(sdk.listened).toBe(0)
  })
})

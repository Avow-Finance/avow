import { type Want, type WantOutcome, wantReceipt } from '@avow-finance/sdk'
import { dollars, serviceOfferTerms } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_KEY, h100, hash, LOCK } from '../test/offers.js'
import { runScript } from '../test/run.js'

/** The SDK's services as this script reaches them: what `want` answers, and every want it took. */
const sdk = vi.hoisted(() => ({ wants: [] as unknown[], outcome: null as unknown }))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  sandboxServices: async () => ({
    want: async (want: Want) => {
      sdk.wants.push(want)
      return sdk.outcome
    },
  }),
}))

const NOW = 1_800_000_000n
const settlement = {
  arbiter: '0x7b7b7e93b9de1b9cba5123f0570b56eb66c53173',
  day90SupplierShareBps: 5000,
} as const
const candidate = { version: h100, supplier: { name: 'Tinderbrook Compute (test business)' } }

/** The order as Avow holds it once the reserve landed, with the terms the offer builds for 24 units. */
const order = (status: 'reserved' | 'accepted' | 'expired') => ({
  orderId: 'b'.repeat(32),
  status,
  buyer: { businessId: 'sandbox-zushi', chainId: 42431, lock: LOCK },
  commitmentId: hash('c0'),
  quote: {
    terms: serviceOfferTerms(h100, 24, NOW, settlement),
    agreement: { termsHash: hash('7e') },
  },
})

const booked = (status: 'reserved' | 'accepted' | 'expired') =>
  ({
    kind: 'booked',
    choice: { kind: 'book', candidate, agentKey: AGENT_KEY },
    outcome: { ok: status === 'accepted', order: order(status) },
  }) as unknown as WantOutcome

beforeEach(() => {
  sdk.wants.length = 0
})

describe('the buy something guide', () => {
  it("asks for the guide's want and prints the reserve, the seller and both links", async () => {
    sdk.outcome = booked('reserved')
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.wants).toEqual([
      { what: 'H100 hour', quantity: 24, deliverBy: expect.any(BigInt), maxTotal: dollars(60) },
    ])
    expect(ran.lines).toEqual([
      '$10.56 reserved with Tinderbrook Compute (test business), awaiting supplier acceptance.',
      '24 of Test H100 hour for $52.80, paid outside the lock.',
      expect.stringMatching(/^Anyone can check it against the chain at https:\/\/.+#verify=/),
      expect.stringMatching(/^Your person stops new commitments at https:\/\//),
    ])
    expect(ran.exitCode).toBe(0)
    // The figures are the ones the terms hold, read by the SDK's own receipt.
    expect(wantReceipt(order('reserved') as never)).toMatchObject({
      reserve: 10_560_000n,
      price: 52_800_000n,
    })
  })

  it('says booked only once the seller accepted on the lock', async () => {
    sdk.outcome = booked('accepted')
    const ran = await runScript(() => import('./main.js'))
    expect(ran.lines[0]).toBe('$10.56 reserved with Tinderbrook Compute (test business), booked.')
    expect(ran.exitCode).toBe(0)
  })

  it('exits with 1 and the refusal when nothing was booked', async () => {
    sdk.outcome = {
      kind: 'needs_approval',
      best: { refusal: { code: 'mandate.supplier_not_allowed' } },
    }
    const refused = await runScript(() => import('./main.js'))
    expect(refused.lines).toEqual([
      'Nothing was booked (needs_approval). The check refused the best fit with mandate.supplier_not_allowed.',
    ])
    expect(refused.exitCode).toBe(1)
    sdk.outcome = booked('expired')
    const lapsed = await runScript(() => import('./main.js'))
    expect(lapsed.lines).toEqual([
      `Order ${'b'.repeat(32)} ended expired, and nothing is reserved.`,
    ])
    expect(lapsed.exitCode).toBe(1)
  })
})

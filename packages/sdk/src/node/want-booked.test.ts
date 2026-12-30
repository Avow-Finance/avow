import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SERVICE_CATEGORY, type ServiceOrder, serviceOfferTerms } from '@avow-finance/spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadAgentItem } from '../sandbox/store.js'
import type { ApprovedBookingOutcome, BookedWant } from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { avow, BUYER, h100, TINDERBROOK } from '../test/want-setup-avow.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * The answer of the `want` tool itself once a reserve landed, on its two main paths: a booking its
 * person approved in the setup, and an ordinary one inside an agent's limits. Funding goes to Avow
 * and the chain, so the tests stand in for the funded order alone.
 */

/** The order as Avow and the lock read once the seller accepted, at the listed price. */
const funded = (o: Pick<ServiceOrder, 'orderId' | 'commitmentId' | 'builtAt'>, salt: string) => {
  const terms = serviceOfferTerms(h100, 192, o.builtAt, {
    arbiter: deployment.arbiter,
    day90SupplierShareBps: deployment.day90SupplierShareBps,
  })
  return {
    ...o,
    offer: h100,
    quantity: 192,
    expiry: o.builtAt + 600n,
    buyer: {
      businessId: BUYER,
      account: LOCK,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: `0x${'ef'.repeat(32)}`,
    },
    requestedAt: o.builtAt,
    status: 'accepted',
    reserve: {
      fundedIn: `0x${'33'.repeat(32)}`,
      amount: 76_800_000n,
      acceptBy: terms.remedies.acceptBy,
    },
    acceptedIn: `0x${'44'.repeat(32)}`,
    quote: {
      terms,
      salt,
      agreement: { termsHash: `0x${'22'.repeat(32)}` },
      supplierSignature: '0x',
    },
  } as unknown as ServiceOrder
}

let funds = false
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getCode: async () => '0x6080',
  }),
}))
vi.mock('../sandbox/services.js', async (original) => {
  const real = await original<typeof import('../sandbox/services.js')>()
  return {
    ...real,
    sandboxServices: async (o: Parameters<typeof real.sandboxServices>[0]) => {
      const mine = await real.sandboxServices(o)
      return {
        ...mine,
        read: async (orderId: string) => {
          const order = await mine.read(orderId)
          return funds ? funded(order, `0x${'11'.repeat(32)}`) : order
        },
        buy: async (p: Parameters<typeof mine.buy>[0]) =>
          funds && 'resume' in p
            ? {
                ok: true as const,
                order: funded(await mine.read(p.resume), `0x${'11'.repeat(32)}`),
              }
            : mine.buy(p),
      }
    },
  }
})
vi.mock('../sandbox/kept-want.js', async (original) => {
  const real = await original<typeof import('../sandbox/kept-want.js')>()
  return {
    ...real,
    bookKeptBooking: async (
      _: unknown,
      { booked }: { booked: BookedWant },
    ): Promise<ApprovedBookingOutcome> => ({
      kind: 'ordered',
      booked,
      outcome: {
        ok: true,
        order: funded(
          {
            orderId: 'ab'.repeat(16),
            commitmentId: booked.booking.commitmentId,
            builtAt: booked.builtAt,
          },
          booked.booking.salt,
        ),
      },
      seller: { name: 'Tinderbrook Compute (test business)', testBusiness: true },
      withdrawn: [],
      authorized: {
        perCommitment: 76_800_000n,
        atOnce: 76_800_000n,
        suppliers: [TINDERBROOK],
        until: booked.builtAt + 259_200n,
      },
      agentKey: LOCK,
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')

const sentence = () => ({
  what: 'H100 hour',
  quantity: 192,
  deliver_by: `${new Date(Date.now() + 57 * 3_600_000).toISOString().slice(0, 19)}+09:00`,
  max_total: 400,
  seller: 'nobody named',
  asked_in_words: '8 H100s for 24 hours by Friday, no more than $400',
})

/** The agent's folder once it holds authority to book with the test seller. */
const authority = async (dir: string, fake: ReturnType<typeof avow>) => {
  const made = await folderWithAgent(BUYER, {
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
  })
  fake.useMandate((await loadAgentItem(made.store))?.mandateHash as string)
  await fileStore(join(dir, SANDBOX_DIR)).write('agent', (await made.store.read('agent')) as string)
}

/** What the person is sent, and that the model hears a test business bills nothing. */
const expectChat = (told: { text: string; structured: Record<string, unknown> }) => {
  const [person = '', model = ''] = told.text.split('The rest is for you.')
  expect(person).toContain('**Booked with Tinderbrook Compute (test business).**')
  expect(person).toMatch(/8 H100s × 24 hours = 192 H100 hours, \$384\. Delivery is by /)
  expect(person).toMatch(/\[Receipt\]\(https:\S+#receipt=\S+\) · \[Stop this agent\]\(https:\S+\)/)
  expect(told.text).not.toMatch(/Receipt: https:|The price is paid/)
  expect(model).toContain('Nothing is due, since a test business')
  expect(told.structured).toMatchObject({
    status: 'booked',
    acceptance: 'accepted',
    payment: null,
    charges: { lateCancellation: 76.8, noShow: 76.8 },
  })
}

afterEach(() => {
  funds = false
})

describe("the want tool's answer once a booking is funded", () => {
  it('says the booking its person approved in the setup in a few lines for a chat', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-booked-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    await agent.call('want', { ...sentence(), business_name: 'Zushi Labs', country: 'JP' })
    expect(fake.asks).toHaveLength(1)
    await authority(dir, fake)
    fake.end()
    await agent.call('status', {})
    expectChat(await agent.call('want', {}))
  })

  it("says an ordinary booking inside the agent's limits the same way", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-booked-'))
    const fake = avow()
    await authority(dir, fake)
    funds = true
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const told = await agent.call('want', sentence())
    expect(fake.orders).toHaveLength(1)
    expectChat(told)
  })
})

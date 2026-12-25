import {
  discloseSection,
  dollars,
  type SectionDisclosure,
  termsHash,
  testnetDemoTerms,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deployment, domain, TOKEN } from '../test/sandbox-business.js'

const NOW = 1_800_000_000n
const chain = vi.hoisted(() => ({
  backing: {} as Record<string, unknown>,
  blocks: [] as unknown[],
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readBacking: async (_c: unknown, _l: unknown, id: string, _s: unknown, at: object) => {
    chain.blocks.push(at)
    const on = chain.backing[id]
    if (on === 'down') throw new Error('the node timed out')
    return on ?? null
  },
}))
const { businessBookings } = await import('./business-bookings.js')

const agentKey = Account.fromSecp256k1(generatePrivateKey(), {
  access: Account.fromSecp256k1(generatePrivateKey()).address,
})
const FUNDER: Hex = `0x${'77'.repeat(20)}`
const SALT: Hex = `0x${'5a'.repeat(32)}`
const terms = testnetDemoTerms(NOW, deployment.arbiter)
const subject = discloseSection(terms, SALT, 'subject') as SectionDisclosure
const hash = termsHash(terms, SALT)
const id = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`

const listed = (n: number, change: object = {}) => ({
  commitmentId: id(n),
  termsHash: hash,
  fundedBy: FUNDER,
  agent: { key: FUNDER, name: 'Cursor' },
  supplier: 'biz_supplier',
  approvalExpiry: NOW + 60n,
  subject,
  cancelledAt: null,
  ...change,
})
const onLock = (change: object = {}) => ({
  state: 'accepted',
  fundingKey: FUNDER,
  termsHash: hash,
  amount: dollars(10),
  held: dollars(10),
  hasReport: false,
  acceptBy: NOW,
  freeCancelBy: NOW + 50n,
  chargeDeadline: NOW + 500n,
  releaseDate: NOW + 900n,
  contestWindow: 60n,
  charges: [],
  ...change,
})

let balance: bigint | null
const read = (body: unknown, status = 200, kept = new Map<string, SectionDisclosure>()) =>
  businessBookings({
    apiUrl: deployment.apiUrl,
    agentKey,
    domain,
    token: TOKEN,
    kept,
    send: (async () => Response.json(toWire(body), { status })) as unknown as typeof fetch,
    client: {
      getBlock: async () => ({ number: 5n, timestamp: NOW }),
      readContract: async (call: { blockNumber: bigint }) => {
        chain.blocks.push({ blockNumber: call.blockNumber })
        if (balance === null) throw new Error('the node timed out')
        return balance
      },
    } as never,
  })
const all = async (...a: Parameters<typeof read>) => {
  const got = await read(...a)
  if (got.seen !== 'all') throw new Error(`own only: ${got.reason}`)
  return got
}

beforeEach(() => {
  chain.backing = {}
  chain.blocks = []
  balance = dollars(10)
})

describe("an agent reading all of its business's bookings", () => {
  it('says each as the lock holds it, every read at one block', async () => {
    chain.backing = { [id(1)]: onLock() }
    const got = await all({ bookings: [listed(1, { cancelledAt: 9n })], more: false })
    expect(got).toMatchObject({ more: false, unlisted: 0 })
    expect(got.bookings).toMatchObject([
      {
        state: 'accepted',
        held: 10,
        agent: { name: 'Cursor' },
        bought: { quantity: expect.any(Number) },
        lateCancellation: { seen: 'cancelled', at: 9n, from: 'avow' },
      },
    ])
    expect(chain.blocks).toEqual([{ blockNumber: 5n }, { blockNumber: 5n }])
  })

  it('says what the lock holds beyond the list, and nothing of it once a read is missing', async () => {
    chain.backing = { [id(1)]: onLock() }
    balance = dollars(50)
    expect((await all({ bookings: [listed(1)], more: false })).unlisted).toBe(40)
    expect((await all({ bookings: [listed(1)], more: true })).unlisted).toBeNull()
    chain.backing[id(2)] = 'down'
    const part = await all({ bookings: [listed(1), listed(2)], more: false })
    expect(part.unlisted).toBeNull()
    expect(part.bookings[1]).toMatchObject({ state: 'unread', held: null, bought: null })
    balance = null
    expect((await all({ bookings: [listed(1)], more: false })).unlisted).toBeNull()
  })

  it("trusts no booking the lock says another key funded, and no words it doesn't hold", async () => {
    chain.backing = {
      [id(1)]: onLock({ fundingKey: `0x${'88'.repeat(20)}` }),
      [id(2)]: onLock({ termsHash: id(9) }),
    }
    const got = await all({ bookings: [listed(1), listed(2)], more: false })
    expect(got.bookings).toMatchObject([
      { state: 'unread', held: null },
      { state: 'accepted', bought: null },
    ])
    expect(got.unlisted).toBeNull()
  })

  it('drops one that can never land, and keeps one still on its way', async () => {
    balance = 0n
    const got = await all({
      bookings: [listed(1, { approvalExpiry: NOW }), listed(2)],
      more: false,
    })
    expect(got.bookings).toMatchObject([{ commitmentId: id(2), state: 'none', held: 0 }])
  })

  it("fills in only what this agent's own folder keeps of a booking Avow shows nothing of", async () => {
    chain.backing = { [id(1)]: onLock(), [id(2)]: onLock() }
    const bookings = [listed(1, { subject: null }), listed(2, { subject: null })]
    const got = await all({ bookings, more: false }, 200, new Map([[id(1), subject]]))
    expect(got.bookings.map((b) => b.bought !== null)).toEqual([true, false])
  })

  it('speaks only for itself when Avow refuses, or answers what it cannot read', async () => {
    const refused = { error: { reason: 'agent.revoked', message: 'No' } }
    expect(await read(refused, 403)).toEqual({ seen: 'own_only', reason: 'agent.revoked' })
    expect(await read({ bookings: [{}], more: false })).toMatchObject({ seen: 'own_only' })
  })
})

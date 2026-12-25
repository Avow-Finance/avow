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
  /** Bookings being read on the lock now, and the most there were at once. */
  now: 0,
  most: 0,
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readBacking: async (_c: unknown, _l: unknown, id: string, _s: unknown, at: object) => {
    chain.blocks.push(at)
    chain.now += 1
    chain.most = Math.max(chain.most, chain.now)
    await new Promise((done) => setTimeout(done, 1))
    chain.now -= 1
    const on = chain.backing[id]
    if (on === 'down') throw new Error('the node timed out')
    return on ?? null
  },
}))
const { businessBookings, PAGES_MOST, READS_AT_ONCE } = await import('./business-bookings.js')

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
/** The place each request to Avow read on from. */
let asked: unknown[] = []
const place = (n: number) => ({ asOf: NOW, releaseDate: NOW + BigInt(n), commitmentId: id(n) })
const read = (body: unknown, status = 200, kept = new Map<string, SectionDisclosure>()) =>
  businessBookings({
    apiUrl: deployment.apiUrl,
    agentKey,
    domain,
    token: TOKEN,
    kept,
    send: (async (_url: unknown, init: RequestInit) => {
      const { after } = JSON.parse(await new Response(init.body).text())
      asked.push(after)
      const answer = typeof body === 'function' ? body(after) : body
      return Response.json(toWire(answer), { status: 'error' in answer ? 403 : status })
    }) as unknown as typeof fetch,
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
  chain.most = 0
  asked = []
  balance = dollars(10)
})

describe("an agent reading all of its business's bookings", () => {
  it('says each as the lock holds it, every read at one block', async () => {
    chain.backing = { [id(1)]: onLock() }
    const got = await all({ bookings: [listed(1, { cancelledAt: 9n })], next: null })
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
    // The lock's token comes from the caller, so no booking's read asks the lock for it again.
    expect(chain.blocks).toEqual([{ blockNumber: 5n }, { blockNumber: 5n, token: TOKEN }])
  })

  it('says what the lock holds beyond the list, and nothing of it once a read is missing', async () => {
    chain.backing = { [id(1)]: onLock() }
    balance = dollars(50)
    expect((await all({ bookings: [listed(1)], next: null })).unlisted).toBe(40)
    chain.backing[id(2)] = 'down'
    const part = await all({ bookings: [listed(1), listed(2)], next: null })
    expect(part.unlisted).toBeNull()
    expect(part.bookings[1]).toMatchObject({ state: 'unread', held: null, bought: null })
    balance = null
    expect((await all({ bookings: [listed(1)], next: null })).unlisted).toBeNull()
  })

  it("trusts no booking the lock says another key funded, and no words it doesn't hold", async () => {
    chain.backing = {
      [id(1)]: onLock({ fundingKey: `0x${'88'.repeat(20)}` }),
      [id(2)]: onLock({ termsHash: id(9) }),
    }
    const got = await all({ bookings: [listed(1), listed(2)], next: null })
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
      next: null,
    })
    expect(got.bookings).toMatchObject([{ commitmentId: id(2), state: 'none', held: 0 }])
  })

  it("fills in only what this agent's own folder keeps of a booking Avow shows nothing of", async () => {
    chain.backing = { [id(1)]: onLock(), [id(2)]: onLock() }
    const bookings = [listed(1, { subject: null }), listed(2, { subject: null })]
    const got = await all({ bookings, next: null }, 200, new Map([[id(1), subject]]))
    expect(got.bookings.map((b) => b.bought !== null)).toEqual([true, false])
  })

  it('reads every page, a few bookings at a time, and says when one of them fails', async () => {
    const pages = (last: object) => (after: { commitmentId: string } | null) =>
      after === null
        ? { bookings: Array.from({ length: 30 }, (_, i) => listed(i + 1)), next: place(30) }
        : last
    for (let n = 1; n <= 31; n++) chain.backing[id(n)] = onLock()
    balance = dollars(310)
    const got = await all(pages({ bookings: [listed(30), listed(31)], next: null }))
    expect(got.bookings).toHaveLength(31)
    expect(got).toMatchObject({ more: false, unlisted: 0 })
    expect(asked).toEqual([null, toWire(place(30))])
    expect(chain.most).toBe(READS_AT_ONCE)
    // One block, one balance and one read for each booking.
    expect(chain.blocks).toHaveLength(32)
    const cut = await all(pages({ error: { reason: 'sandbox.limit_reached', message: 'No' } }))
    expect(cut).toMatchObject({ more: true, unlisted: null })
    expect(cut.bookings).toHaveLength(30)
    // A list that never ends is read so far, and said to be short.
    asked = []
    expect(await all({ bookings: [listed(1)], next: place(1) })).toMatchObject({ more: true })
    expect(asked).toHaveLength(PAGES_MOST)
  })

  it('speaks only for itself when Avow refuses, or answers what it cannot read', async () => {
    const refused = { error: { reason: 'agent.revoked', message: 'No' } }
    expect(await read(refused, 403)).toEqual({ seen: 'own_only', reason: 'agent.revoked' })
    expect(await read({ bookings: [{}], next: null })).toMatchObject({ seen: 'own_only' })
  })
})

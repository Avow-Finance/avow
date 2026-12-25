import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  discloseSection,
  dollars,
  enforceableTerms,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  serviceOfferTerms,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandboxStore } from '../sandbox/store.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { testPing, testSellersList } from '../test/test-sellers.js'

/** What the lock answers for each commitment, or a failed read. */
const lock = vi.hoisted(() => ({
  backing: {} as Record<string, unknown>,
  down: false,
  /** Every lock a commitment was read from. */
  asked: [] as string[],
  revoked: false,
  /** What the key can still move, in micros. */
  keyLeft: 1_000_000_000n,
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readBacking: async (_c: unknown, at: string, id: string) => {
    lock.asked.push(at.toLowerCase())
    if (lock.down) throw new Error('the node timed out')
    return lock.backing[id] ?? null
  },
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => {
    if (lock.down) throw new Error('the node timed out')
    return dollars(1)
  },
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    getBlock: async () => ({ number: 1n, timestamp: now() }),
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'balanceOf'
        ? 0n
        : call.functionName === 'getKey'
          ? { isRevoked: lock.revoked }
          : call.functionName === 'getRemainingLimitWithPeriod'
            ? [lock.keyLeft, 0n]
            : LOCK,
  }),
}))

const { mcpAgent } = await import('./mcp.js')
const { fileStore, SANDBOX_DIR } = await import('./platform.js')
const { addCommitment, loadAgentItem } = await import('../sandbox/store.js')

const now = () => BigInt(Math.floor(Date.now() / 1000))
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const SALT: Hex = `0x${'5a'.repeat(32)}`
const FUNDED: Hex = `0x${'ab'.repeat(32)}`

/** Avow with none of the routes a test doesn't serve itself. */
const noRoute = () => json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)

/** A new folder, holding an agent its business approved unless it's to hold none. */
async function folder(connected = true, oneTimeLimit?: bigint) {
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-commitments-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  if (connected) {
    const made = await folderWithAgent('sandbox-buyer', {
      suppliers: [testPing.supplier],
      categories: [SERVICE_CATEGORY],
      ...(oneTimeLimit === undefined ? {} : { oneTimeLimit }),
    })
    await store.write('agent', (await made.store.read('agent')) ?? '')
  }
  const agent = (
    api: (path: string, body: unknown) => Response = noRoute,
    zone: string | null = null,
  ) =>
    mcpAgent(dir, {
      zone: () => zone,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        if (path === '/config.json') {
          return json({ ...wire(deployment), testSellers: testSellersList })
        }
        const { body } = init ?? {}
        return api(path, body ? JSON.parse(await new Response(body).text()) : null)
      }) as typeof globalThis.fetch,
    })
  return { store, agent }
}

/** Books one test ping in the folder, accepted on the lock, as the SDK records it. */
async function booked(
  store: SandboxStore,
  id: string,
  o: {
    terms?: 'other'
    lock?: Hex
    amount?: bigint
    held?: bigint
    funder?: Hex
    /** Whether free cancellation is over, so a late one may have been recorded. */
    past?: boolean
  } = {},
) {
  const terms = serviceOfferTerms(testPing, 1, now(), settlement)
  const commitmentId = `0x${id.repeat(32)}` as Hex
  const hash = termsHash(terms, SALT)
  await addCommitment(store, {
    reference: {
      kind: 'commitment',
      chainId: deployment.chainId,
      lock: o.lock ?? LOCK,
      commitmentId,
      side: 'buyer',
      termsHash: hash,
    },
    amount: o.amount ?? terms.backing.amount,
    supplier: testPing.supplier,
    mandateHash: `0x${'cd'.repeat(32)}`,
    madeAt: now(),
    price: dollars(1),
    subject: discloseSection(terms, SALT, 'subject'),
    fundedIn: FUNDED,
    chosen: 'This agent picked the cheapest, as you asked.',
  })
  const held = enforceableTerms(terms)
  lock.backing[commitmentId] = {
    ...held,
    ...(o.past ? { freeCancelBy: now() - 60n } : {}),
    fundingKey: o.funder ?? (await loadAgentItem(store))?.mandate.message.agentKey ?? LOCK,
    state: 'accepted',
    amount: terms.backing.amount,
    held: o.held ?? terms.backing.amount,
    hasReport: false,
    termsHash: o.terms === 'other' ? `0x${'99'.repeat(32)}` : hash,
    charges: [],
  }
}

beforeEach(() => {
  lock.backing = {}
  lock.down = false
  lock.asked = []
  lock.revoked = false
  lock.keyLeft = dollars(1000)
})

describe('the commitments tool', () => {
  it("answers from the lock and the folder, in the person's zone, with a receipt", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    const told = await agent().call('commitments', { timeZone: 'Asia/Tokyo' })
    expect(told.isError).toBe(false)
    expect(told.text).toMatch(/^This agent has committed you to 1 open booking, 1 unit of "/)
    expect(told.text).toContain('(test business)')
    expect(told.text).toContain('(UTC+9)')
    expect(told.structured).toMatchObject({
      commitments: [{ receipt: expect.stringContaining('#receipt=') }],
    })
    const { commitments } = told.structured as { commitments: Record<string, unknown>[] }
    expect(commitments).toMatchObject([
      {
        state: 'accepted',
        price: 1,
        whyThisSeller: 'This agent picked the cheapest, as you asked.',
        bought: { quantity: 1, matches: 'lock' },
      },
    ])
    expect(() => JSON.stringify(told.structured)).not.toThrow()
  })

  it("shows no words of what was bought that the lock's terms hash doesn't hold", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1', { terms: 'other' })
    const told = await agent().call('commitments', {})
    expect(told.text).not.toContain(testPing.item.name)
    expect(told.structured).toMatchObject({ commitments: [{ bought: null }] })
  })

  it("says it doesn't know when the chain doesn't answer", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    lock.down = true
    const told = await agent().call('commitments', { timeZone: 'Asia/Tokyo' })
    expect(told.text).toMatch(/^I don't know whether this agent has committed you to anything/)
    expect(told.text).toContain("I don't know how much more it can reserve")
    expect(told.text).not.toMatch(/hasn't committed you/)
    expect(told.structured).toMatchObject({ held: { amount: null }, allowance: { at: 'unread' } })
  }, 15_000)

  it("doesn't give a figure for what's left when Avow doesn't answer with the newest limits", async () => {
    const { agent } = await folder()
    const told = await agent(() => json({}, 500)).call('commitments', {})
    expect(told.structured).toMatchObject({ allowance: { at: 'unread' } })
  }, 60_000)

  it("doesn't call a folder it can't read an empty one", async () => {
    const { store, agent } = await folder()
    await store.write('state', 'not json')
    const told = await agent().call('commitments', {})
    expect(told.isError).toBe(true)
    expect(told.text).toMatch(/^I couldn't read what this agent committed you to, so I don't know/)
  })

  it('counts a record that no longer reads, and keeps it when the agent books again', async () => {
    const { store, agent } = await folder()
    await store.write('state', JSON.stringify({ version: 1, commitments: [{ amount: 'x' }] }))
    await booked(store, 'a1')
    const told = await agent().call('commitments', {})
    expect(told.structured).toMatchObject({ unreadableRecords: 1, commitments: [{}] })
  })

  it("reads only the business's own lock, whatever lock a record names", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    await booked(store, 'b2', { lock: `0x${'66'.repeat(20)}`, held: dollars(5000) })
    const told = await agent().call('commitments', {})
    expect(new Set(lock.asked)).toEqual(new Set([LOCK.toLowerCase()]))
    expect(JSON.stringify(told)).not.toContain('5,000')
    expect(told.structured).toMatchObject({ unreadableRecords: 1, commitments: [{}] })
    expect((told.structured.commitments as unknown[]).length).toBe(1)
    expect(told.text).toContain("I don't know where 1 more stands")
  })

  it("leaves out another agent's booking on the same lock, by the key that funded it", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    await booked(store, 'b2', { funder: `0x${'77'.repeat(20)}`, held: dollars(5000) })
    const told = await agent().call('commitments', {})
    expect(told.text).toContain('1 open booking')
    expect(told.structured).toMatchObject({ held: { amount: 1 }, otherKeys: 1, total: 1 })
    expect(told.structured.otherKeyPages).toEqual([
      `https://testnet.avow.finance/#agent-0x${'77'.repeat(20)}`,
    ])
  })

  it('counts one commitment once, however often the folder records it', async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    await booked(store, 'a1')
    const told = await agent().call('commitments', {})
    expect(told.text).toContain('1 open booking')
    expect(told.structured).toMatchObject({ held: { amount: 1 }, unreadableRecords: 0 })
  })

  it("takes the reserve and what's held from the lock, and never from the folder", async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1', { amount: dollars(900), held: 250_000n })
    const told = await agent().call('commitments', {})
    expect(told.structured).toMatchObject({
      held: { amount: 0.25 },
      commitments: [{ amount: 1, held: 0.25 }],
    })
    expect(JSON.stringify(told)).not.toContain('$900')
  })

  it('lists ten at a time and takes after for the rest', async () => {
    const { store, agent } = await folder()
    for (let i = 10; i < 23; i++) await booked(store, `${i}`)
    const first = await agent().call('commitments', {})
    expect(first.structured).toMatchObject({ more: 3 })
    const rest = await agent().call('commitments', { after: first.structured.next })
    expect(rest.structured.commitments).toHaveLength(3)
    expect(rest.structured).toMatchObject({ more: 0, next: null })
    for (const after of [10, 'x']) {
      expect((await agent().call('commitments', { after })).isError).toBe(true)
    }
  })

  it('says an unconnected folder still holds records of bookings', async () => {
    const { store, agent } = await folder(false)
    await booked(store, 'a1')
    const told = await agent().call('commitments', {})
    expect(told.text).toMatch(/^This folder holds a record of 1 booking, and I don't know where/)
    expect(told.text).not.toContain("hasn't committed")
  })

  it('asks Avow only for its own bookings past free cancellation, and says what Avow recorded', async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1', { past: true })
    await booked(store, 'b2')
    await booked(store, 'c3', { past: true, funder: `0x${'77'.repeat(20)}` })
    const asked: unknown[] = []
    const avow = (path: string, body: unknown) => {
      if (path !== SANDBOX_PATHS.lateCancellations) return noRoute()
      asked.push(body)
      return json({ cancellations: [] })
    }
    const told = await agent(avow).call('commitments', {})
    expect(asked).toEqual([{ commitmentIds: [`0x${'a1'.repeat(32)}`] }])
    expect(told.text).not.toContain('cancelled it late')
    expect(told.text).toContain('2 open bookings')
    // With no such route, or none that answers, it says it can't see one.
    for (const api of [noRoute, () => json({ cancellations: 'none' })]) {
      const unseen = await agent(api).call('commitments', {})
      expect(unseen.isError).toBe(false)
      expect(unseen.text).toContain("I can't see that")
    }
  }, 60_000)

  it('asks Avow for every agent only when told to, and says when it can see only its own', async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    const asked: string[] = []
    const avow = (path: string) => {
      asked.push(path)
      return path === SANDBOX_PATHS.businessBookings
        ? json({ bookings: [], more: false })
        : noRoute()
    }
    const own = await agent(avow).call('commitments', {})
    expect(asked).not.toContain(SANDBOX_PATHS.businessBookings)
    expect(own.structured).toMatchObject({ covers: 'this_agent' })
    const all = await agent(avow).call('commitments', { allAgents: true })
    expect(asked).toContain(SANDBOX_PATHS.businessBookings)
    expect(all.structured).toMatchObject({ covers: 'all_agents' })
    const alone = await agent().call('commitments', {
      allAgents: true,
      after: `0x${'1'.repeat(64)}`,
    })
    expect(alone.text).toMatch(/^I can only see my own bookings right now/)
    expect(alone.structured).toMatchObject({ covers: 'this_agent', total: 1, ownOnly: {} })
    expect((await agent().call('commitments', { allAgents: 'yes' })).isError).toBe(true)
  }, 60_000)

  it('still answers once the agent was stopped, since its commitments stand', async () => {
    const { store, agent } = await folder()
    await booked(store, 'a1')
    lock.revoked = true
    const told = await agent().call('commitments', {})
    expect(told.isError).toBe(false)
    expect(told.text).toContain('1 open booking')
    expect(told.text).toContain('was stopped, so it can reserve nothing more')
  })

  it('counts a one-time limit the key already spent, here and in authority', async () => {
    // The mandate has room again once the reserve came back, and the key moves nothing more.
    lock.keyLeft = 0n
    const agent = (await folder(true, dollars(190))).agent()
    const told = await agent.call('commitments', {})
    expect(told.structured).toMatchObject({ allowance: { canReserveNow: 0, keyLeftOnce: 0 } })
    expect(told.text).toContain('can reserve nothing more right now')
    const authority = await agent.call('authority', {})
    expect(authority.structured).toMatchObject({ canCommitNow: 0, movedOnceLeft: 0 })
    // The key has no daily limit, so nothing is said of one.
    expect(authority.text).toContain('Its key has a one-time limit, with $0 of it left for good.')
    expect(authority.text).not.toMatch(/no limit a day|of today's/)
  })

  it('says an account with nothing booked, and an agent with no business, hold nothing', async () => {
    const empty = await (await folder()).agent().call('commitments', {})
    expect(empty.text).toMatch(
      /^This agent's current key hasn't committed you to anything\. If you /,
    )
    expect(empty.text).toContain('counts one agent key only')
    const none = await (await folder(false)).agent().call('commitments', {})
    expect(none.text).toMatch(/^This agent hasn't committed you to anything\. If you connected an /)
  })

  it("reads the computer's zone only where the server says it's the person's", async () => {
    const { agent } = await folder()
    const here = await agent(undefined, 'Asia/Tokyo').call('commitments', {})
    expect(here.structured).toMatchObject({ timeZone: 'UTC+9', timeZoneFrom: 'computer' })
    const named = await agent(undefined, 'Asia/Tokyo').call('commitments', { timeZone: 'UTC' })
    expect(named.structured).toMatchObject({ timeZone: 'UTC', timeZoneFrom: 'call' })
    const away = await agent().call('commitments', {})
    expect(away.structured).toMatchObject({ timeZone: 'UTC', timeZoneFrom: 'utc' })
  })

  it('takes only a time zone the calendar knows, and else says the time is UTC, never at an offset a want kept', async () => {
    const { store, agent } = await folder()
    const refused = await agent().call('commitments', { timeZone: 'Tokyo time' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('IANA time zone')
    await store.write(
      'want',
      JSON.stringify(
        toWire({
          version: 1,
          want: { what: 'ping', quantity: 1, deliverBy: 1n, maxTotal: 1n, offsetMinutes: 540 },
          offer: `0x${'11'.repeat(32)}`,
          supplier: testPing.supplier,
        }),
      ),
    )
    const told = await agent().call('commitments', {})
    expect(told.structured).toMatchObject({ timeZone: 'UTC' })
    expect(told.text).toContain('Times and days here are in UTC')
  })
})

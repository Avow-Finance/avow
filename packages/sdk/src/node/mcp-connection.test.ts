import { pairingCode } from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { approvalLink, type ConnectOptions } from '../sandbox/connect.js'
import type { KeyStanding } from '../sandbox/key-standing.js'
import { type AgentItem, memoryStore, write } from '../sandbox/store.js'
import { enrolledBusiness, TOKEN } from '../test/sandbox-business.js'
import { mcpConnection } from './mcp-connection.js'

const BUSINESS = 'sandbox-9df2eec2a472a1819d20fba1f8a6f70a232f6447'
const OTHER = 'sandbox-1111111111111111111111111111111111111111'

/**
 * A connect that asks, holds the request until the administrator approves it, and then hands back
 * the agent item. A request that named no business is bound to BUSINESS when approved. What it was
 * asked with is kept for the test to read.
 */
function fakeConnect(failure?: Error) {
  const agentKey = privateKeyToAccount(generatePrivateKey()).address
  const asks: ConnectOptions[] = []
  let approve: () => void = () => {}
  const approved = new Promise<void>((done) => {
    approve = done
  })
  const connect = async (o: ConnectOptions): Promise<AgentItem> => {
    asks.push(o)
    o.onEvent?.({
      type: 'asked',
      businessId: o.businessId ?? null,
      agentKey,
      pairingCode: pairingCode(agentKey),
      label: o.label,
    })
    if (failure) throw failure
    o.onEvent?.({ type: 'waiting', expiresAt: 1_800_003_600n })
    await approved
    if (!o.businessId) o.onEvent?.({ type: 'bound', businessId: BUSINESS })
    o.onEvent?.({ type: 'approved', agentId: 'agt_research' })
    return {
      business: { token: TOKEN },
      mandate: {
        message: {
          actions: ['reserve', 'cancel'],
          paymentLimits: [],
          businessId: o.businessId ?? BUSINESS,
          agentId: 'agt_research',
          expiry: 1_900_000_000n,
        },
      },
    } as unknown as AgentItem
  }
  return { connect, asks, approve, agentKey }
}

describe('the MCP connection', () => {
  it('picks up a request saved in the folder when asked its status, with the same request', async () => {
    const fake = fakeConnect()
    const store = memoryStore()
    // A request another copy of the server made, which nothing here is waiting on.
    await store.write(
      'request',
      JSON.stringify({ agentKey: generatePrivateKey(), businessId: BUSINESS, label: 'Card test' }),
    )
    const connection = mcpConnection({ store, connect: fake.connect })
    expect(await connection.state()).toMatchObject({ at: 'saved', businessId: BUSINESS })
    expect(await connection.status()).toMatchObject({
      at: 'waiting',
      businessId: BUSINESS,
      label: 'Card test',
    })
    expect(fake.asks[0]).toMatchObject({ businessId: BUSINESS, label: 'Card test', sell: false })
    fake.approve()
    await expect
      .poll(() => connection.status())
      .toMatchObject({ at: 'connected', businessId: BUSINESS })
    expect(fake.asks).toHaveLength(1)
  })

  it("asks with Avow's trial proposal when the model sets try, and only then", async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    await connection.start({ businessId: null, label: 'Research agent', sell: false, trial: true })
    expect(fake.asks[0]?.proposal).toBe('try')
    const plain = fakeConnect()
    await mcpConnection({ store: memoryStore(), connect: plain.connect }).start({
      businessId: null,
      label: 'Research agent',
      sell: false,
    })
    expect(plain.asks[0] && 'proposal' in plain.asks[0]).toBe(false)
  })

  it('keeps the trial when it resumes a request saved with one', async () => {
    const fake = fakeConnect()
    const store = memoryStore()
    await store.write(
      'request',
      JSON.stringify({
        agentKey: generatePrivateKey(),
        businessId: null,
        label: 'Trial',
        trial: true,
      }),
    )
    await mcpConnection({ store, connect: fake.connect }).status()
    expect(fake.asks[0]).toMatchObject({ label: 'Trial', proposal: 'try' })
  })

  it('asks without a business, waits for whoever approves, and connects to their business', async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    const waiting = await connection.start({
      businessId: null,
      label: 'Research agent',
      sell: false,
    })
    expect(waiting).toEqual({
      at: 'waiting',
      businessId: null,
      label: 'Research agent',
      agentKey: fake.agentKey,
      pairingCode: pairingCode(fake.agentKey),
      link: approvalLink(fake.agentKey),
      expiresAt: 1_800_003_600,
    })
    // The connect was asked with no business at all.
    expect(fake.asks[0]?.businessId).toBeUndefined()
    // Asking again without one answers with the same request, and naming one while it waits is
    // refused, since a key asks one business at a time.
    expect(await connection.start({ businessId: null, label: null, sell: false })).toEqual(waiting)
    await expect(connection.start({ businessId: OTHER, label: null, sell: false })).rejects.toThrow(
      'whoever opens its link',
    )
    fake.approve()
    await expect
      .poll(() => connection.state())
      .toMatchObject({ at: 'connected', businessId: BUSINESS, agentId: 'agt_research' })
  })

  it('answers once Avow holds the request, keeps waiting, and reports the connection', async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    expect(await connection.state()).toEqual({ at: 'none' })

    const waiting = await connection.start({
      businessId: BUSINESS,
      label: 'Research agent',
      sell: false,
    })
    expect(waiting).toEqual({
      at: 'waiting',
      businessId: BUSINESS,
      label: 'Research agent',
      agentKey: fake.agentKey,
      pairingCode: pairingCode(fake.agentKey),
      link: approvalLink(fake.agentKey),
      expiresAt: 1_800_003_600,
    })
    expect(await connection.state()).toEqual(waiting)

    // Asking the same business again answers with the same request, and asks nothing new.
    expect(await connection.start({ businessId: BUSINESS, label: null, sell: false })).toEqual(
      waiting,
    )
    expect(fake.asks).toHaveLength(1)
    // It asks one business at a time.
    await expect(connection.start({ businessId: OTHER, label: null, sell: false })).rejects.toThrow(
      'one business at a time',
    )

    fake.approve()
    await expect
      .poll(() => connection.state())
      .toEqual({
        at: 'connected',
        businessId: BUSINESS,
        agentId: 'agt_research',
        expiry: 1_900_000_000,
      })
  })

  it('waits in one status call and answers the moment the approval lands', async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    await connection.start({ businessId: BUSINESS, label: 'Research agent', sell: false })
    // Nobody approves within the wait, so it answers that the request still waits.
    expect(await connection.status(30)).toMatchObject({ at: 'waiting' })
    const started = Date.now()
    const answered = connection.status(10_000)
    setTimeout(fake.approve, 20)
    expect(await answered).toMatchObject({ at: 'connected', businessId: BUSINESS })
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('answers a status wait at once when there is nothing to wait for', async () => {
    const connection = mcpConnection({ store: memoryStore(), connect: fakeConnect().connect })
    const started = Date.now()
    expect(await connection.status(10_000)).toEqual({ at: 'none' })
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('asks with two calls at once only once, so the agent never makes two keys', async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    const ask = { businessId: BUSINESS, label: null, sell: false }
    const [a, b] = await Promise.all([connection.start(ask), connection.start(ask)])
    expect(a).toEqual(b)
    expect(fake.asks).toHaveLength(1)
  })

  it('fails with the reason when the ask never reaches Avow, and lets the model ask again', async () => {
    const unknown = new Error(
      `Avow has no sandbox business ${OTHER}. Copy its ID from the console.`,
    )
    const failing = fakeConnect(unknown)
    const store = memoryStore()
    const connection = mcpConnection({ store, connect: failing.connect })
    await expect(connection.start({ businessId: OTHER, label: null, sell: false })).rejects.toThrow(
      unknown.message,
    )
    expect(await connection.state()).toEqual({
      at: 'failed',
      businessId: OTHER,
      reason: unknown.message,
    })
    // The failed ask leaves the way open, here for the business the model meant.
    await expect(
      connection.start({ businessId: BUSINESS, label: null, sell: false }),
    ).rejects.toThrow()
    expect(failing.asks.map((a) => a.businessId)).toEqual([OTHER, BUSINESS])
  })

  it('resumes a request a restart left in the folder, under the name it asked with', async () => {
    const store = memoryStore()
    await write(store, 'request', {
      agentKey: generatePrivateKey(),
      businessId: BUSINESS,
      label: 'Research agent',
    })
    const fake = fakeConnect()
    const connection = mcpConnection({ store, connect: fake.connect })
    expect(await connection.state()).toEqual({
      at: 'saved',
      businessId: BUSINESS,
      label: 'Research agent',
    })
    await connection.start({ businessId: BUSINESS, label: null, sell: true })
    expect(fake.asks[0]).toMatchObject({
      businessId: BUSINESS,
      label: 'Research agent',
      sell: true,
    })
  })

  it('names a request made without a name the way the terminal does', async () => {
    const fake = fakeConnect()
    const connection = mcpConnection({ store: memoryStore(), connect: fake.connect })
    await connection.start({ businessId: BUSINESS, label: null, sell: false })
    expect(fake.asks[0]?.label).toBe('your agent')
  })

  it('says a folder whose key its business revoked is stopped, wherever it would say connected', async () => {
    const { store, agentKey } = await enrolledBusiness()
    const fake = fakeConnect()
    const read: string[] = []
    let standing: KeyStanding = 'revoked'
    const connection = mcpConnection({
      store,
      connect: fake.connect,
      keyStanding: async (item) => {
        read.push(item.mandate.message.agentKey)
        return standing
      },
    })
    const stopped = { at: 'revoked', businessId: 'sandbox-business', agentId: 'agt_test' }
    // The folder's own record still reads as connected, and only the chain says otherwise.
    expect(await connection.state()).toMatchObject({ at: 'connected' })
    expect(await connection.start({ businessId: null, label: null, sell: false })).toEqual(stopped)
    expect(await connection.status()).toEqual(stopped)
    expect(await connection.checked()).toEqual(stopped)
    // It asked nobody with the revoked key, and read the chain once, since a revoked key stays so.
    expect(fake.asks).toEqual([])
    standing = 'live'
    expect(await connection.checked()).toEqual(stopped)
    expect(read).toEqual([agentKey])
  })

  it('says connected when the chain shows the key live, or when the read fails', async () => {
    for (const standing of ['live', 'unread'] as const) {
      const { store } = await enrolledBusiness()
      const connection = mcpConnection({ store, keyStanding: async () => standing })
      expect(await connection.status()).toMatchObject({ at: 'connected', agentId: 'agt_test' })
    }
    const { store } = await enrolledBusiness()
    const throwing = mcpConnection({
      store,
      keyStanding: async () => {
        throw new Error('no chain')
      },
    })
    expect(await throwing.checked()).toMatchObject({ at: 'connected' })
  })
})

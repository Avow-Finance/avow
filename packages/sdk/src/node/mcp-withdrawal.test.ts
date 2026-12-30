import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  API_PATHS,
  dollars,
  keychainSignatureCheck,
  SANDBOX_PATHS,
  type SignatureCheck,
  toWire,
} from '@avow-finance/spec'
import { recoverAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type AskedChain, askingFolder } from '../test/asked-order.js'
import { LOCK } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * An order or a thread its person asked to drop while the agent's key can fund it and nobody has to
 * approve it. Whatever Avow answers, nothing new is funded for it from this folder.
 */
const chain = vi.hoisted((): AskedChain => ({ witness: null, onLock: null, profile: null }))
/** Whether the lock can't be read just now. */
const unread = vi.hoisted(() => ({ on: false }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
  }),
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => async (c: Parameters<SignatureCheck>[0]) =>
    // A seller's mandate is signed by the account's root key alone, outside any envelope.
    (await keychainSignatureCheck(() => false)(c)) ||
    (await recoverAddress({ hash: c.digest, signature: c.signature }).then(
      (at) => at.toLowerCase() === c.signer.toLowerCase(),
      () => false,
    )),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () => ({ active: true, expiry: null, witness: chain.witness }),
}))
vi.mock('../sandbox/mailbox-context.js', async (original) => {
  const real = await original<typeof import('../sandbox/mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => {
        if (unread.on) throw new Error('No answer')
        return chain.onLock
      },
      supplierProfile: async () => chain.profile,
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')

const WAIT = 20_000
vi.setConfig({ testTimeout: 2 * WAIT })
const step = (taken: () => void | Promise<void>) =>
  vi.waitFor(taken, { timeout: WAIT, interval: 10 })
/** Long enough for a server that polls every millisecond to act on what changed. */
const settle = () => new Promise((done) => setTimeout(done, 700))

beforeEach(() => {
  chain.onLock = null
  unread.on = false
})

const refusal = (status: number, error: object) => () =>
  new Response(JSON.stringify({ error: { message: 'No', ...error } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** Each way Avow can leave a withdrawal unconfirmed. */
const REFUSALS = {
  'a rate limit': refusal(429, { reason: 'request.rate_limited' }),
  'an order out of step': refusal(409, { reason: 'order.out_of_step' }),
  'a reserve that can still land': refusal(409, {
    reason: 'order.out_of_step',
    retryAt: String(Math.floor(Date.now() / 1000) + 180),
  }),
  'a key it does not know': refusal(403, { reason: 'request.signer_unknown' }),
  'an answer nobody can read': () => new Response('{}', { status: 200 }),
} as const

/** A server whose key can spend, on a folder of its own, whose withdrawals Avow answers as given. */
async function dropping(
  answer: () => Response | Promise<Response>,
  opens = false,
  before: (path: string) => void | Promise<void> = () => {},
) {
  const w = await askingFolder(chain, undefined, 'never', opens)
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-drop-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  await store.write('agent', (await w.store.read('agent')) ?? '')
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const raw = init?.body
    const said =
      raw && (typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array))
    const declines = said ? JSON.parse(said).move?.kind === 'decline' : false
    if (pathname.endsWith('/withdraw') || declines) return answer()
    await before(pathname)
    return w.fetch(input, init)
  }) as typeof globalThis.fetch
  /** A server that answers a call once its order moves on, or after `orderWait` milliseconds. */
  const start = (orderWait = 100) => mcpAgent(dir, { fetch, pollEvery: 1, orderWait })
  return { ...w, files: store, start, server: start() }
}

type Dropping = Awaited<ReturnType<typeof dropping>>

/** The id of an order for two units, sent and not yet quoted. */
async function ordered(w: Dropping): Promise<string> {
  await w.server.call('order', { offer: toWire(w.version), quantity: 2 })
  return String(w.seen.orders[0]?.orderId)
}

/** The id of a thread the server opened, which waits on its seller. */
async function opened(w: Dropping): Promise<string> {
  const said = await w.server.call('negotiate', {
    offer: toWire(w.version),
    quantity: 2,
    unit_price: 45,
  })
  return String(said.structured.order)
}

describe.each(Object.entries(REFUSALS))('a drop Avow answers with %s', (_kind, answer) => {
  it('funds no service order its seller quotes after', async () => {
    const w = await dropping(answer)
    await w.server.call('order', { offer: toWire(w.version), quantity: 2 })
    const orderId = String(w.seen.orders[0]?.orderId)
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    expect(dropped.isError).toBe(true)
    expect(dropped.text).toContain(`Avow hasn't confirmed that order ${orderId} is withdrawn.`)
    expect(dropped.text).toContain('Your lock holds nothing for it.')
    await w.sellerQuotes()
    await settle()
    expect(w.seen.reserves).toEqual([])
    // Neither a call that names it nor a server started since funds it.
    await w.server.call('order', { order: orderId })
    await w.start().call('order', { order: orderId })
    await settle()
    expect(w.seen.reserves).toEqual([])
  })

  it('funds no thread its seller agrees to after', async () => {
    const w = await dropping(answer, true)
    const opened = await w.server.call('negotiate', {
      offer: toWire(w.version),
      quantity: 2,
      unit_price: 45,
    })
    const orderId = String(opened.structured.order)
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    expect(dropped.isError).toBe(true)
    expect(dropped.text).toContain(`Avow hasn't confirmed that order ${orderId} is withdrawn.`)
    expect(dropped.text).toContain('Your lock holds nothing for it.')
    w.sellerBargains({ acceptAt: dollars(44) })
    await w.server.call('negotiate', { order: orderId })
    await w.start().call('negotiate', { order: orderId })
    await settle()
    expect(w.seen.reserves).toEqual([])
  })
})

describe('a drop Avow does not confirm', () => {
  const refuses = REFUSALS['a rate limit']

  it.each([
    ['service order', false],
    ['thread', true],
  ])('covers that %s alone, so the same thing can be bought afresh', async (_what, opens) => {
    const w = await dropping(refuses, opens)
    const first = opens ? await opened(w) : await ordered(w)
    await w.server.call('withdraw_order', { order: first })
    await settle()
    // The person changes their mind and asks for the same units of the same offer.
    await w.server.call('order', { offer: toWire(w.version), quantity: 2 })
    const second = String(w.seen.orders.at(-1)?.orderId)
    expect(second).not.toBe(first)
    await w.sellerQuotes()
    await step(() => expect(w.seen.reserves).toHaveLength(1))
  })

  it('keeps the drop before it asks Avow, so a server that dies in between funds nothing', async () => {
    const kept: string[] = []
    const w = await dropping(async () => {
      kept.push((await w.files.read('dropped')) ?? '')
      return new Promise<never>(() => {})
    })
    const orderId = await ordered(w)
    void w.server.call('withdraw_order', { order: orderId })
    await step(() => expect(kept).toHaveLength(1))
    expect(kept[0]).toContain(orderId)
    await w.server.stop()
    const next = w.start()
    await w.sellerQuotes()
    await next.call('order', { order: orderId })
    await settle()
    expect(w.seen.reserves).toEqual([])
  })

  it('says the lock holds a reserve made before, with its receipt', async () => {
    const w = await dropping(refuses)
    const orderId = await ordered(w)
    await w.sellerQuotes()
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await step(() => expect(w.seen.reports).toBe(1))
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    expect(dropped.isError).toBe(true)
    expect(dropped.text).toContain('Your lock already holds a reserve for it, made before this')
    expect(dropped.text).toMatch(/Its receipt is https:\/\/\S+#receipt=/)
    expect(dropped.text).toContain("your person can cancel it in Avow's console")
    expect(dropped.text).not.toMatch(/holds nothing|nothing (is|was) reserved/i)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('says a reserve already on its way may still land, and asks for no other', async () => {
    const w = await dropping(refuses)
    w.avow.reserve = 'on_its_way'
    const orderId = await ordered(w)
    await w.sellerQuotes()
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    expect(dropped.text).toContain(
      'A reserve for it may be on its way and could still reach your lock',
    )
    expect(dropped.text).not.toMatch(/holds nothing|nothing (is|was) reserved/i)
    await w.server.call('order', { order: orderId })
    await settle()
    expect(w.seen.reserves).toHaveLength(1)
  })

  it("says so when the lock can't be read, and asks for nothing more", async () => {
    const w = await dropping(refuses)
    w.avow.reserve = 'on_its_way'
    const orderId = await ordered(w)
    await w.sellerQuotes()
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    unread.on = true
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    unread.on = false
    expect(dropped.text).toContain("Your lock couldn't be read")
    expect(dropped.text).not.toMatch(/holds nothing|nothing (is|was) reserved/i)
    await w.server.call('order', { order: orderId })
    await settle()
    expect(w.seen.reserves).toHaveLength(1)
  })

  it.each([
    ['is empty', () => ''],
    ['is cut short', (text: string) => text.slice(0, -4)],
    ['holds no list', () => '{}'],
    ['names its list otherwise', (text: string) => text.replace('"dropped"', '"drops"')],
    ['holds an entry with no order', (text: string) => text.replace('"orderId"', '"id"')],
    ['holds a time as a number', (text: string) => text.replace(/"at":\s*"(\d+)"/, '"at":$1')],
    ['holds a commitment cut short', (text: string) => text.replace(/(0x[0-9a-f]{40})\w+/, '$1')],
  ])('funds nothing and says why when its record %s', async (_how, damage) => {
    const w = await dropping(refuses)
    const orderId = await ordered(w)
    await w.server.call('withdraw_order', { order: orderId })
    const text = (await w.files.read('dropped')) ?? ''
    expect(damage(text)).not.toBe(text)
    await w.files.write('dropped', damage(text))
    // Nothing now says which orders were dropped, so none is funded, a new one among them.
    await w.server.call('order', { offer: toWire(w.version), quantity: 2 })
    await w.sellerQuotes()
    const second = String(w.seen.orders.at(-1)?.orderId)
    // This server answers the moment it refuses, however long a busy machine takes to get there.
    const said = await w.start(WAIT).call('order', { order: second })
    expect(said.isError).toBe(true)
    expect(said.text).toContain("record of the orders your person dropped can't be read")
    await settle()
    expect(w.seen.reserves).toEqual([])
    // Dropping one still asks Avow, and leaves the record for a person to look at.
    const again = await w.server.call('withdraw_order', { order: second })
    expect(again.text).toContain("Avow hasn't confirmed")
    expect(await w.files.read('dropped')).toBe(damage(text))
  })

  it('waits for a reserve it was asking for as the person dropped it', async () => {
    let asking = false
    const w = await dropping(refuses, false, async (path) => {
      if (path !== API_PATHS.reserveApprovals) return
      asking = true
      await new Promise((done) => setTimeout(done, 1_000))
    })
    const orderId = await ordered(w)
    await w.sellerQuotes()
    await step(() => expect(asking).toBe(true))
    const dropped = await w.server.call('withdraw_order', { order: orderId })
    expect(dropped.text).toContain('Your lock already holds a reserve for it')
  })
})

it('funds both when nobody drops them', async () => {
  const w = await dropping(REFUSALS['a rate limit'])
  await w.server.call('order', { offer: toWire(w.version), quantity: 2 })
  await w.sellerQuotes()
  await step(() => expect(w.seen.reserves).toHaveLength(1))
  chain.onLock = null
  const t = await dropping(REFUSALS['a rate limit'], true)
  t.sellerBargains({ acceptAt: dollars(44) })
  await t.server.call('negotiate', { offer: toWire(t.version), quantity: 2, unit_price: 45 })
  await step(() => expect(t.seen.reserves).toHaveLength(1))
})

import {
  bookingApprovalLapse,
  enforceableTerms,
  keychainSignatureCheck,
  pairingCode,
  SANDBOX_PATHS,
  type SignatureCheck,
} from '@avow-finance/spec'
import { recoverAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mcpServed, placeWords } from '../mcp-entry.js'
import { SANDBOX_CONSOLE_URL } from '../sandbox/connect.js'
import { openOrderFor, openWork } from '../sandbox/open-work.js'
import { wire } from '../test/agent-folder.js'
import { type AskedChain, askingFolder, keychainAnswers, REQUEST } from '../test/asked-order.js'
import { approveOnPage } from '../test/passkey-page.js'
import { LOCK } from '../test/sandbox-business.js'
import { CONNECTED_LIMIT_MS, CONNECTED_STEP_MS } from './host-calls.js'
import { TOOL_SET_OF } from './tool-sets.js'

/**
 * The tools of a connected app, whose agent's key only signs, over a server that holds many. The
 * seller, the asks and the checks are the SDK's own. Avow and the chain are stood in for.
 */
const { chain, chains } = vi.hoisted(() => {
  const chain: AskedChain = { witness: null, onLock: null, profile: null }
  /** The chain each customer's store and account read, where a test has more than one. */
  const chains = new Map<unknown, AskedChain>()
  return { chain, chains }
})
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod'
        ? [1_000_000_000n, 0n]
        : (keychainAnswers(chain, call.functionName) ?? LOCK),
    getBlock: async () => ({
      timestamp: chain.finalized ?? BigInt(Math.floor(Date.now() / 1000)),
    }),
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
  readAgentKey: async (_client: unknown, account: string) => ({
    active: true,
    expiry: null,
    witness: (chains.get(account.toLowerCase()) ?? chain).witness,
  }),
}))
vi.mock('../sandbox/mailbox-context.js', async (original) => {
  const real = await original<typeof import('../sandbox/mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => {
      const its = chains.get(o?.store) ?? chain
      return {
        ...(await real.mailboxContext(o)),
        held: async () => {
          if (its.unread) throw new Error('the lock could not be read')
          return its.onLock
        },
        supplierProfile: async () => its.profile,
      }
    },
  }
})

beforeEach(() => {
  chain.onLock = null
  chain.signsOnly = true
  chain.unread = false
  delete chain.finalized
  chains.clear()
})

/** What no answer may say unless the lock was read and showed it. */
const NONE_HELD = /nothing (was|is) (reserved|held|booked)/i

const TOOLS = ['commitments', 'authority', 'want', 'order', 'request_status', 'withdraw_order']

const words = placeWords({
  instructions: '',
  keptIn: 'your Avow connection',
  anotherAgent: 'one you connect in another app',
  here: 'this connection',
  keyStays: 'Avow keeps the key that signs for this connection, and it can move no money.',
})

type Folder = Awaited<ReturnType<typeof askingFolder>>

/** A server's agent over the buyer's records, as one is made after each restart. */
function serving(
  w: Pick<Folder, 'store' | 'fetch'>,
  o: { callLimit?: number; orderWait?: number; consoleUrl?: string } = {},
) {
  const served = mcpServed({
    store: w.store,
    words,
    tools: TOOLS,
    client: () => 'Claude',
    fetch: w.fetch,
    pollEvery: 1,
    orderWait: 300,
    ...o,
  })
  const send = async (method: string, params: object = {}) =>
    JSON.parse(
      (await served.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))) ?? 'null',
    ).result
  const said: string[] = []
  const call = async (name: string, args: object = {}) => {
    const answer = await send('tools/call', { name, arguments: args })
    said.push(JSON.stringify(answer))
    return {
      text: answer.content[0].text as string,
      structured: (answer.structuredContent ?? {}) as Record<string, unknown>,
      isError: answer.isError === true,
    }
  }
  return { served, send, call, said }
}

const want = (over: object = {}) => ({
  what: 'Transcript',
  quantity: 2,
  deliver_by: new Date(Date.now() + 72 * 3600_000).toISOString(),
  max_total: 200,
  seller: 'nobody named',
  asked_in_words: '2 transcripts, no more than $200',
  ...over,
})

/** The tools a text sends a model to that a connected app doesn't have. */
const lackingIn = (text: string) =>
  Object.keys(TOOL_SET_OF).filter(
    (name) =>
      !TOOLS.includes(name) &&
      (name.includes('_')
        ? new RegExp(`\\b${name}\\b`)
        : new RegExp(`\\b(?:call|calling|with|use|using|then|through) ${name}\\b`)
      ).test(text),
  )

async function app(caps?: Parameters<typeof askingFolder>[1], opens = false) {
  const w = await askingFolder(chain, caps, 'always', opens)
  w.seller.answersOrders = true
  return { ...w, ...serving(w) }
}

describe("a connected app's tools", () => {
  it('lists each in words that name no tool it lacks', async () => {
    const { send } = await app()
    const { tools } = await send('tools/list')
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([...TOOLS].sort())
    for (const t of tools) {
      // It takes an offer as test_sellers gave it, which its server lists beside these.
      const named = lackingIn(JSON.stringify(t)).filter((n) => n !== 'test_sellers')
      expect(named, t.name).toEqual([])
    }
    const fields = (name: string) =>
      Object.keys(tools.find((t: { name: string }) => t.name === name).inputSchema.properties)
    expect(fields('want')).not.toContain('tender')
    expect(fields('order')).not.toContain('maxTotal')
  })

  it('puts a want to its person, then says it is booked once their passkey paid', async () => {
    const a = await app()
    const asked = await a.call('want', want())
    expect(asked.structured).toMatchObject({
      status: 'needs_administrator',
      purchase: expect.stringMatching(/^[0-9a-f]{32}$/),
      approval: { request: REQUEST },
    })
    expect(asked.text).toContain(`Call request_status with id ${REQUEST} and wait_seconds 35`)
    expect(await a.served.open()).toBe(1)
    const { purchase } = asked.structured
    const waits = await a.call('request_status', { id: REQUEST })
    expect(waits.structured).toMatchObject({ state: 'waiting', purchase })
    a.passkeySends('active')
    const booked = await a.call('request_status', { id: REQUEST, wait_seconds: 5 })
    expect(booked.structured).toMatchObject({ acceptance: 'accepted', purchase })
    await vi.waitFor(async () => expect(await a.served.open()).toBe(0))
    chain.onLock = { state: 'accepted' }
    // The same want again finds that purchase.
    const again = await a.call('want', want())
    expect(again.structured).toMatchObject({ purchase })
    await a.call('commitments')
    await a.call('authority')
    expect(a.seen.asks).toHaveLength(1)
    expect(a.seen.reserves).toEqual([])
    expect(lackingIn(a.said.join(' '))).toEqual([])
    await a.served.stop()
  })

  it.each([
    ['at the listed price', want(), false],
    ['bargained', want({ max_total: 90, asked_in_words: '2 transcripts, at most $90' }), true],
  ] as const)(
    "sees a booking from a sentence to the seller's yes, %s, with the chat closed and the server restarted twice",
    async (_how, sentence, opens) => {
      const a = await app(undefined, opens)
      if (opens) a.sellerBargains({ acceptAt: 44_000_000n })
      a.seller.accepts = () => false
      const asked = await a.call('want', sentence)
      const { purchase } = asked.structured
      const link = (asked.structured.approval as { link: string }).link
      expect(asked.text).toContain(link)

      // The chat closes with the link sent, and the server goes down before anyone decides.
      await a.served.stop()
      const page = await approveOnPage(a, chain)

      // The next one starts while the passkey's transaction is on its way. Nobody calls a tool.
      const second = serving(a)
      expect(await second.served.open()).toBe(1)
      await second.served.carryOn()
      expect(a.seen.reports).toBe(0)
      page.lands()
      await vi.waitFor(() => expect(a.seen.reports).toBe(1), 10_000)
      expect(a.seen.reportedIn).toBe(page.transaction)

      // It goes down too, between the reserve and the seller's yes.
      await second.served.stop()
      const third = serving(a)
      expect(await third.served.open()).toBe(1)
      await third.served.carryOn()
      const waits = await third.call('request_status', { id: REQUEST })
      expect(waits.structured).toMatchObject({ acceptance: 'awaited', purchase })
      expect(waits.text).not.toMatch(/^Booked/)
      a.sellerAccepts()
      await vi.waitFor(async () => {
        await third.served.carryOn()
        expect(await third.served.open()).toBe(0)
      }, 10_000)

      // The person opens the chat again and asks for the same thing, so it says what they have.
      const back = await third.call('want', sentence)
      expect(back.structured).toMatchObject({
        purchase,
        alreadyBought: { state: 'booked', accepted: true },
      })
      // One order, one ask and one reserve, which the agent never sent or asked Avow for.
      expect(a.seen.orders).toHaveLength(1)
      expect(a.seen.asks).toHaveLength(1)
      expect(a.seen.reserves).toEqual([])
      expect(lackingIn([...a.said, ...third.said].join(' '))).toEqual([])
      await third.served.stop()
    },
  )

  it('answers inside 45 seconds in all, however long it is asked to wait', async () => {
    const a = await app()
    await a.call('want', want())
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const waiting = a.call('request_status', { id: REQUEST, wait_seconds: 50 })
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(35_000))
    a.decide('declined')
    expect((await waiting).structured).toMatchObject({ state: 'declined' })
    timeout.mockRestore()
    await a.served.stop()
  })

  it('carries the work on after a restart with no call from anyone', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    a.passkeySends('active')
    const next = serving(a)
    expect(await next.served.open()).toBe(1)
    // Asked over and over, it follows each piece of work once.
    await Promise.all([next.served.carryOn(), next.served.carryOn()])
    await vi.waitFor(async () => expect(await next.served.open()).toBe(0), 10_000)
    await next.served.carryOn()
    expect(a.seen.orders).toHaveLength(1)
    expect(a.seen.asks).toHaveLength(1)
    expect(a.seen.reports).toBe(1)
    await next.served.stop()
  })

  it('starts a run again that stopped on an error', async () => {
    const a = await app()
    await a.call('want', want())
    // Avow says the reserve landed before this agent can see it on the lock.
    a.passkeySends('active')
    chain.onLock = null
    await vi.waitFor(async () => {
      expect((await a.call('request_status', { id: REQUEST })).text).toMatch(/may still land/)
    }, 10_000)
    expect(await a.served.open()).toBe(1)
    chain.onLock = { state: 'reserved' }
    await vi.waitFor(async () => {
      await a.served.carryOn()
      expect(await a.served.open()).toBe(0)
    }, 10_000)
    await a.served.stop()
  })

  it('starts a run again that stopped with nobody reading it', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    a.passkeySends('active')
    chain.onLock = null
    const next = serving(a)
    await next.served.carryOn()
    // The run gives up on a lock that shows nothing yet, and no tool call hears of it.
    await new Promise((r) => setTimeout(r, 1_500))
    expect(await next.served.open()).toBe(1)
    chain.onLock = { state: 'reserved' }
    await vi.waitFor(async () => {
      await next.served.carryOn()
      expect(await next.served.open()).toBe(0)
    }, 10_000)
    await next.served.stop()
  })

  it('names a page its person changes the limits on, and no request it cannot make', async () => {
    const a = await app({ perCommitment: 10_000_000n, atOnce: 10_000_000n })
    const refused = await a.call('want', want())
    expect(refused.structured.status).toBe('needs_approval')
    expect(refused.text).toContain("Where they see this app's limits: https://")
    expect(lackingIn(a.said.join(' '))).toEqual([])
    await a.served.stop()
  })

  it('bargains, and names only its own tools for what comes next', async () => {
    const a = await app(undefined, true)
    a.sellerBargains({ acceptAt: 44_000_000n })
    const asked = await a.call(
      'want',
      want({ max_total: 90, asked_in_words: '2 transcripts, at most $90' }),
    )
    expect(asked.structured).toMatchObject({ purchase: expect.any(String) })
    a.passkeySends('active')
    const booked = await a.call('request_status', { id: REQUEST, wait_seconds: 5 })
    expect(booked.structured).toMatchObject({ acceptance: 'accepted' })
    expect(lackingIn(a.said.join(' '))).toEqual([])
    await a.served.stop()
  })

  it('says a booking its person declined is held when the lock holds it', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    // Their passkey funded it, and a no came after. Avow's word on the request is the no.
    a.decide('declined')
    chain.onLock = { state: 'reserved' }
    const next = serving(a)
    const answer = await next.call('request_status', { id: REQUEST })
    expect(answer.text).not.toMatch(NONE_HELD)
    expect(answer.structured).toMatchObject({ status: 'accepted' })
    await next.served.stop()
  })

  it("says it doesn't know what is held when the lock can't be read", async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    a.decide('declined')
    chain.unread = true
    const next = serving(a)
    const unread = await next.call('request_status', { id: REQUEST })
    expect(unread.text).toMatch(/turned down 2 units.*lock couldn't be read/)
    expect(unread.text).not.toMatch(NONE_HELD)
    // Nothing is let go on a read that failed.
    expect(await next.served.open()).toBe(1)
    chain.unread = false
    chain.finalized = BigInt(Math.floor(Date.now() / 1000)) + 86_400n
    const read = await next.call('request_status', { id: REQUEST, wait_seconds: 10 })
    expect(read.text).toMatch(/turned down 2 units of "Transcript".*so nothing was reserved/)
    await next.served.stop()
  })

  it('says nothing of the money while a kept booking is still being picked up', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    a.passkeySends('active')
    // Avow says where the request stands at once on the first read, and on the rest when it's let.
    let reads = 0
    let lets = () => {}
    const slow = new Promise<void>((done) => {
      lets = done
    })
    const fetch = (async (...args: Parameters<typeof a.fetch>) => {
      if (String(args[0]).endsWith(SANDBOX_PATHS.approvalRequest(REQUEST)) && ++reads > 1) {
        await slow
      }
      return a.fetch(...args)
    }) as typeof a.fetch
    const next = serving({ store: a.store, fetch })
    const answer = await next.call('request_status', { id: REQUEST })
    expect(answer.structured).toMatchObject({ status: 'picking_up' })
    expect(answer.text).not.toMatch(NONE_HELD)
    lets()
    await next.served.stop()
  })

  it('lets the ask go with the order it withdraws, and gives its link no more', async () => {
    const a = await app()
    const asked = await a.call('want', want())
    const { link } = asked.structured.approval as { link: string }
    const [order] = a.seen.orders
    const withdrawn = await a.call('withdraw_order', { order: order?.orderId })
    expect(withdrawn.text).toContain('Nothing was reserved.')
    expect(await a.served.open()).toBe(0)
    for (const server of [a, serving(a)]) {
      const status = await server.call('request_status', { id: REQUEST, wait_seconds: 30 })
      expect(status.structured).toMatchObject({ state: 'order_over' })
      expect(status.text).toContain("Don't send its link")
      expect(JSON.stringify(status)).not.toContain(link)
      await server.served.stop()
    }
  })

  it('keeps an order Avow would not take back, and one whose reserve is on the lock', async () => {
    const a = await app()
    await a.call('want', want())
    const [order] = a.seen.orders
    a.seller.keepsOrder = true
    const refused = await a.call('withdraw_order', { order: order?.orderId })
    expect(refused).toMatchObject({ isError: true, structured: { status: 'still_landing' } })
    expect(refused.text).toMatch(/can't be withdrawn until \d{1,2}:\d\d [ap]m/)
    expect(refused.text).not.toContain('retryAt')
    expect(await a.served.open()).toBe(1)
    a.seller.keepsOrder = false
    chain.onLock = { state: 'reserved' }
    const held = await a.call('withdraw_order', { order: order?.orderId })
    expect(held.text).toContain('Your lock holds a reserve')
    expect(held.text).not.toMatch(NONE_HELD)
    expect(await a.served.open()).toBe(1)
    await a.served.stop()
  })

  it('answers every tool inside its limit when nothing it asks answers, link first', async () => {
    expect(CONNECTED_LIMIT_MS).toBeLessThan(45_000)
    const a = await app()
    const asked = await a.call('want', want())
    const { link } = asked.structured.approval as { link: string }
    let hangs = false
    const fetch = ((...args: Parameters<typeof a.fetch>) =>
      hangs ? new Promise<Response>(() => {}) : a.fetch(...args)) as typeof a.fetch
    await a.served.stop()
    const slow = serving({ store: a.store, fetch }, { callLimit: 200 })
    await slow.served.carryOn()
    await slow.call('request_status', { id: REQUEST })
    hangs = true
    const offer = wire(a.version)
    const calls: Record<string, object> = {
      want: want({ what: 'Transcript', quantity: 1, asked_in_words: '1 transcript' }),
      order: { offer, quantity: 3 },
      request_status: { id: REQUEST, wait_seconds: 35 },
      withdraw_order: { order: a.seen.orders[0]?.orderId },
      commitments: {},
      authority: {},
    }
    expect(Object.keys(calls).sort()).toEqual([...TOOLS].sort())
    for (const [name, args] of Object.entries(calls)) {
      const started = Date.now()
      const answer = await slow.call(name, args)
      expect(Date.now() - started, name).toBeLessThan(2_000)
      expect(answer.text, name).not.toMatch(NONE_HELD)
      if (name !== 'request_status') continue
      expect(answer.structured).toMatchObject({ status: 'still_under_way' })
      expect(answer.text.split('\n')[0]).toContain(link)
      expect(lackingIn(answer.text)).toEqual([])
    }
  })

  it('answers inside its limit when the store it keeps its links in hangs', async () => {
    const a = await app()
    const store = { ...a.store, read: () => new Promise<never>(() => {}) }
    const hung = serving({ store, fetch: a.fetch }, { callLimit: 200 })
    const late = new Promise((r) => setTimeout(r, 5_000, 'no answer'))
    const answer = await Promise.race([hung.call('want', want()), late])
    expect(answer).toMatchObject({ structured: { status: 'still_under_way', waiting: [] } })
    await a.served.stop()
  })

  it('sets that limit on every call by default', async () => {
    const a = await app()
    const timers = vi.spyOn(globalThis, 'setTimeout')
    for (const name of TOOLS) {
      timers.mockClear()
      await a.call(name, {})
      expect(
        timers.mock.calls.some(([, ms]) => ms === CONNECTED_LIMIT_MS),
        name,
      ).toBe(true)
    }
    timers.mockRestore()
    await a.served.stop()
  })

  it('finds a want again that outlasted its call, and asks once', async () => {
    const a = await app()
    const fetch = (async (...args: Parameters<typeof a.fetch>) => {
      if (String(args[0]).endsWith(SANDBOX_PATHS.firmQuoteAsks)) {
        await new Promise((r) => setTimeout(r, 1_000))
      }
      return a.fetch(...args)
    }) as typeof a.fetch
    const slow = serving({ store: a.store, fetch }, { callLimit: 400 })
    const sentence = want()
    const first = await slow.call('want', sentence)
    expect(first.structured).toMatchObject({ status: 'still_under_way' })
    expect(first.text).not.toMatch(NONE_HELD)
    await vi.waitFor(async () => {
      const again = await slow.call('want', sentence)
      expect(again.text).toContain(`#sign-${REQUEST}`)
    }, 15_000)
    expect(a.seen.asks).toHaveLength(1)
    expect(a.seen.orders).toHaveLength(1)
    await slow.served.stop()
  })

  it('sees an order through by itself after Avow would not take it back', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    const next = serving(a)
    await next.served.carryOn()
    a.seller.keepsOrder = true
    const [order] = a.seen.orders
    expect((await next.call('withdraw_order', { order: order?.orderId })).isError).toBe(true)
    a.passkeySends('active')
    // Nobody calls a tool, and nothing asks the server to carry on.
    await vi.waitFor(async () => expect(await next.served.open()).toBe(0), 10_000)
    expect(a.seen.reports).toBe(1)
    await next.served.stop()
  })

  it('asks nobody about a thread its person dropped, though Avow would not take it back', async () => {
    const a = await app(undefined, true)
    const terms = { unitPrice: 45_000_000n }
    const { orderId } = await a.buying.openThread({ offer: a.version, quantity: 2, terms })
    // Another process over the same store watches it too, and hears of no drop.
    const next = serving(a)
    for (const s of [a, next]) await s.served.carryOn()
    a.seller.keepsThread = true
    const dropped = await a.call('withdraw_order', { order: orderId })
    expect(dropped).toMatchObject({ isError: true, structured: { status: 'not_confirmed' } })
    // The seller agrees only now.
    a.sellerBargains({ acceptAt: 44_000_000n })
    for (const s of [a, next]) await s.served.carryOn()
    await a.call('order', { order: orderId })
    await new Promise((r) => setTimeout(r, 700))
    expect(a.seen.asks).toEqual([])
    expect(a.seen.reserves).toEqual([])
    await a.served.stop()
    await next.served.stop()
  })

  it('gives no way to approve a booking its person dropped, though Avow kept it', async () => {
    const a = await app()
    const asked = await a.call('want', want())
    const { link } = asked.structured.approval as { link: string }
    const orderId = a.seen.orders[0]?.orderId
    a.seller.keepsOrder = true
    const refused = await a.call('withdraw_order', { order: orderId })
    expect(refused.text).toContain('A reserve for it may be on its way')
    expect(refused.text).toContain('tell them to leave it')
    // This server, one made since and one whose calls run late, each by every tool it has.
    const next = serving(a)
    await next.served.carryOn()
    const late = serving(a, { callLimit: 0 })
    for (const s of [a, next, late]) {
      s.said.length = 0
      await s.call('request_status', { id: REQUEST, wait_seconds: 1 })
      await s.call('request_status')
      await s.call('order', { order: orderId })
      await s.call('order', { offer: wire(a.version), quantity: 2 })
      await s.call('want', want())
      await s.call('commitments')
      await s.call('authority')
      await s.call('withdraw_order', { order: orderId })
      for (const said of s.said) {
        expect(said).not.toContain('#sign-')
        expect(said).not.toContain(link)
      }
    }
    const status = await next.call('request_status', { id: REQUEST })
    expect(status.structured).toMatchObject({ state: 'order_dropped', held: 'may_land' })
    expect(status.text).toContain('Your person dropped the order')
    expect(status.text).toContain('tell them to leave it')
    expect(status.text).toContain('may still land')
    // They approve on the page all the same, so what became of their money is still said.
    a.passkeySends('active')
    const booked = await next.call('request_status', { id: REQUEST, wait_seconds: 10 })
    expect(JSON.stringify(booked)).not.toContain('#sign-')
    expect(booked.text).toMatch(/^\*\*Booked/)
    expect(a.seen.asks).toHaveLength(1)
    for (const s of [a, next, late]) await s.served.stop()
  })

  it('says a dropped booking was turned down with no link beside it', async () => {
    const a = await app()
    await a.call('want', want())
    a.seller.keepsOrder = true
    await a.call('withdraw_order', { order: a.seen.orders[0]?.orderId })
    a.decide('declined')
    const said = await a.call('request_status', { id: REQUEST })
    expect(said.structured).toMatchObject({ state: 'declined' })
    expect(JSON.stringify(said)).not.toContain('#sign-')
    await a.served.stop()
  })

  it('says approving can still book a dropped booking only while it can', async () => {
    const a = await app()
    await a.call('want', want())
    a.seller.keepsOrder = true
    await a.call('withdraw_order', { order: a.seen.orders[0]?.orderId })
    const held = await a.call('request_status', { id: REQUEST })
    expect(held.text).toContain('approving there can still book it')
    chain.finalized = bookingApprovalLapse(a.request().terms) + 61n
    const over = await a.call('request_status', { id: REQUEST })
    expect(over.text).toContain('Nothing was reserved.')
    expect(over.text).not.toContain('can still book it')
    await a.served.stop()
  })

  it('still says what a decided booking came to when its record of drops is damaged', async () => {
    const a = await app()
    await a.call('want', want())
    a.decide('declined')
    await a.store.write('dropped', '{}')
    const said = await a.call('request_status', { id: REQUEST })
    expect(said.structured).toMatchObject({ state: 'declined' })
    expect(said.text).toContain('turned down')
    expect(JSON.stringify(said)).not.toContain('#sign-')
    await a.served.stop()
  })

  it('says nothing can land once the booking its passkey would fund has lapsed', async () => {
    const a = await app()
    await a.call('want', want())
    // The passkey's transaction never arrives, and the seller's own deadline is minutes further on.
    a.passkeySends('executing')
    const lapses = bookingApprovalLapse(a.request().terms)
    const { acceptBy } = enforceableTerms(a.request().terms.terms)
    expect(lapses + 61n).toBeLessThan(acceptBy)
    chain.finalized = lapses + 61n
    const orderId = a.seen.orders[0]?.orderId
    const withdrawn = await a.call('withdraw_order', { order: orderId })
    expect(withdrawn.text).toContain('Nothing was reserved.')
    await a.served.stop()
  })

  it('names the console it is given in every answer, with the code beside each approval', async () => {
    const consoleUrl = 'https://console.example'
    const a = await app(undefined, true)
    const s = serving(a, { consoleUrl })
    const code = pairingCode(a.item.mandate.message.agentKey)
    const line = `Code: ${code}. Avow's page shows the same code, so check they match.`
    const asked = await s.call('want', want())
    const link = `${consoleUrl}/#sign-${REQUEST}`
    expect(asked.text).toContain(`${link}. ${line}`)
    expect(asked.structured.approval).toMatchObject({ link, code })
    const waits = await s.call('request_status', { id: REQUEST })
    expect(waits.text).toContain(`${link}. ${line}`)
    expect(waits.structured).toMatchObject({ link, code })
    const orderId = a.seen.orders[0]?.orderId
    const order = await s.call('order', { order: orderId })
    expect(order.text).toContain(`${link}. ${line}`)
    const again = await s.call('want', want())
    expect(again.text).toContain(link)
    const late = serving(a, { consoleUrl, callLimit: 0 })
    expect((await late.call('want', want())).text).toContain(`${link}. ${line}`)
    a.passkeySends('active')
    await s.call('request_status', { id: REQUEST, wait_seconds: 5 })
    await vi.waitFor(async () => expect(await s.served.open()).toBe(0))
    const booked = await s.call('order', { order: orderId })
    expect(booked.text).toContain(`${consoleUrl}/#agent-`)
    // The app's page ends its connection with no passkey, so no line says stopping takes one.
    expect(booked.text).toContain('Stopping this app ends its new commitments')
    expect(booked.text).not.toMatch(/takes your passkey|with the business's passkey/)
    const report = await s.call('commitments')
    expect(report.structured.console).toBe(consoleUrl)
    await s.call('authority')
    await s.call('withdraw_order', { order: orderId })
    for (const said of [...s.said, ...late.said]) {
      expect(said).not.toContain(SANDBOX_CONSOLE_URL)
      if (said.includes('#sign-')) expect(said).toContain(line)
    }
    await s.served.stop()
    await late.served.stop()
  })

  it("says the person's passkey pays, and times where the person is after a restart too", async () => {
    const a = await app()
    const at = new Date(Date.now() + (72 + 9) * 3600_000).toISOString().slice(0, 19)
    const asked = await a.call('want', want({ deliver_by: `${at}+09:00` }))
    expect(asked.text).toContain('Approving reserves the money with their own passkey')
    expect(asked.text).toMatch(/They have until [^.]+\(UTC\+9\)/)
    expect(asked.text).not.toMatch(/books it by itself|\(UTC\)/)
    await a.served.stop()
    const next = serving(a)
    a.passkeySends('active')
    const booked = await next.call('request_status', { id: REQUEST, wait_seconds: 5 })
    expect(booked.structured).toMatchObject({ acceptance: 'accepted' })
    expect(booked.text).toContain('(UTC+9)')
    expect(booked.text).not.toContain('(UTC)')
    await next.served.stop()
  })

  it('stops waiting on a booking another process of the business withdrew', async () => {
    const a = await app()
    await a.call('want', want())
    await a.served.stop()
    const [order] = a.seen.orders
    const waits = a.buying.carryHeldPrice(REQUEST, { pollEvery: 5 }).then(
      () => 'booked',
      (error: Error) => error.message,
    )
    await new Promise((r) => setTimeout(r, 100))
    await a.buying.withdrawOrder(String(order?.orderId))
    const late = new Promise((r) => setTimeout(r, 10_000, 'still waiting'))
    expect(await Promise.race([waits, late])).toMatch(/ended before/)
  })

  it('keeps two customers of one process apart from the sentence to the booking', async () => {
    const customer = async (n: number) => {
      const its: AskedChain = { witness: null, onLock: null, profile: null, signsOnly: true }
      const ids = { buyer: `sandbox-customer-${n}`, request: `${n}d`.repeat(16) }
      const w = await askingFolder(its, undefined, 'always', false, ids)
      w.seller.answersOrders = true
      chains.set(w.store, its)
      chains.set(w.item.business.account.toLowerCase(), its)
      return { ...w, ...serving(w), its, buyer: ids.buyer, asked: ids.request }
    }
    const [one, two] = [await customer(1), await customer(2)]
    const sentence = want()
    const [askedOne, askedTwo] = await Promise.all([
      one.call('want', sentence),
      two.call('want', sentence),
    ])
    expect(askedOne.structured).toMatchObject({ approval: { request: one.asked } })
    expect(askedTwo.structured).toMatchObject({ approval: { request: two.asked } })
    expect(askedOne.structured.purchase).not.toBe(askedTwo.structured.purchase)

    // Two restarts while one approves, and neither moves the other's booking.
    await two.served.stop()
    const page = await approveOnPage(one, one.its)
    const twoAgain = serving(two)
    await Promise.all([one.served.carryOn(), twoAgain.served.carryOn()])
    page.lands()
    await vi.waitFor(async () => expect(await one.served.open()).toBe(0), 10_000)
    one.its.onLock = { state: 'accepted' }
    const [booked, waits] = await Promise.all([
      one.call('request_status', { id: one.asked, wait_seconds: 10 }),
      twoAgain.call('request_status', { id: two.asked }),
    ])
    expect(booked.structured).toMatchObject({ alreadyBought: { state: 'booked' } })
    expect(waits.structured).toMatchObject({ state: 'waiting' })
    expect(two.its.onLock).toBeNull()
    expect(two.seen.reports).toBe(0)
    expect(await twoAgain.served.open()).toBe(1)

    // Neither reads, nor withdraws, what the other holds by naming it.
    const theirs = one.seen.orders[0]?.orderId
    for (const [name, args] of [
      ['request_status', { id: one.asked }],
      ['commitments', {}],
      ['authority', {}],
      ['want', sentence],
    ] as const) {
      await twoAgain.call(name, args)
    }
    await one.call('commitments')
    await one.call('want', sentence)
    const idsOf = (c: typeof one) => [
      c.item.business.account,
      c.buyer,
      c.asked,
      String(c.seen.orders[0]?.orderId),
      String(c.seen.orders[0]?.commitmentId),
    ]
    const saidToTwo = [...two.said, ...twoAgain.said].join(' ').toLowerCase()
    const saidToOne = one.said.join(' ').toLowerCase()
    expect(theirs).toBeDefined()
    // Two named the request itself, so only an answer that isn't about that name counts.
    for (const id of idsOf(one).filter((i) => i !== one.asked)) {
      expect(saidToTwo).not.toContain(id.toLowerCase())
    }
    for (const id of idsOf(two)) expect(saidToOne).not.toContain(id.toLowerCase())
    for (const c of [one, two]) {
      expect(c.seen.orders).toHaveLength(1)
      expect(c.seen.asks).toHaveLength(1)
      expect(c.seen.reserves).toEqual([])
    }
    await Promise.all([one.served.stop(), twoAgain.served.stop()])
  })

  it('takes no limit on an order it could not hold it to', async () => {
    const a = await app()
    const refused = await a.call('order', { offer: wire(a.version), quantity: 2, maxTotal: 10 })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Call want')
    expect(a.seen.orders).toEqual([])
    await a.served.stop()
  })
})

describe('the order behind a booking its person is deciding', () => {
  /** The id the answer tells the agent to withdraw, which its words give once and nowhere else. */
  const idIn = (text: string) => {
    const [, id] = text.match(/call withdraw_order with order ([0-9a-f]{32})\b/) ?? []
    return id
  }

  it('is in every answer that leaves one waiting, and withdraws it', async () => {
    const a = await app()
    const answers = {
      want: await a.call('want', want()),
      'want again': await a.call('want', want()),
      order: await a.call('order', { offer: wire(a.version), quantity: 2 }),
      'request_status by id': await a.call('request_status', { id: REQUEST }),
      request_status: await a.call('request_status'),
    }
    const orderId = a.seen.orders[0]?.orderId
    expect(orderId).toMatch(/^[0-9a-f]{32}$/)
    for (const [name, answer] of Object.entries(answers)) {
      expect(answer.structured.order, name).toBe(orderId)
      expect(idIn(answer.text), name).toBe(orderId)
      // The id stands only in the calls the agent makes, and in no sentence for its person.
      const calls = /[Cc]all (?:order again|withdraw_order) with order [0-9a-f]{32}\b/g
      expect(answer.text.replace(calls, ''), name).not.toContain(orderId)
      expect(lackingIn(answer.text), name).toEqual([])
    }

    const withdrawn = await a.call('withdraw_order', { order: idIn(answers.want.text) })
    expect(withdrawn).toMatchObject({ isError: false, structured: { order: orderId } })
    expect(a.seen.orders).toHaveLength(1)
    // Withdrawn, nothing is left to take back.
    const after = await a.call('request_status', { id: REQUEST })
    expect(after.structured).not.toHaveProperty('order')
    expect(idIn(after.text)).toBeUndefined()
    expect(await a.served.open()).toBe(0)
    await a.served.stop()
  })

  it('is in the answer to a call that ran late', async () => {
    const a = await app()
    await a.call('want', want())
    const late = serving(a, { callLimit: 0 })
    const answer = await late.call('want', want())
    const orderId = a.seen.orders[0]?.orderId
    expect(answer.structured).toMatchObject({
      status: 'still_under_way',
      orders: [{ request: REQUEST, order: orderId }],
    })
    expect(idIn(answer.text)).toBe(orderId)
    await late.served.stop()
    await a.served.stop()
  })

  it('is left out once its person decided, and where no order went out yet', async () => {
    const a = await app()
    await a.call('want', want())
    a.passkeySends('active')
    const booked = await a.call('request_status', { id: REQUEST, wait_seconds: 5 })
    expect(idIn(booked.text)).toBeUndefined()
    await a.served.stop()

    // A key that spends asks its person first and orders once they approve.
    chain.signsOnly = false
    chain.onLock = null
    const spends = await app()
    const asked = await spends.call('want', want())
    expect(asked.structured).toMatchObject({ status: 'needs_administrator' })
    expect(spends.seen.orders).toEqual([])
    expect(asked.structured.order ?? null).toBeNull()
    expect(idIn(asked.text)).toBeUndefined()
    await spends.served.stop()
  })

  it('is found for a bargain too, and not for a commitment the store keeps nothing of', async () => {
    const a = await app(undefined, true)
    const terms = { unitPrice: 45_000_000n }
    const { orderId, thread } = await a.buying.openThread({ offer: a.version, quantity: 2, terms })
    const commitmentId = thread.moves[0]?.move.commitmentId as `0x${string}`
    expect(await openOrderFor(a.store, commitmentId)).toBe(orderId)
    expect(await openOrderFor(a.store, `0x${'0'.repeat(64)}`)).toBeNull()
    await a.served.stop()
  })
})

describe('when the work of a call has ended', () => {
  const body = (name: string, args: object, id = 1) =>
    JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
  const factsOf = (answer: string | null) => JSON.parse(answer ?? 'null').result.structuredContent

  /** An app whose seller is asked to hold its price, and isn't reached until `reach` is called. */
  async function unreached(o: { callLimit?: number } = {}) {
    const a = await app()
    let reach = () => {}
    let hears = () => {}
    const reached = new Promise<void>((r) => {
      reach = r
    })
    const asking = new Promise<void>((r) => {
      hears = r
    })
    const fetch = (async (...args: Parameters<typeof a.fetch>) => {
      if (String(args[0]).endsWith(SANDBOX_PATHS.firmQuoteAsks)) {
        hears()
        await reached
      }
      return a.fetch(...args)
    }) as typeof a.fetch
    await a.served.stop()
    const { served } = serving({ store: a.store, fetch }, o)
    const calls: Record<string, object> = {
      want: want(),
      order: { offer: wire(a.version), quantity: 2 },
    }
    const kept = async () => {
      const { orders, threads, asks } = await openWork(a.store)
      return orders.length + threads.length + asks.length
    }
    return { a, served, calls, reach, asking, kept }
  }

  it.each(['want', 'order'])(
    'says so after the late answer to %s, with its booking open',
    async (name) => {
      const { a, served, calls, reach, asking, kept } = await unreached({ callLimit: 200 })
      const opens: Promise<number>[] = []
      const ended = vi.fn(() => void opens.push(served.open()))
      const answer = await served.handle(body(name, calls[name] ?? {}), ended)
      expect(factsOf(answer)).toMatchObject({ status: 'still_under_way' })
      await asking
      expect(ended).not.toHaveBeenCalled()
      // Its server counts the call, so its booking isn't counted beside it.
      expect(await served.open()).toBe(0)
      reach()
      await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1), 10_000)
      expect(await Promise.all(opens)).toEqual([1])
      expect(await kept()).toBe(1)
      expect(a.seen.asks).toHaveLength(1)
      await served.stop()
      expect(ended).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['want', true],
    ['order', true],
    // A key that spends asks its person before any order goes out.
    ['want', false],
  ])(
    'counts what %s goes on asking a seller after its call ended, with a key that only signs %s',
    async (name, signsOnly) => {
      chain.signsOnly = signsOnly
      const { a, served, calls, reach, asking, kept } = await unreached()
      const ended = vi.fn()
      const answering = served.handle(body(name, calls[name] ?? {}), ended)
      await asking
      // The call has waited on the seller as long as it may.
      const now = Date.now
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + CONNECTED_STEP_MS)
      const answer = await answering.finally(() => clock.mockRestore())
      expect(factsOf(answer)).toMatchObject({ status: 'asking_seller' })
      await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1))
      expect(await kept()).toBe(0)
      expect(await served.open()).toBe(1)
      reach()
      // It's in the count at every read on its way into the store, and once when it's there.
      await vi.waitFor(async () => {
        expect(await served.open()).toBeGreaterThan(0)
        expect(a.seen.asks).toHaveLength(1)
      }, 10_000)
      await vi.waitFor(async () => expect([await kept(), await served.open()]).toEqual([1, 1]))
      await served.stop()
    },
  )

  it('counts nothing once the booking came to nothing', async () => {
    const { a, served, calls, reach, asking } = await unreached({ callLimit: 200 })
    const ended = vi.fn()
    await served.handle(body('want', calls.want ?? {}), ended)
    await asking
    // The purchase can't be written, so the booking fails before its order goes out.
    vi.spyOn(a.store, 'write').mockRejectedValue(new Error('the store is gone'))
    reach()
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1), 10_000)
    expect(await served.open()).toBe(0)
    expect(a.seen.orders).toEqual([])
    await served.stop()
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('lets go of a booking that failed after its call answered', async () => {
    const { a, served, calls, reach, asking } = await unreached()
    const answering = served.handle(body('want', calls.want ?? {}))
    await asking
    const now = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + CONNECTED_STEP_MS)
    await answering.finally(() => clock.mockRestore())
    expect(await served.open()).toBe(1)
    vi.spyOn(a.store, 'write').mockRejectedValue(new Error('the store is gone'))
    reach()
    await vi.waitFor(async () => expect(await served.open()).toBe(0), 10_000)
    expect(a.seen.orders).toEqual([])
    await served.stop()
  })

  it('says so once when the server stops in the middle', async () => {
    const { served, calls, reach, asking } = await unreached({ callLimit: 200 })
    const ended = vi.fn()
    await served.handle(body('want', calls.want ?? {}), ended)
    await asking
    const stopped = served.stop()
    reach()
    await stopped
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1), 10_000)
  })

  it('waits for every call of a batch, and for none where there is none', async () => {
    const { served, calls, reach, asking } = await unreached({ callLimit: 200 })
    const ended = vi.fn()
    await served.handle(`[${body('authority', {}, 1)},${body('want', calls.want ?? {}, 2)}]`, ended)
    await asking
    expect(ended).not.toHaveBeenCalled()
    reach()
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1), 10_000)
    for (const other of ['{', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })]) {
      const none = vi.fn()
      await served.handle(other, none)
      await vi.waitFor(() => expect(none).toHaveBeenCalledTimes(1))
    }
    // What the server does on hearing it can't fail the call or this process.
    const throws = vi.fn(() => {
      throw new Error('could not count')
    })
    expect(await served.handle(body('authority', {}), throws)).toContain('result')
    await vi.waitFor(() => expect(throws).toHaveBeenCalledTimes(1))
    await served.stop()
  })
})

import { keychainSignatureCheck, type SignatureCheck } from '@avow-finance/spec'
import { recoverAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mcpServed, placeWords } from '../mcp-entry.js'
import { wire } from '../test/agent-folder.js'
import { type AskedChain, askingFolder, keychainAnswers, REQUEST } from '../test/asked-order.js'
import { approveOnPage } from '../test/passkey-page.js'
import { LOCK } from '../test/sandbox-business.js'
import { TOOL_SET_OF } from './tool-sets.js'

/**
 * The tools of a connected app, whose agent's key only signs, over a server that holds many. The
 * seller, the asks and the checks are the SDK's own. Avow and the chain are stood in for.
 */
const chain = vi.hoisted((): AskedChain => ({ witness: null, onLock: null, profile: null }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod'
        ? [1_000_000_000n, 0n]
        : (keychainAnswers(chain, call.functionName) ?? LOCK),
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
      held: async () => chain.onLock,
      supplierProfile: async () => chain.profile,
    }),
  }
})

beforeEach(() => {
  chain.onLock = null
  chain.signsOnly = true
})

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
function serving(w: Folder) {
  const served = mcpServed({
    store: w.store,
    words,
    tools: TOOLS,
    client: () => 'Claude',
    fetch: w.fetch,
    pollEvery: 1,
    orderWait: 300,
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
    expect(asked.text).toContain(`Call request_status with id ${REQUEST} and wait_seconds 45`)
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
      a.seller.acceptsAtOnce = false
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
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(45_000))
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

  it('takes no limit on an order it could not hold it to', async () => {
    const a = await app()
    const refused = await a.call('order', { offer: wire(a.version), quantity: 2, maxTotal: 10 })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Call want')
    expect(a.seen.orders).toEqual([])
    await a.served.stop()
  })
})

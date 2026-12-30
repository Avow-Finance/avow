import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dollars,
  keychainSignatureCheck,
  offerVersionId,
  parseApprovalRequest,
  SANDBOX_PATHS,
  type ServiceOfferVersion,
  type SignatureCheck,
  toWire,
} from '@avow-finance/spec'
import { recoverAddress } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPendingWant, savePendingWant } from '../sandbox/want-setup.js'
import { json } from '../test/agent-folder.js'
import { type AskedChain, askingFolder, quotedOrder, REQUEST, SELLER } from '../test/asked-order.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import { LOCK } from '../test/sandbox-business.js'
import { sandboxBusiness } from './business-words.js'
import { readInTerminal, turnedDownSentence, unapprovedSentence } from './person-words.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/** The MCP server's words and steps for an order the mandate hands to a person. */
const chain = vi.hoisted((): AskedChain => ({ witness: null, onLock: null, profile: null }))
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
      held: async () => chain.onLock,
      supplierProfile: async () => chain.profile,
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')
const { agentRequest } = await import('../sandbox/agent.js')
const { wantOutcomeLines } = await import('./want.js')

/**
 * The longest a test waits for a step, in milliseconds. Each wait ends the moment its step comes, so
 * this only says when a step that never comes has failed, however busy the machine is.
 */
const STEP_WAIT = 30_000
vi.setConfig({ testTimeout: 2 * STEP_WAIT })

/** How long a call waits where a test asks again before anyone decided, which waits all of it. */
const ASKED_AGAIN_WAIT = 500

/** Waits until the server has taken a step, which it does by itself. */
const step = (taken: () => void | Promise<void>) =>
  vi.waitFor(taken, { timeout: STEP_WAIT, interval: 10 })

/** The server on a folder that holds the agent and its quoted order. */
async function serverAsking() {
  const w = await quotedOrder(chain)
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-person-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  for (const item of ['agent', 'services', 'purchases', 'intents'] as const) {
    const text = await w.store.read(item)
    if (text !== null) await store.write(item, text)
  }
  const start = (more: { zone?: () => string | null; fetch?: typeof fetch } = {}) =>
    mcpAgent(dir, { fetch: w.fetch, pollEvery: 1, orderWait: STEP_WAIT, ...more })
  return { ...w, files: store, start, server: start() }
}

beforeEach(() => {
  chain.onLock = null
})

describe('an order a person decides, through the MCP server', () => {
  it('answers with the link at once, then books by itself once they approve', async () => {
    const w = await serverAsking()
    const told = await w.server.call('order', { order: w.orderId })
    expect(told.isError).toBe(false)
    // The person reads the link before anything else, and nothing says it's booked.
    expect(told.text).toMatch(
      /^Send your person this link, where they approve with their passkey: /,
    )
    expect(told.text).toContain('Nothing is booked yet.')
    expect(told.text).toContain('Your agent books it by itself once they approve')
    expect(told.text).not.toMatch(/confirm_booking|verified|—/)
    expect(told.structured).toMatchObject({
      seeingThrough: true,
      ended: null,
      approval: { request: REQUEST, state: 'waiting', opened: false },
      order: w.orderId,
    })
    expect(w.seen.reserves).toEqual([])
    // This server lists withdraw_order only once its set is on, so the step turns that on first.
    const turnsOn = `call enable_tools with ["advanced"], then withdraw_order with order ${w.orderId}.`
    expect(told.text).toContain(turnsOn)
    await w.server.call('enable_tools', { sets: ['advanced'] })
    const listed = await w.server.call('request_status', { id: REQUEST })
    expect(listed.text).toContain(`approve, call withdraw_order with order ${w.orderId}.`)
    expect(listed.structured).toMatchObject({ state: 'waiting', order: w.orderId })

    w.decide('approved')
    // No tool confirms it. The server funds what they approved, and the next read says so.
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    const after = await w.server.call('order', { order: w.orderId })
    expect(after.structured).toMatchObject({
      ended: 'accepted',
      acceptance: 'accepted',
      receipt: expect.stringContaining('#receipt='),
      stop: expect.stringContaining('#agent-0x'),
    })
    // It opens as every booking does, with the links by name and no id for the person to read.
    const [forPerson, forModel] = after.text.split('The rest is for you.')
    expect(forPerson).toMatch(/^\*\*Booked with sandbox business sandbox-seller, /)
    expect(forPerson).toContain('2 units of "Transcript", $100.')
    expect(forPerson).toMatch(/\[Receipt\]\(http\S+\) · \[Stop this agent\]\(http\S+\)/)
    expect(forPerson?.replace(/\(http[^)]+\)/g, '')).not.toMatch(/[0-9a-f]{16}|\dT\d\d:/)
    expect(forModel).toContain('Anyone can check the commitment at ')
    expect(after.structured).not.toHaveProperty('approval')
    expect(w.seen.asks).toHaveLength(1)
  })

  it('says nothing was reserved when they decline, with no reason code to act on', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('declined')
    const after = await w.server.call('order', { order: w.orderId })
    // It names what they turned down, with no order id beside it.
    expect(after.text).toMatch(
      /^Your person turned down 2 units of "Transcript" at \$100 from sandbox business sandbox-seller, so nothing was reserved\./,
    )
    const status = await w.server.call('request_status', { id: REQUEST })
    expect(status.text).toMatch(/^Your person turned down 2 units of "Transcript" at \$100 from /)
    expect(status.structured).toMatchObject({ sentence: status.text })
    expect(after.text).not.toContain('approval.human_required')
    expect(w.seen.reserves).toEqual([])
  })

  it('never gives a seller the report of a buyer, nor one agent the report of another', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    expect((await w.server.call('order', { order: w.orderId })).text).toContain('**Booked with ')
    // The seller's folder, and one of the buyer's that never sent the order.
    for (const from of [w.sellerStore, w.store]) {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-reads-'))
      const store = fileStore(join(dir, SANDBOX_DIR))
      for (const item of ['agent', 'supplier'] as const) {
        const text = await from.read(item)
        if (text !== null) await store.write(item, text)
      }
      const read = await mcpAgent(dir, { fetch: w.fetch, pollEvery: 1, orderWait: 50 }).call(
        'order',
        { order: w.orderId },
      )
      expect(read.isError, read.text).toBe(false)
      expect(read.text).toMatch(/^Order [0-9a-f]{32}, 2 units of .* is accepted\./)
      expect(read.text).not.toMatch(/Booked with|cancel free|Stop this agent|price is paid/)
      expect(read.structured).not.toHaveProperty('stop')
    }
  })

  it("says a seller may be a test business when their list can't be read", async () => {
    const w = await serverAsking()
    // The deployment reads as ever, and its list of test sellers doesn't.
    const blind = (async (input: string | URL | Request, init?: RequestInit) => {
      const answer = await w.fetch(input, init)
      if (!String(input).endsWith('/config.json')) return answer
      const file = (await answer.json()) as Record<string, unknown>
      return new Response(JSON.stringify({ ...file, testSellers: 'unreadable' }))
    }) as typeof globalThis.fetch
    const server = w.start({ fetch: blind })
    await server.call('order', { order: w.orderId })
    w.decide('declined')
    const no = await server.call('order', { order: w.orderId })
    expect(no.text).toContain(
      'from sandbox business sandbox-seller, which may be a test business, so nothing was reserved.',
    )
    const status = await server.call('request_status', { id: REQUEST })
    expect(status.text).toContain('which may be a test business')

    const paid = await serverAsking()
    const booking = paid.start({
      fetch: ((input, init) =>
        String(input).endsWith('/config.json')
          ? blind(input, init)
          : paid.fetch(input, init)) as typeof globalThis.fetch,
    })
    await booking.call('order', { order: paid.orderId })
    paid.decide('approved')
    const booked = await booking.call('order', { order: paid.orderId })
    const [forPerson, forModel] = booked.text.split('The rest is for you.')
    expect(forPerson).toMatch(
      /^\*\*Booked with sandbox business sandbox-seller, which may be a test/,
    )
    expect(forModel).toContain('no payment is due for now')
    expect(booked.text).not.toContain('The price is paid')
  })

  it("keeps the label of Avow's demo GPU supplier", async () => {
    const w = await serverAsking()
    const agent = JSON.parse((await w.files.read('agent')) ?? '{}')
    const config = await w.fetch('https://try.example/config.json')
    const { supplierUrl } = (await config.json()) as { supplierUrl: string }
    agent.suppliers = [{ ...agent.suppliers[0], id: SELLER, url: supplierUrl }]
    await w.files.write('agent', JSON.stringify(agent))
    const server = w.start()
    await server.call('order', { order: w.orderId })
    w.decide('declined')
    const status = await server.call('request_status', { id: REQUEST })
    expect(status.text).toMatch(
      /at \$100 from "[^"]+" \(test business\), so nothing was reserved\./,
    )
  })

  it("gives the deadline in the person's own time, and in UTC where nobody knows it", async () => {
    const w = await serverAsking()
    const tokyo = await w.start({ zone: () => 'Asia/Tokyo' }).call('order', { order: w.orderId })
    expect(tokyo.text).toMatch(/They have until \d{1,2}:\d\d [ap]m (today|tomorrow) \(UTC\+9\)\./)
    expect(tokyo.text).not.toMatch(/\d{4}-\d\d-\d\dT/)
    const other = await serverAsking()
    const utc = await other.server.call('order', { order: other.orderId })
    expect(utc.text).toMatch(/They have until .* \(UTC\)\./)
  })

  it('says the person just turned the same thing down when it was already bought', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('declined')
    await w.server.call('order', { order: w.orderId })
    w.seller.answersOrders = true
    const less = { offer: toWire(w.version), quantity: 1 }
    const booked = await w.server.call('order', less)
    expect(booked.structured, booked.text).toMatchObject({ ended: 'accepted' })
    chain.onLock = { state: 'accepted' }
    const said = 'Your person turned down 2 units of "Transcript" at $100 from '
    const again = await w.server.call('order', less)
    expect(again.structured).toMatchObject({ status: 'already_bought' })
    expect(again.text).toContain(said)
    expect(again.text).toMatch(/ so tell them that when you ask\. .*Ask your person/)
    // Avow not answering leaves the rest of the answer as it was.
    const down = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes(REQUEST)
        ? new Response(null, { status: 500 })
        : w.fetch(input, init)) as typeof globalThis.fetch
    const unread = await w.start({ fetch: down }).call('order', less)
    expect(unread.text).not.toContain('turned down')
    expect(unread.text).toContain('Ask your person')

    const read = await w.fetch(`https://api.example${SANDBOX_PATHS.approvalRequest(REQUEST)}`)
    const no = parseApprovalRequest(await read.json())
    if (!no.ok) throw new Error('the request parses')
    const now = BigInt(Math.floor(Date.now() / 1000))
    const told = { name: sandboxBusiness, now }
    const about = (item: string, supplier = SELLER, at = now) =>
      turnedDownSentence([no.value], { item, supplier }, { ...told, now: at })
    // The item is the same whatever its spacing and case, from that seller, for a day.
    expect(about(' transcript ')).toContain(said)
    expect(about('Translation')).toBeNull()
    expect(about('Transcript', 'sandbox-other')).toBeNull()
    expect(about('Transcript', SELLER, now + 86_300n)).toContain(said)
    expect(about('Transcript', SELLER, now + 86_401n)).toBeNull()
  }, 20_000)

  it('carries the order on from confirm_booking with the request, for a server that restarted', async () => {
    const w = await serverAsking()
    const told = await w.server.call('confirm_booking', { request: REQUEST }).catch((e) => e)
    // Nobody was asked yet, so there's no request to carry on.
    expect(told.isError).toBe(true)
    await w.server.call('order', { order: w.orderId })
    w.decide('approved')
    const after = await w.server.call('confirm_booking', { request: REQUEST })
    expect(after.structured).toMatchObject({ order: w.orderId, ended: 'accepted' })
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('says a booked order is booked, with its receipt, when its request is confirmed afterwards', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await w.server.call('order', { order: w.orderId })
    chain.onLock = { state: 'accepted' }
    // A server that starts now knows of the order only from the folder.
    const later = await w.start().call('confirm_booking', { request: REQUEST })
    expect(later.isError, later.text).toBe(false)
    expect(later.text).toMatch(/^You already booked this at .*Here's the receipt: http/)
    expect(later.text).not.toMatch(/nothing was booked|new card/)
    expect(w.seen.reserves).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('never says nothing was booked where the folder forgot what its approval was used for', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await w.server.call('order', { order: w.orderId })
    await w.files.write('intents', '{}')
    const later = await w.start().call('confirm_booking', { request: REQUEST })
    expect(later.text).toBe(
      'Avow already approved the reserve this request asked for, so nothing new was sent. Call commitments to hear where that booking stands.',
    )
  })
})

describe('a want a person decides while its seller holds the price', () => {
  const WANT = {
    what: 'Transcript',
    quantity: 2,
    deliver_by: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    max_total: 200,
    asked_in_words: '2 hours of transcript for at most $200',
    seller: 'nobody named',
  }

  /** The server on a folder that holds the agent, with a seller that answers. */
  async function serverWanting(opens = false, orderWait = STEP_WAIT) {
    const w = await askingFolder(chain, undefined, 'above', opens)
    w.seller.answersOrders = true
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-held-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const agent = await w.store.read('agent')
    if (agent === null) throw new Error('no agent')
    await store.write('agent', agent)
    const start = () => mcpAgent(dir, { fetch: w.fetch, pollEvery: 1, orderWait })
    return { ...w, dir, files: store, start, server: start() }
  }

  it('answers with the link at once, orders nothing, then books by itself', async () => {
    const w = await serverWanting(false, ASKED_AGAIN_WAIT)
    const told = await w.server.call('want', WANT)
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toContain(
      'Send your person this link, where they approve with their passkey: ',
    )
    expect(told.text).toContain('The seller holds its price until then, and holds no stock.')
    expect(told.structured).toMatchObject({
      status: 'needs_administrator',
      approval: { request: REQUEST, state: 'waiting' },
    })
    expect(w.seen.orders).toEqual([])
    // The same want again hears of the same request, and nobody is asked twice.
    const again = await w.server.call('want', WANT)
    expect(again.structured).toMatchObject({ approval: { request: REQUEST } })
    expect(w.seen.holds).toHaveLength(1)
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await step(async () => {
      const after = await w.server.call('confirm_booking', { request: REQUEST })
      expect(after.structured).toMatchObject({ ended: 'accepted' })
    })
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
  })

  /** A listed price inside the agent's limits, which no person decides. */
  async function listedWant(
    accepts: () => boolean,
    orderWait: number,
    report: Partial<{ finds: boolean; lags: boolean }> = {},
  ) {
    const w = await askingFolder(chain, undefined, 'never')
    w.seller.answersOrders = true
    w.seller.accepts = accepts
    Object.assign(w.avow, report)
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-listed-'))
    const agent = await w.store.read('agent')
    if (agent === null) throw new Error('no agent')
    await fileStore(join(dir, SANDBOX_DIR)).write('agent', agent)
    const told = await mcpAgent(dir, { fetch: w.fetch, pollEvery: 5, orderWait }).call('want', WANT)
    return { ...w, told }
  }

  it('waits for a slow seller at a listed price too, and says booked once it accepted', async () => {
    let reported: number | null = null
    const { told, seen } = await listedWant(() => {
      reported ??= Date.now()
      return Date.now() - reported > 1_000
    }, 20_000)
    expect(told.text).toContain('Booked with')
    expect(told.structured).toMatchObject({ status: 'booked', acceptance: 'accepted' })
    expect(seen.reserves).toHaveLength(1)
  })

  it.each([
    ['refuses the report of', { finds: false }],
    ["hasn't found", { lags: true }],
  ])(
    'gives the amount and the receipt at a listed price when Avow %s a landed reserve',
    async (_, report) => {
      const { told, seen } = await listedWant(() => false, 2_000, report)
      expect(told.isError, told.text).toBe(false)
      expect(told.text).toMatch(/\*\*Not booked yet\.\*\* \$50 is held with sandbox business/)
      expect(told.text).toMatch(/\[Receipt\]\(https:\S+#receipt=/)
      expect(told.text).toMatch(/Call order with order [0-9a-f]{32} to hear/)
      expect(told.structured).toMatchObject({ acceptance: 'awaited', reserved: 50 })
      expect(seen.reserves).toHaveLength(1)
    },
  )

  it.each([0, 500])(
    'keeps the receipt when a read fails once the seller accepted after %i ms',
    async (after) => {
      const w = await askingFolder(chain, undefined, 'never')
      w.seller.answersOrders = true
      let reported: number | null = null
      w.seller.accepts = () => {
        reported ??= Date.now()
        return Date.now() - reported >= after
      }
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-listed-'))
      await fileStore(join(dir, SANDBOX_DIR)).write(
        'agent',
        (await w.store.read('agent')) as string,
      )
      // Once one answer showed the acceptance, Avow refuses every read of the order.
      let accepted = false
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        if (accepted && path.startsWith(`${SANDBOX_PATHS.serviceOrders}/`)) {
          return json({ error: { reason: 'request.rate_limited', message: 'Too many' } }, 429)
        }
        const answer = await w.fetch(input, init)
        if (path.startsWith(`${SANDBOX_PATHS.serviceOrders}/`)) {
          accepted = ((await answer.clone().json()) as { status: string }).status === 'accepted'
        }
        return answer
      }) as typeof globalThis.fetch
      const told = await mcpAgent(dir, { fetch, pollEvery: 5, orderWait: 20_000 }).call(
        'want',
        WANT,
      )
      expect(accepted).toBe(true)
      expect(told.isError, told.text).toBe(false)
      expect(told.text).toContain('Booked with')
      expect(told.structured).toMatchObject({ acceptance: 'accepted' })
      expect(told.structured.receipt).toMatch(/#receipt=/)
      expect(w.seen.reserves).toHaveLength(1)
    },
  )

  it('says a silent seller at a listed price is awaited, with the receipt', async () => {
    const { told, seen } = await listedWant(() => false, 2_000)
    expect(told.text).toContain('Not booked yet')
    expect(told.text).not.toContain('Booked with')
    expect(told.structured).toMatchObject({ status: 'booked', acceptance: 'awaited' })
    expect(told.structured.receipt).toMatch(/#receipt=/)
    expect(seen.reserves).toHaveLength(1)
  })

  it('gives the link for a price it bargained to, says the moves, then books at that price', async () => {
    // The link comes at once, however long a call may wait for a decision.
    const w = await serverWanting(true, 60_000)
    w.sellerBargains({ acceptAt: dollars(44) })
    const told = await w.server.call('want', {
      ...WANT,
      max_total: 90,
      asked_in_words: '2 hours of transcript for at most $90',
    })
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toContain(
      'Send your person this link, where they approve with their passkey: ',
    )
    expect(told.text).toContain('Its agent came down to $88.')
    expect(told.text).not.toContain('withdrew')
    expect(told.structured).toMatchObject({
      status: 'needs_administrator',
      price: 88,
      approval: { request: REQUEST, state: 'waiting' },
    })
    expect(w.seen.orders).toEqual([])
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    const after = await w.server.call('confirm_booking', { request: REQUEST })
    expect(after.structured).toMatchObject({ ended: 'accepted', price: 88 })
    expect(w.seen.orders).toHaveLength(1)
  })

  it('never says to carry on a bargain that ended as its wait did', async () => {
    const w = await serverWanting(true)
    w.sellerBargains({ acceptAt: dollars(44) })
    w.avow.refuses = 'service.unavailable'
    let asking = false
    // Avow's refusal comes back only after the want stopped waiting on the bargain.
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.approvalRequests) {
        asking = true
        await new Promise((done) => setTimeout(done, 2_500))
      }
      return w.fetch(input, init)
    }) as typeof globalThis.fetch
    const server = mcpAgent(w.dir, { fetch: slow, pollEvery: 1, wantBargainWait: 1_500 })
    const told = await server.call('want', { ...WANT, max_total: 90 })
    expect(asking).toBe(true)
    expect(told.isError).toBe(true)
    expect(told.text).toContain('so nothing carries that price on')
    expect(told.text).not.toContain('Call negotiate')
    expect(w.seen.orders).toEqual([])
  })

  it('labels a test seller in the terminal too when the person turns its booking down', async () => {
    const w = await serverWanting()
    await w.server.call('want', WANT)
    w.decide('declined')
    const asked = await agentRequest(REQUEST, { store: w.store, fetch: w.fetch })
    const said = async (read: () => Promise<ReadonlyMap<string, string>>) =>
      wantOutcomeLines(
        { kind: 'unapproved', asked, money: NOTHING_HELD } as Parameters<
          typeof wantOutcomeLines
        >[0],
        wantKept(w.version).want,
        0n,
        await readInTerminal(read),
      ).join(' ')
    expect(await said(async () => new Map([[SELLER, 'Tinderbrook (test business)']]))).toMatch(
      /turned down 2 units of "Transcript" at \$100 from "Tinderbrook" \(test business\), so nothing/,
    )
    const unread = 'from sandbox business sandbox-seller, which may be a test business, so nothing'
    expect(await said(() => Promise.reject(new Error('unread')))).toContain(unread)
    // A command that reads no list says the same.
    expect(unapprovedSentence(asked, NOTHING_HELD)).toContain(unread)
  })

  it('says the seller sold out while they decided, and that nothing was reserved', async () => {
    const w = await serverWanting()
    w.seller.soldOut = true
    await w.server.call('want', WANT)
    w.decide('approved')
    const after = await w.server.call('confirm_booking', { request: REQUEST })
    expect(after.text).toContain(
      'Not booked. The seller sold out while your person was deciding, and nothing was reserved.',
    )
    expect(w.seen.reserves).toEqual([])
  })

  const wantKept = (version: ServiceOfferVersion, maxTotal = WANT.max_total) => ({
    want: {
      what: WANT.what,
      quantity: WANT.quantity,
      deliverBy: BigInt(Math.floor(Date.now() / 1000)) + 3n * 86_400n,
      maxTotal: dollars(maxTotal),
    },
    offer: offerVersionId(version),
    supplier: SELLER,
  })

  /** The folder keeps the want, as one kept from a setup is, and `want` with no arguments books it. */
  async function keepingWant(bargains = false) {
    const w = await serverWanting(bargains)
    if (bargains) w.sellerBargains({ acceptAt: dollars(44) })
    await savePendingWant(w.files, wantKept(w.version, bargains ? 90 : WANT.max_total))
    const told = await w.server.call('want', {})
    expect(told.structured).toMatchObject({ approval: { request: REQUEST } })
    // Nothing is ordered yet, so the want is still kept.
    expect(await loadPendingWant(w.files)).not.toBeNull()
    return w
  }

  afterEach(() => vi.useRealTimers())

  /** Two hours on, the hour of a retry is long over, so only the kept want could buy it again. */
  async function buysNothingLater(w: Awaited<ReturnType<typeof keepingWant>>) {
    expect(await loadPendingWant(w.files)).toBeNull()
    chain.onLock = { state: 'accepted' }
    vi.useFakeTimers({ now: Date.now() + 2 * 3_600_000, toFake: ['Date'] })
    await w.start().call('want', {})
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  }

  it.each([
    ['at its listed price', false],
    ['at a price it bargained to', true],
  ])(
    'lets a kept want go once its booking %s goes out after a restart, so nothing buys it again',
    async (_, bargains) => {
      const w = await keepingWant(bargains)
      await w.server.stop()
      w.decide('approved')
      const booked = await w.start().call('confirm_booking', { request: REQUEST })
      expect(booked.structured).toMatchObject({ ended: 'accepted' })
      await buysNothingLater(w)
    },
  )

  it('lets a kept want go when the server that bargained for it books it too', async () => {
    const w = await keepingWant(true)
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await w.server.call('confirm_booking', { request: REQUEST })
    await w.server.stop()
    await buysNothingLater(w)
  })

  it('lets it go too when the last run stopped as the order went out', async () => {
    const w = await keepingWant()
    const kept = await loadPendingWant(w.files)
    await w.server.stop()
    w.decide('approved')
    // The order is in the folder and the want was never marked as gone out.
    w.seller.answersOrders = false
    const cut = w.start()
    void cut.call('confirm_booking', { request: REQUEST })
    await step(() => expect(w.seen.orders).toHaveLength(1))
    await cut.stop()
    await savePendingWant(w.files, kept)
    await w.sellerQuotes()
    const booked = await w.start().call('confirm_booking', { request: REQUEST })
    expect(booked.structured).toMatchObject({ ended: 'accepted' })
    await buysNothingLater(w)
  })

  it('books what they approve though they asked for something else meanwhile', async () => {
    const w = await keepingWant()
    // One unit for at most $10, which no seller offers, so nothing else is booked either.
    const other = { ...WANT, quantity: 1, max_total: 10 }
    await w.server.call('want', { ...other, asked_in_words: 'an hour of transcript for $10' })
    expect(await loadPendingWant(w.files)).toBeNull()
    w.decide('approved')
    // The agent said it books by itself, so no call asks it to.
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    expect(w.seen.orders).toHaveLength(1)
  })

  it.each([
    ['at its listed price', false],
    ['at a price it bargained to', true],
  ])('asks nobody when the want goes while the seller answers %s', async (_, bargains) => {
    const w = await serverWanting(bargains)
    if (bargains) w.sellerBargains({ acceptAt: dollars(44) })
    await savePendingWant(w.files, wantKept(w.version, bargains ? 90 : WANT.max_total))
    const letsGo = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.firmQuoteAsks) {
        await savePendingWant(w.files, null)
      }
      return w.fetch(input, init)
    }) as typeof globalThis.fetch
    await mcpAgent(w.dir, { fetch: letsGo, pollEvery: 1 }).call('want', {})
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.letGo).toHaveLength(1)
    expect(w.seen.asks).toEqual([])
    expect(w.seen.orders).toEqual([])
  })

  it('keeps the want when they decline', async () => {
    const w = await keepingWant()
    await w.server.stop()
    w.decide('declined')
    await w.start().call('confirm_booking', { request: REQUEST })
    expect(await loadPendingWant(w.files)).not.toBeNull()
  })

  it('puts a plain order to the person at a held price too, and sends one order', async () => {
    const w = await serverWanting(false, ASKED_AGAIN_WAIT)
    const ask = { offer: toWire(w.version), quantity: 2 }
    const told = await w.server.call('order', ask)
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toMatch(/^Send your person this link/)
    expect(told.text).toContain('The seller holds its price until then, and holds no stock.')
    expect(told.structured).toMatchObject({
      status: 'needs_administrator',
      approval: { request: REQUEST, state: 'waiting' },
    })
    expect(w.seen.orders).toEqual([])
    // The same order again hears of the same request, and the seller isn't asked twice.
    const again = await w.server.call('order', ask)
    expect(again.structured).toMatchObject({ approval: { request: REQUEST } })
    expect(w.seen.holds).toHaveLength(1)
    w.decide('approved')
    await step(() => expect(w.seen.reserves).toHaveLength(1))
    await step(async () => {
      const after = await w.server.call('confirm_booking', { request: REQUEST })
      expect(after.structured).toMatchObject({ ended: 'accepted' })
    })
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
  })

  it('asks the seller and the person once for two plain orders made at once', async () => {
    const w = await serverWanting()
    const ask = { offer: toWire(w.version), quantity: 2 }
    const both = await Promise.all([w.server.call('order', ask), w.server.call('order', ask)])
    for (const told of both) {
      expect(told.structured).toMatchObject({ approval: { request: REQUEST } })
    }
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('orders the usual way when the seller holds nothing, or no person has to decide', async () => {
    const kept = await serverWanting()
    kept.seller.holds = false
    const ask = { offer: toWire(kept.version), quantity: 2 }
    const told = await kept.server.call('order', ask)
    expect(told.structured).toMatchObject({ approval: { request: REQUEST } })
    expect(kept.seen.orders).toHaveLength(1)

    // One unit holds $25, under the $40 the agent may reserve by itself.
    const alone = await serverWanting()
    const booked = await alone.server.call('order', { ...ask, quantity: 1 })
    expect(booked.structured).toMatchObject({ ended: 'accepted' })
    expect(alone.seen.holds).toEqual([])
    expect(alone.seen.asks).toEqual([])
  })

  it('books what they approved while no server ran', async () => {
    const w = await serverWanting()
    await w.server.call('want', WANT)
    await w.server.stop()
    w.decide('approved')
    const after = await w.start().call('confirm_booking', { request: REQUEST })
    expect(after.structured).toMatchObject({ ended: 'accepted' })
    expect(w.seen.reserves).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
  })
})

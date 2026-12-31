import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type OfferMatch,
  type OfferNeedingApproval,
  offerFits,
  offerMatch,
  offerSearchResult,
  parseOfferSearch,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  termsPrice,
  threadStateAt,
} from '@avow-finance/spec'
import { keccak256, stringToHex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sellerBargainMove } from '../sandbox/seller-bargain.js'
import { loadAgentItem } from '../sandbox/store.js'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { threadMailbox } from '../test/thread-mailbox.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

const commits = vi.fn()

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
  }),
}))
// Funding goes to Avow and the chain, so the tests stand in for the calls that do.
vi.mock('../sandbox/mailbox-context.js', async (original) => {
  const real = await original<typeof import('../sandbox/mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      // The lock holds the reserve from the moment it's funded, whatever Avow has heard.
      held: async () => (commits.mock.calls.length > 0 ? { state: 'reserved' } : null),
      commit: commits,
      signsOnly: async () => false,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')
const { sandboxServices } = await import('../sandbox/services.js')

const HOUR = 3600n
const BUYER = 'sandbox-buyer'
const PRACTICE = 'sandbox-practice'
const HARBOUR = 'sandbox-harbour'
const TWIN = 'sandbox-twin'
const now = () => BigInt(Math.floor(Date.now() / 1000))

const h100 = (supplier: string, price: number, opens = true): ServiceOfferVersion => ({
  supplier,
  item: { name: 'H100 hour', summary: 'One hour on one H100' },
  currency: 'USD',
  unitPrice: BigInt(Math.round(price * 1_000_000)),
  rules: {
    evidence: 'The access log of the machine',
    leadTime: HOUR,
    maxPerBooking: 500,
    dailyCapacity: 500,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
  ...(opens ? { negotiation: { open: ['unitPrice' as const], leadTime: null } } : {}),
})

const names: Record<string, string> = {
  [PRACTICE]: 'Practice GPU Co',
  [HARBOUR]: 'Harbour Compute',
  [TWIN]: 'practice GPU Co.',
  'sandbox-cloud': 'Practice Cloud',
  'sandbox-bare': 'Practice',
  // Digits that would read as a count beside "8" and "24 hours", were they read.
  [`sandbox-${'12'.repeat(20)}`]: 'Tinderbrook Compute',
}

/** The seller's secret lowest price, and the price its agent takes at once. */
const FLOOR = 1_634_567n
const ACCEPT_AT = 1_801_000n

/**
 * A connected buyer's MCP server over Avow's directory and mailbox, with a seller that answers by
 * the SDK's bargaining rule under a mandate holding `FLOOR`. Every price it moves is the rule's.
 */
async function market(o: {
  listed: ServiceOfferVersion[]
  suppliers: string[]
  /** How long after its reserve is reported the seller accepts, in milliseconds. At once left out. */
  acceptsAfter?: number
  /** Refuses every read of the thread once its reserve is reported. */
  unreadAfterReserve?: boolean
  /** How Avow answers the report that the reserve landed, when it doesn't take it. */
  report?: 'order.unknown' | 'chain.reserve_missing'
  /** How long the want waits on the bargain with nothing reserved, in milliseconds. */
  bargainWait?: number
  /** How long the want waits for the acceptance, in milliseconds. */
  acceptanceWait?: number
}) {
  const dir = mkdtempSync(join(tmpdir(), 'avow-want-seller-'))
  const buyer = await folderWithAgent(BUYER, {
    suppliers: o.suppliers,
    categories: [SERVICE_CATEGORY],
  })
  const store = fileStore(join(dir, SANDBOX_DIR))
  await store.write('agent', (await buyer.store.read('agent')) as string)
  const mandate = (await loadAgentItem(store))?.mandateHash as `0x${string}`
  const seller = await folderWithAgent(PRACTICE, {
    sells: true,
    suppliers: [PRACTICE],
    categories: [SERVICE_CATEGORY],
  })
  let reservedAt: number | null = null
  const mailbox = threadMailbox(BUYER, undefined, () => {
    reservedAt ??= Date.now()
    return Date.now() - reservedAt >= (o.acceptsAfter ?? 0)
  })
  const sent: string[] = []
  /** How many reads of the accepted thread were kept waiting, which is the first alone. */
  let held = 0
  let searches = 0
  const search = (body: Record<string, unknown>) => {
    searches += 1
    const read = parseOfferSearch(body)
    if (!read.ok) throw new Error('the search parses')
    const at = now()
    const eligible: OfferMatch[] = []
    const needingApproval: OfferNeedingApproval[] = []
    for (const v of o.listed.filter((v) => offerFits(read.value, v, at))) {
      const m = offerMatch(read.value, v, names[v.supplier] as string, at)
      if (o.suppliers.includes(v.supplier)) eligible.push(m)
      else needingApproval.push({ ...m, need: 'mandate.supplier_not_allowed' })
    }
    const result = { search: read.value, checkedAt: at, mandate, eligible, needingApproval }
    return json(wire(offerSearchResult(result)))
  }
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    const missing = json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.offerSearch) return search(body)
    if (path.startsWith('/v1/sandbox/suppliers/')) {
      const businessId = path.split('/').at(-1)
      return json({ businessId, account: LOCK, payee: LOCK, signingKey: LOCK })
    }
    if (path === SANDBOX_PATHS.serviceOrders || path === SANDBOX_PATHS.threadOrders) {
      sent.push(String(body.offer?.supplier ?? body.base?.supplier))
    }
    if (o.report && path.endsWith('/reserved')) {
      return json({ error: { reason: o.report, message: 'Not taken' } }, 409)
    }
    if (o.unreadAfterReserve && mailbox.order()?.status === 'reserved') {
      return json({ error: { reason: 'request.invalid', message: 'Unread' } }, 400)
    }
    if (mailbox.order()?.status === 'accepted' && held === 0) {
      held += 1
      await new Promise((next) => setTimeout(next, 700))
    }
    return path.startsWith(SANDBOX_PATHS.threadOrders) ? mailbox.answer(path, body) : missing
  }) as typeof globalThis.fetch
  const selling = await sandboxServices({ store: seller.store, fetch })
  await selling.publish(h100(PRACTICE, 2.2))

  /** Answers the buyer's proposal when it's the seller's turn, by the SDK's rule. */
  const sellerTurn = async () => {
    const order = mailbox.order()
    if (order?.status !== 'open') return
    const state = threadStateAt(order.thread, now())
    if (state.status !== 'open' || state.turn !== 'supplier') return
    const picked = sellerBargainMove({
      base: order.thread.base,
      moves: order.thread.moves,
      head: state.head,
      proposals: state.proposals,
      rules: { proposalsMax: 6 },
      mandate: {
        mandateId: keccak256(stringToHex('practice')),
        limits: [
          {
            category: SERVICE_CATEGORY,
            item: 'H100 hour',
            minUnitPrice: FLOOR,
            maxUnitsPerOrder: 500,
            maxUnitsPerDay: 500,
          },
        ],
        negotiable: ['unitPrice'],
      } as Parameters<typeof sellerBargainMove>[0]['mandate'],
      policy: { acceptAt: ACCEPT_AT },
    })
    if (picked.move === 'accept') await selling.acceptProposal(order.orderId)
    else if (picked.move === 'counter') await selling.counterOffer(order.orderId, picked.change)
    else await selling.declineThread(order.orderId, { reason: picked.reason })
  }
  const agent = mcpAgent(dir, {
    fetch,
    pollEvery: 5,
    orderWait: 400,
    ...(o.bargainWait === undefined ? {} : { wantBargainWait: o.bargainWait }),
    ...(o.acceptanceWait === undefined ? {} : { wantAcceptanceWait: o.acceptanceWait }),
  })
  const want = async (args: Record<string, unknown> = {}) => {
    let done = false
    const answering = (async () => {
      while (!done) {
        await sellerTurn()
        await new Promise((next) => setTimeout(next, 5))
      }
    })()
    try {
      return await agent.call('want', {
        what: 'H100 hour',
        quantity: 192,
        deliver_by: new Date(Date.now() + 36 * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'),
        max_total: 350,
        seller: 'Practice GPU Co',
        asked_in_words: '8 H100s for 24 hours tomorrow under $350 from Practice GPU Co',
        ...args,
      })
    } finally {
      done = true
      await answering
    }
  }
  const negotiate = (order: unknown) => agent.call('negotiate', { order })
  return { want, negotiate, held: () => held, searches: () => searches, sent, mailbox }
}

beforeEach(() => {
  commits.mockReset()
  commits.mockResolvedValue({
    ok: true,
    commitment: { reservedIn: `0x${'aa'.repeat(32)}` },
    dependencies: [],
  })
})

describe('one sentence that names its seller', () => {
  it('finds that seller over the budget, bargains and books it, though another lists for less', async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(HARBOUR, 1, false)],
      suppliers: [PRACTICE, HARBOUR],
    })
    const told = await m.want()
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toContain('sandbox business "Practice GPU Co"')
    // The seller counters at $1.801, the price it takes, or halfway down to it from its listing.
    const agreed = Number(told.structured.price)
    expect(agreed).toBeGreaterThanOrEqual((Number(ACCEPT_AT) * 192) / 1_000_000)
    expect(agreed).toBeLessThanOrEqual(350)
    expect(told.text).toMatch(/Agreed at \$[\d.]+, within your \$350 budget\./)
    // The first read after the reserve is slow, and the want waits for the acceptance it shows.
    expect(m.held()).toBe(1)
    expect(told.structured).toMatchObject({ acceptance: 'accepted' })
    // It reads as a chat's few lines, with the bargained price beside the listed one.
    expect(told.text).toContain('**Booked with sandbox business "Practice GPU Co"')
    expect(told.text).toMatch(/, \$[\d.]+, down from \$422\.40\. Delivery is by /)
    expect(told.text).toMatch(/\[Receipt\]\(https:\S+#receipt=/)
    expect(told.text).not.toMatch(/Receipt: https:/)
    // How the agent read the want comes at the end, for the model.
    expect(told.text).toMatch(/This agent read the want this way\. 8 H100s × 24 hours/)
    expect(told.text).not.toContain('stands agreed')
    expect(told.structured).toMatchObject({
      status: 'booked',
      chosen: { supplier: PRACTICE, testBusiness: false, asked: 422.4 },
    })
    expect(m.sent).toEqual([PRACTICE])
    expect(commits).toHaveBeenCalledTimes(1)
    expect(termsPrice(commits.mock.calls[0]?.[0].terms)).toBe(
      BigInt(Math.round(agreed * 1_000_000)),
    )
    // The buyer never hears the seller's lowest price, and the seller never hears the budget.
    const heard = JSON.stringify([told, wire(m.mailbox.order())])
    expect(heard).not.toContain(String(FLOOR))
    expect(heard).not.toContain(String(Number(FLOOR) / 1_000_000))
    const offers = m.mailbox
      .order()
      ?.thread.moves.filter((x) => x.move.side === 'buyer' && x.move.kind !== 'accept')
      .map((x) => x.move.unitPrice)
    expect(offers?.length).toBeGreaterThan(0)
    for (const offer of offers ?? []) expect(offer).toBeLessThan(1_820_000n)
  })

  const one = { listed: [h100(PRACTICE, 2.2)], suppliers: [PRACTICE] }

  it('waits for a slow seller to accept, and says booked only then', async () => {
    const m = await market({ ...one, acceptsAfter: 1_200 })
    const told = await m.want()
    expect(m.mailbox.order()?.status).toBe('accepted')
    expect(told.text).toContain('**Booked with sandbox business "Practice GPU Co"')
    expect(told.text).not.toContain('Not booked yet')
    expect(told.structured).toMatchObject({ acceptance: 'accepted' })
    expect(commits).toHaveBeenCalledTimes(1)
  })

  it('says a silent seller is awaited once the wait is over, with the receipt, and buys once', async () => {
    const m = await market({ ...one, acceptsAfter: 600_000, acceptanceWait: 500 })
    const started = Date.now()
    const told = await m.want()
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toContain('**Not booked yet.**')
    expect(told.text).not.toContain('Booked with')
    expect(told.text).toMatch(/\[Receipt\]\(https:\S+#receipt=/)
    expect(told.text).toMatch(/Call negotiate with order \S+ to hear whether the seller accepted/)
    expect(told.structured).toMatchObject({ status: 'booked', acceptance: 'awaited' })
    expect(told.structured.receipt).toMatch(/#receipt=/)
    // The same want again finds that purchase, and reserves nothing more.
    const again = await m.want()
    expect(again.text).not.toContain('Booked with')
    expect(m.sent).toEqual([PRACTICE])
    expect(commits).toHaveBeenCalledTimes(1)
  })

  it('keeps the receipt and says the seller is awaited when the acceptance cannot be read', async () => {
    const m = await market({ ...one, acceptsAfter: 600_000, unreadAfterReserve: true })
    const told = await m.want()
    expect(told.isError, told.text).toBe(false)
    expect(told.text).toContain('**Not booked yet.**')
    expect(told.structured).toMatchObject({ acceptance: 'awaited' })
    expect(told.structured.receipt).toMatch(/#receipt=/)
    expect(commits).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['refuses the report of', 'order.unknown' as const, {}],
    ["hasn't found", 'chain.reserve_missing' as const, { bargainWait: 2_500, acceptanceWait: 500 }],
  ])(
    'gives the amount, the seller and the receipt when Avow %s a landed reserve',
    async (_, report, waits) => {
      const m = await market({ ...one, report, ...waits })
      const told = await m.want()
      expect(m.mailbox.order()?.status).toBe('agreed')
      const chain = (told: Awaited<ReturnType<typeof m.want>>) => {
        expect(told.isError, told.text).toBe(false)
        expect(told.text).toMatch(
          /\*\*Not booked yet\.\*\* \$[\d.]+ is held with sandbox business "?(?:Practice GPU Co|sandbox-practice)/,
        )
        expect(told.text).toMatch(/\[Receipt\]\(https:\S+#receipt=/)
        expect(told.text).toMatch(/Call negotiate with order [0-9a-f]{32} /)
        expect(told.text).not.toMatch(/Booked with|funds agreed terms/)
      }
      chain(told)
      expect(told.structured).toMatchObject({ status: 'booked', acceptance: 'awaited' })
      expect(told.structured.reserved).toBeGreaterThan(0)
      expect(told.structured.receipt).toMatch(/#receipt=/)
      // Reading on says the same, and reserves nothing more.
      chain(await m.negotiate(told.structured.order))
      expect(commits).toHaveBeenCalledTimes(1)
    },
  )

  it('shows a buyer that bargains to the end the price the seller takes, and not its lowest', async () => {
    const m = await market({ listed: [h100(PRACTICE, 2.2)], suppliers: [PRACTICE] })
    const told = await m.want({
      max_total: 340,
      asked_in_words: '8 H100s for 24 hours tomorrow under $340 from Practice GPU Co',
    })
    expect(told.structured).toMatchObject({ status: 'bargaining', reserved: null })
    expect(commits).not.toHaveBeenCalled()
    const heard = JSON.stringify([told, wire(m.mailbox.order())])
    // The last counter-offer is the price the seller's agent accepts at, 192 for $345.792, rounded
    // up to a total in whole cents.
    expect(told.text).toContain('Its agent came down to $345.84.')
    expect(heard).not.toContain(String(FLOOR))
    expect(heard).not.toMatch(/313\.8|1\.63/)
  })

  it('books the one the rules name when a copy goes by its name, and says which it is', async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(TWIN, 1, false)],
      suppliers: [PRACTICE],
    })
    const told = await m.want()
    expect(told.text).toContain(
      `The seller is the sandbox business "Practice GPU Co", which no check has verified, business ID ${PRACTICE}, which your rules name. 1 other business goes by that name`,
    )
    expect(told.structured).toMatchObject({
      status: 'booked',
      settled: { businessId: PRACTICE, copies: 1 },
    })
    expect(m.sent).toEqual([PRACTICE])
  })

  it('books nothing and lists both when the rules name neither of two with one name', async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(TWIN, 1, false)],
      suppliers: [HARBOUR],
    })
    const told = await m.want()
    expect(told).toMatchObject({
      isError: true,
      structured: {
        status: 'restate',
        reason: 'want.seller_unclear',
        sellers: [
          { seller: TWIN, allowed: false },
          { seller: PRACTICE, allowed: false },
        ],
      },
    })
    expect(told.text).toContain(`business ID ${PRACTICE}, not in your rules`)
    expect(told.text).toContain(`business ID ${TWIN}, not in your rules`)
    expect(m.sent).toEqual([])
    const chosen = await m.want({
      seller: PRACTICE,
      asked_in_words: `8 H100s for 24 hours tomorrow under $350 from ${PRACTICE}`,
    })
    expect(chosen.structured).toMatchObject({
      status: 'needs_approval',
      request: { add_suppliers: [PRACTICE] },
    })
    expect(m.sent).toEqual([])
  })

  it("says a seller the rules don't name, with the request that asks for it, and books nobody else", async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(HARBOUR, 1, false)],
      suppliers: [HARBOUR],
    })
    const told = await m.want()
    expect(told.text).toContain(
      'Your person asked for sandbox business "Practice GPU Co", which no check has verified, and this agent\'s rules don\'t name that seller yet. Nobody else was booked in its place.',
    )
    expect(told.text).toContain('call request_change with these arguments')
    expect(told.structured).toMatchObject({
      status: 'needs_approval',
      request: { add_suppliers: [PRACTICE] },
    })
    expect(m.sent).toEqual([])
    expect(commits).not.toHaveBeenCalled()
  })

  it('asks the model whom its person named before anything is asked or booked', async () => {
    const m = await market({ listed: [h100(HARBOUR, 1, false)], suppliers: [HARBOUR] })
    const told = await m.want({ seller: undefined })
    expect(told.structured).toMatchObject({ status: 'restate', reason: 'want.seller_missing' })
    expect(told.text).toContain('or nobody named when they named no one')
    expect(m.searches()).toBe(0)
    // Words that say from someone still refuse a model that says nobody was named.
    const denied = await m.want({ seller: 'nobody named' })
    expect(denied.structured).toMatchObject({ status: 'restate', reason: 'want.seller_unsaid' })
    expect(m.sent).toEqual([])
  })

  it('goes on when nobody was named, telling of a listed seller the words also name', async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(HARBOUR, 1, false)],
      suppliers: [TWIN],
    })
    const told = await m.want({
      seller: 'Nobody named',
      asked_in_words: 'ask Practice GPU Co for 8 H100s for 24 hours, at most $350',
    })
    expect(told.text).toContain('Your words also name "Practice GPU Co", which your rules don\'t.')
    expect(told.structured).toMatchObject({
      alsoNamed: { businessId: PRACTICE, name: 'Practice GPU Co' },
      status: 'needs_approval',
      best: { supplier: HARBOUR },
    })
    expect(m.sent).toEqual([])
  })

  /** The same want from a seller called only by the start of its name. */
  const byShortName = {
    seller: 'Practice',
    asked_in_words: '8 H100s for 24 hours tomorrow under $350 from Practice',
  }

  it('books nobody by a short name, asks one ready question, and books on the call it gives', async () => {
    const m = await market({
      listed: [h100(PRACTICE, 2.2), h100(HARBOUR, 1, false)],
      suppliers: [PRACTICE, HARBOUR],
    })
    const asks = await m.want(byShortName)
    const question =
      'Did you mean the sandbox business "Practice GPU Co", which no check has verified?'
    expect(asks).toMatchObject({
      isError: true,
      structured: { status: 'restate', reason: 'want.seller_unclear', question },
    })
    expect(asks.text).toContain(`Nothing was booked or sent. Ask your person this, as it is`)
    expect(asks.text.split(question)).toHaveLength(2)
    expect(m.sent).toEqual([])
    expect(commits).not.toHaveBeenCalled()

    // The text and the facts carry the same whole call, with the ID in place of the name.
    const { call } = asks.structured as {
      call: { tool: string; arguments: Record<string, unknown> }
    }
    expect(asks.text).toContain(JSON.stringify(call.arguments))
    expect(call).toMatchObject({
      tool: 'want',
      arguments: {
        what: 'H100 hour',
        quantity: 192,
        max_total: 350,
        seller: PRACTICE,
        asked_in_words: `8 H100s for 24 hours tomorrow under $350 from ${PRACTICE}`,
      },
    })
    const yes = await m.want(call.arguments)
    expect(yes.structured, yes.text).toMatchObject({
      status: 'booked',
      chosen: { supplier: PRACTICE },
    })
    expect(m.sent).toEqual([PRACTICE])
  })

  it("gives a call that holds up though the ID's digits could read as a count", async () => {
    const id = `sandbox-${'12'.repeat(20)}`
    const m = await market({ listed: [h100(id, 1, false)], suppliers: [id] })
    const from = (seller: string) => `8 H100s for 24 hours tomorrow under $350 from ${seller}`
    const asks = await m.want({ seller: 'Tinderbrook', asked_in_words: from('Tinderbrook') })
    const { call } = asks.structured as { call: { arguments: Record<string, unknown> } }
    expect(call.arguments).toMatchObject({ seller: id, asked_in_words: from(id) })
    expect(m.sent).toEqual([])
    await m.want(call.arguments).catch(() => null)
    expect(m.sent).toEqual([id])
  })

  /** Each asks as it did before short names had a question of their own, naming who it could be. */
  it.each([
    ['fits two the rules name', ['sandbox-cloud'], [PRACTICE, 'sandbox-cloud'], 'Practice'],
    ['fits one outside the rules too', ['sandbox-cloud'], [PRACTICE], 'Practice'],
    ['is an outside business whole', ['sandbox-bare'], [PRACTICE], 'Practice'],
    ['fits only one the rules leave out', [], [HARBOUR], 'Practice'],
    ['is a word many share', [], [PRACTICE], 'GPU'],
  ])('has no one question for a short name that %s', async (_, others, suppliers, said) => {
    const m = await market({ listed: [PRACTICE, ...others].map((id) => h100(id, 2.2)), suppliers })
    const told = await m.want({
      seller: said,
      asked_in_words: `8 H100s for 24 hours tomorrow under $350 from ${said}`,
    })
    expect(told).toMatchObject({ isError: true, structured: { reason: 'want.seller_unclear' } })
    expect(told.structured).not.toHaveProperty('question')
    expect(told.structured).not.toHaveProperty('call')
    for (const id of [PRACTICE, ...others]) expect(told.text).toContain(`business ID ${id}`)
    expect(m.sent).toEqual([])
  })

  /** Each once booked the seller the rules name, in the versions that read the words after a name. */
  it.each([
    'Practice Cloud',
    'Practice One',
    'Practice compute',
    'Practice (Storage)',
    'Practice and Sons',
  ])('books nobody when the words say %s and the seller given is only its start', async (said) => {
    const m = await market({ listed: [h100(PRACTICE, 2.2)], suppliers: [PRACTICE] })
    const told = await m.want({
      what: 'compute hour',
      seller: 'Practice',
      asked_in_words: `8 machines for 24 hours tomorrow under $350 from ${said}`,
    })
    expect(told.isError, told.text).toBe(true)
    expect(m.sent).toEqual([])
    expect(commits).not.toHaveBeenCalled()
  })

  it('runs no tender for a want that names one seller', async () => {
    const m = await market({ listed: [h100(PRACTICE, 2.2)], suppliers: [PRACTICE] })
    const told = await m.want({ tender: true })
    expect(told.isError).toBe(true)
    expect(told.text).toContain('A tender asks several sellers to bid, and this want names one.')
    expect(m.sent).toEqual([])
  })
})

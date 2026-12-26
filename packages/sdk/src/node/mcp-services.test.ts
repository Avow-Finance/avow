import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  offerFits,
  offerVersionId,
  parseOfferSearch,
  parseServiceQuote,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  serviceQuoteProblem,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { keptAcceptAts } from '../sandbox/accept-at.js'
import { OFFER_SEARCH_UNSERVED } from '../sandbox/offer-search.js'
import { SELLER_MANDATE_MISSING, SELLER_MANDATES_OFF } from '../sandbox/seller-mandate.js'
import { SALE_ASKS_UNTAKEN, SELLER_MANDATE_ASKS_UNTAKEN } from '../sandbox/services.js'
import { loadAgentItem } from '../sandbox/store.js'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { listedTranscript, searchAnswer } from '../test/offer-search.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { testPing, testSellersList } from '../test/test-sellers.js'
import { inAgentFolder } from './agent-folder.js'
import { nextStepFacts, withNextStep } from './next-step.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { readSharedOffer } from './services.js'
import { NEGOTIATE_NEEDS_SET } from './tool-sets.js'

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

// Counts the orders that reached the open-order guard. Each order says what it books just before
// the guard, with no wait in between, so once two have said it both have reached the guard.
const reached = vi.hoisted(() => ({ count: 0, both: () => {} }))
vi.mock('./services.js', async (original) => {
  const real = await original<typeof import('./services.js')>()
  return {
    ...real,
    bookingSentence: (...a: Parameters<typeof real.bookingSentence>) => {
      reached.count += 1
      if (reached.count === 2) reached.both()
      return real.bookingSentence(...a)
    },
  }
})

const { mcpAgent } = await import('./mcp.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const asked = {
  name: 'Transcript',
  summary: 'One hour of audio transcribed into English text',
  price: 50,
  evidence: 'The transcript is delivered to the buyer as a text file',
  late_cancellation_percent: 20,
  no_show_percent: 50,
  max_per_booking: 10,
}

/** A folder on disk with a connected agent, as the MCP server finds one. */
async function folder(
  businessId: string,
  sells = false,
  priceCap?: bigint,
  period?: { amount: bigint; period: bigint },
) {
  const made = await folderWithAgent(businessId, {
    sells,
    ...(priceCap === undefined ? {} : { priceCap }),
    ...(period === undefined ? {} : { period }),
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-services-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  for (const item of ['agent', 'supplier'] as const) {
    const text = await made.store.read(item)
    if (text !== null) await store.write(item, text)
  }
  return dir
}

/** Avow's API as far as a test needs it: the deployment, then whatever the test answers. */
function avow(answer: (path: string, body: Record<string, unknown>) => Response | null) {
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    return (
      answer(path, body) ??
      json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    )
  }) as typeof globalThis.fetch
  return { fetch, paths }
}

const held = (request: Record<string, unknown>, status: string, extra = {}) => ({
  ...request,
  buyer: {
    businessId: BUYER,
    account: LOCK,
    lock: LOCK,
    chainId: deployment.chainId,
    mandateHash: `0x${'cd'.repeat(32)}`,
  },
  requestedAt: '1800000000',
  status,
  ...extra,
})

describe("the MCP server's tools for services", () => {
  it("publish a supplier's offer in its folder and hand back what a buyer orders from", async () => {
    const { fetch, paths } = avow(() => null)
    const seller = mcpAgent(await folder(SELLER, true), { fetch })
    const none = await seller.call('offers', {})
    expect(none.text).toMatch(/published no offers/)
    const published = await seller.call('publish_offer', asked)
    expect(published.isError).toBe(false)
    expect(published.text).toMatch(/The offer wasn't sent to Avow/)
    // This deployment holds no seller's mandates, which the answer says plainly.
    expect(published.text).toContain(SELLER_MANDATES_OFF)
    expect(published.text).toMatch(/\. Hand the buyer's agent the offer below, whole/)
    const offer = readSharedOffer(published.structured.offer)
    if (!offer) throw new Error('the answer carried no offer')
    expect(offer.supplier).toBe(SELLER)
    expect(published.structured.id).toBe(offerVersionId(offer))
    // The text carries the same offer, for a client that shows a model only the text.
    expect(readSharedOffer(published.text.slice(published.text.indexOf('{"')))).toEqual(offer)
    const listed = await seller.call('offers', {})
    expect(listed.structured.offers).toEqual([published.structured])
    // An offer the template refuses is refused with its reason, and nothing is kept.
    const free = await seller.call('publish_offer', {
      ...asked,
      name: 'Summary',
      late_cancellation_percent: 0,
      no_show_percent: 0,
    })
    expect(free.isError).toBe(true)
    expect((await seller.call('offers', {})).structured.offers).toHaveLength(1)
    // A folder that sells lists the selling tools, and the negotiation tools once an offer bargains.
    expect(await seller.toolSets()).toContain('selling')
    expect(await seller.toolSets()).not.toContain('negotiation')
    // Terms open to bargaining are the person's to name, and say so in words with the offer.
    const open = await seller.call('publish_offer', {
      ...asked,
      name: 'Rush transcript',
      free_cancel_hours: 2,
      bargain: 'price, lead-time',
      lead_hours_min: 12,
      lead_hours_max: 48,
    })
    expect(open.isError).toBe(false)
    expect(open.text).toContain(
      'It opens the price and the lead time to bargaining. A bargained price is never above the listed $50 and a bargained lead time stays from 12 hours to 2 days.',
    )
    expect(open.text).toContain('An order books at the listed terms')
    expect(await seller.toolSets()).toContain('negotiation')
    expect(readSharedOffer(open.structured.offer)?.negotiation).toEqual({
      open: ['unitPrice', 'leadTime'],
      leadTime: { min: 43_200n, max: 172_800n },
    })
    const band = await seller.call('publish_offer', {
      ...asked,
      name: 'Slow transcript',
      bargain: 'lead-time',
      lead_hours_min: 30,
      lead_hours_max: 48,
    })
    expect(band.isError).toBe(true)
    expect(band.text).toMatch(/holds the offer's own lead time/)
    expect((await seller.call('offers', {})).structured.offers).toHaveLength(2)
    // Publishing reaches Avow for nothing but the deployment and the agent's seller's mandates.
    expect(new Set(paths)).toEqual(new Set(['/config.json', SANDBOX_PATHS.sellerMandates]))
  })

  it('give the price limit with the two layers that hold the agent to it, or say there is none', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const answering = () =>
      avow((path) =>
        path === SANDBOX_PATHS.supplier(SELLER)
          ? json({ businessId: SELLER, account, payee: account, signingKey: account })
          : null,
      ).fetch
    const limited = mcpAgent(await folder(BUYER, false, 150_000_000n), { fetch: answering() })
    const authority = await limited.call('authority', {})
    expect(authority.structured).toMatchObject({
      pricePerCommitment: { limit: 150, enforcedBy: ['sdk', 'avow'] },
    })
    expect(authority.text).toMatch(
      /One commitment's price can come to at most \$150, a limit the SDK and Avow hold it to, since the lock never reads a price\./,
    )
    // Three units come to $150, at the limit, and four to $200, over it.
    const fits = await limited.call('check', { offer: structured.offer, quantity: 3 })
    expect(fits.structured).toMatchObject({
      status: 'would_pass',
      price: 150,
      amounts: { price: 150, pricePerCommitment: { limit: 150, enforcedBy: ['sdk', 'avow'] } },
    })
    expect(fits.text).toMatch(/at most \$150, a limit the SDK and Avow hold it to/)
    const over = await limited.call('check', { offer: structured.offer, quantity: 4 })
    expect(over.structured).toMatchObject({
      status: 'would_be_refused',
      code: 'mandate.over_price_limit',
      layer: 'sdk',
    })
    expect(over.text).toMatch(
      /price is \$200, more than the \$150 your mandate allows for one commitment, so the SDK refused it/,
    )
    // The raw code stays beside the words, with the step open now and no request to lift it.
    expect(over.structured).toMatchObject({
      resumesAt: null,
      nowCan: expect.stringMatching(/priced at up to \$150\. Only the business changes this limit/),
      askToLift: null,
    })
    // When the same order could pass is said once.
    expect(over.text.split('The same booking').length).toBe(2)
    const open = mcpAgent(await folder(BUYER), { fetch: answering() })
    const none = await open.call('authority', {})
    expect(none.structured).toMatchObject({ pricePerCommitment: null })
    expect(none.text).toMatch(/Its mandate puts no limit on the price of a commitment/)
  })

  it('give the limit over a period, what the agent committed within it, and the two layers', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const fetch = avow((path) =>
      path === SANDBOX_PATHS.supplier(SELLER)
        ? json({ businessId: SELLER, account, payee: account, signingKey: account })
        : null,
    ).fetch
    const period = { amount: 120_000_000n, period: 7n * 86_400n }
    const limited = mcpAgent(await folder(BUYER, false, undefined, period), { fetch })
    const authority = await limited.call('authority', {})
    // Avow answers the first read of its count and refuses the next, and the figure keeps its owner.
    let reads = 0
    let held: unknown = null
    const counted = mcpAgent(await folder(BUYER, false, undefined, period), {
      fetch: avow((path) => {
        if (path !== SANDBOX_PATHS.agentCount || held === null) return null
        reads += 1
        return reads === 1
          ? json({
              mandateHash: held,
              committedInPeriod: '70000000',
              approvedWithin: [{ period: '86400', units: '0' }],
            })
          : json({ error: { reason: 'request.invalid', message: 'No' } }, 400)
      }).fetch,
    })
    held = (await counted.call('authority', {})).structured.mandateHash
    const byAvow = await counted.call('authority', {})
    expect(byAvow.structured).toMatchObject({
      pricePerPeriod: { committed: 70 },
      countedBy: 'avow',
    })
    expect(byAvow.text).toMatch(
      /and \$70 is committed now, by Avow's count, .* so one your business took back before the seller's deadline to accept still counts/,
    )
    expect(authority.structured).toMatchObject({
      pricePerPeriod: {
        limit: 120,
        periodSeconds: 604_800,
        committed: 0,
        enforcedBy: ['sdk', 'avow'],
      },
      countedBy: 'folder',
    })
    expect(authority.text).toMatch(
      /What it commits within any 7 days can come to at most \$120, a limit the SDK and Avow hold it to, and \$0 is committed now, by this folder's own count, since Avow gave none/,
    )
    // Two units come to $100, within the $120, and three to $150, past it.
    const fits = await limited.call('check', { offer: structured.offer, quantity: 2 })
    expect(fits.structured).toMatchObject({
      status: 'would_pass',
      amounts: { pricePerPeriod: { limit: 120, committed: 0, enforcedBy: ['sdk', 'avow'] } },
    })
    const over = await limited.call('check', { offer: structured.offer, quantity: 3 })
    expect(over.structured).toMatchObject({
      status: 'would_be_refused',
      code: 'mandate.over_price_period_limit',
      layer: 'sdk',
    })
    expect(over.text).toMatch(/within any 7 days past the \$120 your mandate allows/)
    // $150 is past the whole $120, so no wait lets it pass, and the agent can ask its person.
    expect(over.structured).toMatchObject({
      retry: expect.stringMatching(/so no wait lets it pass/),
      resumesAt: null,
      nowCan: expect.stringMatching(/^For now it can commit up to \$120 more in price/),
      askToLift: { tool: 'request_change', kind: 'change', field: 'in_period' },
    })
  })

  it('list a published offer with Avow, withdraw it, and say plainly when Avow lists none', async () => {
    let unavailable = false
    const sent: { path: string; body: Record<string, unknown> }[] = []
    const { fetch } = avow((path, body) => {
      sent.push({ path, body })
      if (path === SANDBOX_PATHS.offerListings) {
        if (unavailable) {
          return json({ error: { reason: 'offer.listing_unavailable', message: 'None' } }, 409)
        }
        const version = body.version
        const id = offerVersionId(readSharedOffer(version) ?? (null as never))
        return json(
          wire({
            id,
            version,
            listedAt: 1_800_000_000n,
            sellerMandate: `0x${'ab'.repeat(32)}`,
            replaced: null,
          }),
        )
      }
      if (path === SANDBOX_PATHS.offerWithdrawals) {
        return json(wire({ id: body.id, withdrawnAt: 1_800_000_100n }))
      }
      return null
    })
    const seller = mcpAgent(await folder(SELLER, true), { fetch })
    const { structured } = await seller.call('publish_offer', asked)
    const listed = await seller.call('list_offer', { id: structured.id })
    expect(listed.isError).toBe(false)
    expect(listed.text).toMatch(/current listing/)
    expect(listed.text).toContain(SELLER_MANDATES_OFF)
    expect(listed.structured).toMatchObject({ listed: true, listing: { id: structured.id } })
    expect(sent.find((s) => s.path === SANDBOX_PATHS.offerListings)?.body).toEqual({
      version: structured.offer,
    })
    const withdrawn = await seller.call('withdraw_listing', { id: structured.id })
    expect(withdrawn.isError).toBe(false)
    expect(withdrawn.structured).toEqual({ id: structured.id, withdrawnAt: '1800000100' })
    unavailable = true
    const none = await seller.call('list_offer', { id: structured.id })
    expect(none).toMatchObject({ isError: false, structured: { listed: false } })
    expect(none.text).toMatch(/doesn't list offers yet/)
    // An id that isn't one, or one never published here, sends nothing.
    const before = sent.length
    expect((await seller.call('list_offer', { id: 'x' })).isError).toBe(true)
    expect((await seller.call('list_offer', { id: `0x${'12'.repeat(32)}` })).isError).toBe(true)
    expect(sent.slice(before).some((s) => s.path === SANDBOX_PATHS.offerListings)).toBe(false)
  })

  it("search Avow's directory under the buyer's mandate, label each supplier a sandbox business, and say when Avow lists none", async () => {
    const dir = await folder(BUYER)
    const item = await loadAgentItem(fileStore(join(dir, SANDBOX_DIR)))
    if (!item) throw new Error('the folder holds an agent')
    const sent: Record<string, unknown>[] = []
    let unavailable = false
    const { fetch, paths } = avow((path, body) => {
      if (path !== SANDBOX_PATHS.offerSearch) return null
      if (unavailable) {
        return json({ error: { reason: 'offer.listing_unavailable', message: 'None' } }, 409)
      }
      sent.push(body)
      const search = parseOfferSearch(body)
      if (!search.ok) throw new Error('the search parses')
      return json(searchAnswer(search.value, item.mandateHash, [listedTranscript(SELLER)]))
    })
    const buyer = mcpAgent(dir, { fetch })
    const found = await buyer.call('search_offers', {
      query: 'transcript',
      budget: 200,
      quantity: 2,
    })
    expect(found.isError).toBe(false)
    expect(sent).toEqual([
      {
        query: 'transcript',
        budget: '200000000',
        currency: 'USD',
        category: null,
        quantity: 2,
        deliverBy: null,
        needingApproval: false,
      },
    ])
    expect(found.text).toContain('from sandbox business "Test Transcripts"')
    expect(found.text).toMatch(/A result grants nothing\./)
    // Each offer comes back whole, as check and order take it.
    const offers = (found.structured.eligible as { offers: { version: unknown }[] }).offers
    expect(found.structured.listed).toBe(true)
    expect(readSharedOffer(offers[0]?.version)).toEqual(listedTranscript(SELLER))
    unavailable = true
    const none = await buyer.call('search_offers', { budget: 200 })
    expect(none).toMatchObject({ isError: false, structured: { listed: false } })
    expect(none.text).toBe(withNextStep(OFFER_SEARCH_UNSERVED, 'offer.listing_unavailable'))
    expect(none.structured.nextStep).toEqual(nextStepFacts('offer.listing_unavailable'))
    // A budget it would have to guess at sends nothing.
    const before = paths.filter((p) => p === SANDBOX_PATHS.offerSearch).length
    expect((await buyer.call('search_offers', { budget: 'lots' })).isError).toBe(true)
    expect(paths.filter((p) => p === SANDBOX_PATHS.offerSearch).length).toBe(before)
  })

  it('check an order from the offer without sending it, with the price beside what is reserved', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const { fetch, paths } = avow((path) =>
      path === SANDBOX_PATHS.supplier(SELLER)
        ? json({ businessId: SELLER, account, payee: account, signingKey: account })
        : null,
    )
    const buyer = mcpAgent(await folder(BUYER), { fetch })
    const passes = await buyer.call('check', { offer: structured.offer, quantity: 2 })
    expect(passes.isError).toBe(false)
    expect(passes.structured).toMatchObject({
      status: 'would_pass',
      supplier: SELLER,
      quantity: 2,
      price: 100,
      amounts: { needed: 50, heldAtOnce: 1000, perCommitment: 500 },
    })
    expect(passes.text).toMatch(/would pass now, and nothing was ordered/)
    expect(passes.text).toMatch(/reserve \$50.*The price is \$100, paid outside the lock/)
    expect(passes.text).toMatch(/whether the seller still publishes this version of the offer/)
    // More units than one booking takes can't be priced, and the answer says so with its code.
    const tooMany = await buyer.call('check', { offer: structured.offer, quantity: 11 })
    expect(tooMany.structured).toMatchObject({
      status: 'would_be_refused',
      code: 'terms.template_invalid',
      layer: 'sdk',
      price: null,
    })
    // A check is of one thing or the other.
    const both = await buyer.call('check', { offer: structured.offer, reserve: 100 })
    expect(both.isError).toBe(true)
    // No order was sent, and the seller's agent was asked nothing.
    expect(paths).not.toContain(SANDBOX_PATHS.serviceOrders)
    expect(paths.filter((p) => p === SANDBOX_PATHS.supplier(SELLER))).toHaveLength(1)
  })

  it('order from the offer, send one order however often it is asked, and say when it lapses', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    let status = 'requested'
    const { fetch, paths } = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, status, status === 'expired' ? { quote: null } : {}))
      }
      const order = sent[0]
      if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
        return json(held(order, status, status === 'expired' ? { quote: null } : {}))
      }
      return null
    })
    const dir = await folder(BUYER)
    const buyer = mcpAgent(dir, { fetch, pollEvery: 20 })
    const garbled = await buyer.call('order', { offer: { name: 'Transcript' } })
    expect(garbled.isError).toBe(true)
    expect(garbled.text).toMatch(/the offer, whole/)
    expect(sent).toEqual([])

    status = 'expired'
    const lapsed = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(lapsed.isError).toBe(false)
    expect(lapsed.text).toMatch(/costs \$100 and reserves \$50/)
    expect(lapsed.text).toMatch(/lapsed, and nothing was reserved/)
    expect(lapsed.structured).toMatchObject({
      status: 'expired',
      ended: 'order.expired',
      supplier: SELLER,
      quantity: 2,
      price: 100,
      reserve: 50,
      link: null,
    })
    expect(sent).toHaveLength(1)
    expect(paths.some((p) => p.includes('/reserved') || p.includes('reserve-approvals'))).toBe(
      false,
    )
    // Asked about again by its id, it answers from the mailbox and sends nothing new.
    const again = await buyer.call('order', { order: lapsed.structured.order })
    expect(again.structured).toMatchObject({ status: 'expired', ended: null })
    expect(sent).toHaveLength(1)
    expect((await buyer.call('orders', {})).text).toMatch(/wasn't connected to sell/)
  })

  it('send one order for two asks at once for the same offer and quantity', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    reached.count = 0
    const bothIn = new Promise<void>((done) => {
      reached.both = done
    })
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'expired', { quote: null }))
      }
      const order = sent[0]
      if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
        return json(held(order, 'expired', { quote: null }))
      }
      return null
    })
    // Avow answers an order only once both asks have reached the guard.
    const heldBack = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.serviceOrders) await bothIn
      return fetch(input, init)
    }) as typeof globalThis.fetch
    const buyer = mcpAgent(await folder(BUYER), { fetch: heldBack, pollEvery: 20 })
    const both = Promise.all([
      buyer.call('order', { offer: structured.offer, quantity: 2 }),
      buyer.call('order', { offer: structured.offer, quantity: 2 }),
    ])
    const [a, b] = await both
    expect(sent).toHaveLength(1)
    expect(a.structured.order).toBe(b.structured.order)
    expect([a.text, b.text].filter((t) => /You had sent this order already/.test(t))).toHaveLength(
      1,
    )
  })

  it('send a later order after a send that failed, for the same offer and quantity', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    let refuse = true
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (refuse) {
          return json({ error: { reason: 'request.invalid', message: 'Not now' } }, 400)
        }
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'expired', { quote: null }))
      }
      const order = sent[0]
      if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
        return json(held(order, 'expired', { quote: null }))
      }
      return null
    })
    const buyer = mcpAgent(await folder(BUYER), { fetch, pollEvery: 20 })
    const failed = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(failed.isError).toBe(true)
    expect(sent).toEqual([])
    // The failed send no longer holds the offer and quantity, so the next ask sends.
    refuse = false
    const later = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(later.isError).toBe(false)
    expect(sent).toHaveLength(1)
    expect(later.text).not.toMatch(/You had sent this order already/)
  })

  it('put an order from what the person asked for on a card, and send exactly its terms once they confirm', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const sent: Record<string, unknown>[] = []
    const { fetch, paths } = avow((path, body) => {
      if (path === SANDBOX_PATHS.supplier(SELLER)) {
        return json({ businessId: SELLER, account, payee: account, signingKey: account })
      }
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'expired', { quote: null }))
      }
      const order = sent[0]
      if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
        return json(held(order, 'expired', { quote: null }))
      }
      return null
    })
    let now = BigInt(Math.floor(Date.now() / 1000))
    const buyer = mcpAgent(await folder(BUYER), { fetch, pollEvery: 20, now: () => now })
    const wanted = { offer: structured.offer, quantity: 2, maxTotal: 100, timeZone: 'Asia/Tokyo' }
    // A quantity the person never said is asked for, not chosen.
    const unsaid = await buyer.call('order', { offer: structured.offer, maxTotal: 100 })
    expect(unsaid.isError).toBe(true)
    expect(unsaid.text).toMatch(/never choose it for them/)
    const card = await buyer.call('order', wanted)
    expect(card.structured).toMatchObject({
      status: 'needs_confirmation',
      confirmationCheckedBy: null,
    })
    const options = card.structured.options as { passes: boolean; rows: { label: string }[] }[]
    expect(options).toHaveLength(1)
    expect(options[0]?.passes).toBe(true)
    expect(options[0]?.rows.map((r) => r.label)).toEqual([
      'Item',
      'Quantity',
      'Delivery by',
      'Price per unit',
      'Total price',
      'Reserve',
      'Supplier',
      'Cancellation',
    ])
    // Nothing is sent before the Confirm.
    expect(sent).toEqual([])
    const over = await buyer.call('order', { ...wanted, maxTotal: 99 })
    expect(over.structured).toMatchObject({ status: 'no_fit', missedBy: 'booking.over_total' })
    // Confirmed a minute later, the order carries the moment the card built its terms at.
    const builtAt = BigInt(card.structured.expiresAt as number) - 300n
    now += 60n
    await buyer.call('confirm_booking', { pending: card.structured.pending })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ quantity: 2, builtAt: String(builtAt) })
    // The card books once.
    const twice = await buyer.call('confirm_booking', { pending: card.structured.pending })
    expect(twice.structured.status).toBe('expired')
    expect(sent).toHaveLength(1)
    expect(paths).not.toContain(SANDBOX_PATHS.approvalRequests)
  })

  it('make no card for an order the checks refuse, and keep a card refused when it is sent', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    let known = false
    const sent: unknown[] = []
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.supplier(SELLER) && known) {
        return json({ businessId: SELLER, account, payee: account, signingKey: account })
      }
      if (path === SANDBOX_PATHS.serviceOrders) sent.push(body)
      return null
    })
    const buyer = mcpAgent(await folder(BUYER), { fetch })
    const wanted = { offer: structured.offer, quantity: 2, maxTotal: 100 }
    // Avow doesn't know the seller, so the mandate check refuses the order and no card is made,
    // as for a GPU booking.
    const refused = await buyer.call('order', wanted)
    expect(refused.structured).toMatchObject({
      status: 'no_fit',
      fitting: 1,
      what: 'ordered',
      refusedBy: { code: 'supplier.unknown', layer: 'avow', by: 'Avow' },
    })
    // It names who refused, and says an order is what didn't happen.
    expect(refused.text).toMatch(/and Avow refuses it, so nothing was ordered/)
    expect(refused.text).not.toMatch(/mandate refuses/)
    expect(refused.structured).not.toHaveProperty('pending')
    expect(sent).toEqual([])
    // A card that passed is checked again before the order goes, and kept when that refuses.
    known = true
    const card = await buyer.call('order', wanted)
    known = false
    const again = await buyer.call('confirm_booking', { pending: card.structured.pending })
    expect(again.structured).toMatchObject({ status: 'refused', code: 'supplier.unknown' })
    expect(again.structured.cardStands).toBe(true)
    expect(sent).toEqual([])
  })

  it('carry on an order still open after a restart, from the order kept in the folder', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((o) => path === SANDBOX_PATHS.serviceOrder(String(o.orderId)))
      return order ? json(held(order, 'requested')) : null
    })
    const dir = await folder(BUYER)
    const first = await mcpAgent(dir, { fetch, pollEvery: 20, orderWait: 50 }).call('order', {
      offer: structured.offer,
      quantity: 2,
    })
    expect(sent).toHaveLength(1)
    // A new server on the same folder, as after a restart, knows nothing in memory of the order.
    const restarted = mcpAgent(dir, { fetch, pollEvery: 20, orderWait: 50 })
    const again = await restarted.call('order', { offer: structured.offer, quantity: 2 })
    expect(sent).toHaveLength(1)
    expect(again.structured.order).toBe(first.structured.order)
    expect(again.text).toMatch(/You had sent this order already/)
  })

  it('stop seeing an order through at its next wait when the server stops, keeping it in the folder', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    let reads = 0
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((o) => path === SANDBOX_PATHS.serviceOrder(String(o.orderId)))
      if (order) reads += 1
      return order ? json(held(order, 'requested')) : null
    })
    const dir = await folder(BUYER)
    const buyer = mcpAgent(dir, { fetch, pollEvery: 20, orderWait: 50 })
    const first = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(first.structured.status).toBe('requested')
    // The buy still waits on the seller, and stopping ends that wait.
    await buyer.stop()
    const readAtStop = reads
    await new Promise((done) => setTimeout(done, 120))
    expect(reads).toBe(readAtStop)
    // The order stays in the folder, so the next server carries it on.
    const restarted = mcpAgent(dir, { fetch, pollEvery: 20, orderWait: 50 })
    const again = await restarted.call('order', { offer: structured.offer, quantity: 2 })
    expect(sent).toHaveLength(1)
    expect(again.structured.order).toBe(first.structured.order)
  })

  it("refuse a card's Confirm that reaches the send while a plain order of the same offer is on its way", async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const sent: Record<string, unknown>[] = []
    let cardIn: () => void = () => {}
    const cardAtSend = new Promise<void>((done) => {
      cardIn = done
    })
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.supplier(SELLER)) {
        return json({ businessId: SELLER, account, payee: account, signingKey: account })
      }
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((o) => path === SANDBOX_PATHS.serviceOrder(String(o.orderId)))
      return order ? json(held(order, 'requested')) : null
    })
    // Avow answers the plain order's send only once the card has reached the send itself.
    const heldBack = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.serviceOrders) await cardAtSend
      return fetch(input, init)
    }) as typeof globalThis.fetch
    // The card is built half a minute back, so its order's moment differs from a plain one's.
    const now = BigInt(Math.floor(Date.now() / 1000)) - 30n
    const buyer = mcpAgent(await folder(BUYER), {
      fetch: heldBack,
      pollEvery: 20,
      orderWait: 50,
      now: () => now,
      onSend: (e) => {
        if (e.from === 'card' && e.at === 'waiting') cardIn()
      },
    })
    const card = await buyer.call('order', { offer: structured.offer, quantity: 2, maxTotal: 100 })
    const plain = buyer.call('order', { offer: structured.offer, quantity: 2 })
    const confirmed = await buyer.call('confirm_booking', { pending: card.structured.pending })
    expect(confirmed.structured).toMatchObject({
      status: 'refused',
      code: 'order.already_open',
      cardStands: true,
    })
    expect((await plain).structured.order).toBe(sent[0]?.orderId)
    expect(sent).toHaveLength(1)
  })

  it("carry a plain order on with a card's order still on its way, built at the card's moment", async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const sent: Record<string, unknown>[] = []
    let plainIn: () => void = () => {}
    const plainJoined = new Promise<void>((done) => {
      plainIn = done
    })
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.supplier(SELLER)) {
        return json({ businessId: SELLER, account, payee: account, signingKey: account })
      }
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((o) => path === SANDBOX_PATHS.serviceOrder(String(o.orderId)))
      return order ? json(held(order, 'requested')) : null
    })
    let cardOut: () => void = () => {}
    const cardSending = new Promise<void>((done) => {
      cardOut = done
    })
    // Avow answers the card's send only once a plain order has reached the send and joined it.
    const heldBack = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.serviceOrders) {
        cardOut()
        await plainJoined
      }
      return fetch(input, init)
    }) as typeof globalThis.fetch
    const now = BigInt(Math.floor(Date.now() / 1000)) - 30n
    const buyer = mcpAgent(await folder(BUYER), {
      fetch: heldBack,
      pollEvery: 20,
      orderWait: 50,
      now: () => now,
      onSend: (e) => {
        if (e.from === 'order' && e.at === 'joined') plainIn()
      },
    })
    const card = await buyer.call('order', { offer: structured.offer, quantity: 2, maxTotal: 100 })
    const confirmed = buyer.call('confirm_booking', { pending: card.structured.pending })
    // The plain order goes once the card's send is on its way.
    await cardSending
    const plain = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    await confirmed
    expect(sent).toHaveLength(1)
    expect(sent[0]?.builtAt).toBe(String(now))
    expect(plain.structured.order).toBe(sent[0]?.orderId)
    expect(plain.text).toMatch(/You had sent this order already/)
  })

  it('refuse a card whose offer and quantity already have an open order, and keep the card', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const account = '0x00000000000000000000000000000000000000c3'
    const sent: Record<string, unknown>[] = []
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.supplier(SELLER)) {
        return json({ businessId: SELLER, account, payee: account, signingKey: account })
      }
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((o) => path === SANDBOX_PATHS.serviceOrder(String(o.orderId)))
      return order ? json(held(order, 'requested')) : null
    })
    const now = BigInt(Math.floor(Date.now() / 1000)) - 30n
    const buyer = mcpAgent(await folder(BUYER), {
      fetch,
      pollEvery: 20,
      orderWait: 50,
      now: () => now,
    })
    const card = await buyer.call('order', { offer: structured.offer, quantity: 2, maxTotal: 100 })
    // A plain order for the same offer and quantity goes out and stays open.
    await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(sent).toHaveLength(1)
    const confirmed = await buyer.call('confirm_booking', { pending: card.structured.pending })
    expect(confirmed.structured).toMatchObject({
      status: 'refused',
      code: 'order.already_open',
      cardStands: true,
    })
    expect(sent).toHaveLength(1)
  })

  it('ask about one sale only for a new order, and say plainly where no sale waits on a person', async () => {
    let inbox: unknown[] = []
    const { fetch, paths } = avow((path) =>
      path === SANDBOX_PATHS.serviceInbox ? json({ orders: inbox }) : null,
    )
    const seller = mcpAgent(await folder(SELLER, true), { fetch })
    const { structured } = await seller.call('publish_offer', asked)
    const builtAt = String(Math.floor(Date.now() / 1000))
    const request = {
      orderId: 'ab'.repeat(16),
      commitmentId: `0x${'12'.repeat(32)}`,
      offer: structured.offer,
      quantity: 2,
      builtAt,
      expiry: String(Number(builtAt) + 600),
    }
    const unknown = await seller.call('request_sale_approval', { order: request.orderId })
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toMatch(/No new order abab/)
    inbox = [held(request, 'requested')]
    // This deployment holds no seller's mandates, so nothing is asked, and the answer says so.
    const off = await seller.call('request_sale_approval', { order: request.orderId })
    expect(off.isError).toBe(false)
    expect(off.text).toBe(
      withNextStep(
        `${SALE_ASKS_UNTAKEN} ${SELLER_MANDATES_OFF}`,
        'approval_request.kind_unavailable',
      ),
    )
    expect(off.structured).toMatchObject({
      asked: false,
      reason: 'approval_request.kind_unavailable',
    })
    expect(paths).not.toContain(SANDBOX_PATHS.approvalRequests)
  })

  it('show a supplier its inbox, and quote only an order for an offer it published', async () => {
    const posted: { path: string; body: Record<string, unknown> }[] = []
    let inbox: unknown[] = []
    // The order a read by its id answers with, which is the inbox's first unless set.
    let readable: unknown = null
    const { fetch } = avow((path, body) => {
      posted.push({ path, body })
      if (path === SANDBOX_PATHS.serviceInbox) return json({ orders: inbox })
      if (/service-orders\/[0-9a-f]{32}$/.test(path)) return json(readable ?? inbox[0])
      if (path.endsWith('/decline')) {
        const { quote: _, ...order } = (readable ?? inbox[0]) as Record<string, unknown>
        return json({
          ...order,
          status: 'declined',
          quote: null,
          decline: { ...body, declinedAt: '1' },
        })
      }
      return path.endsWith('/quote') ? json(inbox[0]) : null
    })
    const seller = mcpAgent(await folder(SELLER, true), { fetch })
    const { structured } = await seller.call('publish_offer', asked)
    const builtAt = String(Math.floor(Date.now() / 1000))
    const request = {
      orderId: 'ab'.repeat(16),
      commitmentId: `0x${'12'.repeat(32)}`,
      offer: structured.offer,
      quantity: 2,
      builtAt,
      expiry: String(Number(builtAt) + 600),
    }
    inbox = [held(request, 'requested')]
    const waiting = await seller.call('orders', {})
    expect(waiting.text).toMatch(/To your business\. Order abab.+Call sell to quote it\./)
    expect(waiting.structured.selling).toEqual([
      expect.objectContaining({ order: request.orderId, status: 'requested', reserve: 50 }),
    ])
    const quoted = await seller.call('sell', { order: request.orderId })
    expect(quoted.isError).toBe(false)
    expect(quoted.structured).toMatchObject({ step: 'quoted', buyer: BUYER })
    const quote = parseServiceQuote(posted.find((p) => p.path.endsWith('/quote'))?.body)
    const offer = readSharedOffer(structured.offer)
    if (!quote || !offer) throw new Error('no quote was sent')
    expect(
      serviceQuoteProblem(
        {
          offer,
          quantity: 2,
          builtAt: BigInt(builtAt),
          commitmentId: request.commitmentId as `0x${string}`,
        },
        quote,
        settlement,
      ),
    ).toBeNull()

    // The same item at a price the buyer wrote is an offer this business never published.
    inbox = [
      held(
        { ...request, offer: { ...(structured.offer as object), unitPrice: '1000000' } },
        'requested',
      ),
    ]
    posted.length = 0
    // It's declined as a replaced offer, naming the version this business publishes now.
    const forged = await seller.call('sell', { order: request.orderId })
    expect(forged.isError).toBe(false)
    expect(forged.structured).toMatchObject({ step: 'declined', reason: 'offer.superseded' })
    expect(forged.text).toMatch(/Check that version as a new offer/)
    expect(posted.some((p) => p.path.endsWith('/quote'))).toBe(false)
    // The seller can decline an order for its own reason, with only the fields that reason takes.
    posted.length = 0
    inbox = [held(request, 'requested')]
    const full = await seller.call('decline', {
      order: request.orderId,
      reason: 'capacity.exhausted',
      retry_minutes: 60,
    })
    expect(full.isError).toBe(false)
    expect(posted.find((p) => p.path.endsWith('/decline'))?.body).toMatchObject({
      reason: 'capacity.exhausted',
      available: null,
      current: null,
    })
    await expect(
      seller.call('decline', { order: request.orderId, reason: 'approval.human_required' }),
    ).resolves.toMatchObject({ isError: true })
    // A quoted order waits on the buyer and leaves the inbox, and past its expiry Avow reads it as
    // expired with its quote. The buyer can still fund it, so the seller can still decline it.
    inbox = []
    readable = held(request, 'expired', { quote: toWire(quote) })
    posted.length = 0
    const late = await seller.call('decline', {
      order: request.orderId,
      reason: 'proposal.unacceptable',
    })
    expect(late.isError).toBe(false)
    expect(posted.some((p) => p.path.endsWith('/decline'))).toBe(true)
    // A time to ask again falls within a week of when Avow took the order, not a week from now.
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86_400 + 1800
    readable = held(request, 'quoted', { quote: toWire(quote), requestedAt: String(weekAgo) })
    posted.length = 0
    const tooLate = await seller.call('decline', {
      order: request.orderId,
      reason: 'capacity.exhausted',
      retry_minutes: 60,
    })
    expect(tooLate.isError).toBe(true)
    expect(tooLate.text).toMatch(/at most a week after the order was taken/)
    expect(posted.some((p) => p.path.endsWith('/decline'))).toBe(false)
    readable = null
    const gone = await seller.call('sell', { order: 'cd'.repeat(16) })
    expect(gone.isError).toBe(true)
    expect(gone.text).toMatch(/No order cdcd/)
  })

  it("passes an offer's own words and its JSON on as they are, rewriting only the SDK's command lines", async () => {
    const { fetch } = avow((path) =>
      path === SANDBOX_PATHS.sellerMandates
        ? json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
        : null,
    )
    const dir = await folder(SELLER, true)
    const seller = mcpAgent(dir, { fetch })
    const words = 'Order it with npx avow-sandbox order --offer t.json'
    const published = await seller.call('publish_offer', { ...asked, summary: words })
    expect(published.isError).toBe(false)
    expect(published.text).toContain(`"Transcript" from ${SELLER}. ${words}.`)
    expect(published.text).toContain(`"summary":"${words}"`)
    expect(published.text).not.toMatch(/avow-sandbox --dir \S+ order/)
    expect(published.text).toContain(inAgentFolder(dir, SELLER_MANDATE_MISSING))
    const offers = await seller.call('offers', {})
    expect(offers.text).toContain(`"summary":"${words}"`)
    expect(offers.text).not.toMatch(/avow-sandbox --dir \S+ order/)
  })

  it('keep the accept-at price a person answered in guided setup, and never send it or say it back', async () => {
    const asks: Record<string, unknown>[] = []
    const ID = 'ef'.repeat(16)
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.sellerMandates) {
        return json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
      }
      if (path === SANDBOX_PATHS.approvalRequests) asks.push(body)
      else if (path !== SANDBOX_PATHS.approvalRequest(ID)) return null
      return json({
        id: ID,
        businessId: SELLER,
        agentKey: `0x${'11'.repeat(20)}`,
        requestedAt: '1800000000',
        expiresAt: '1800086400',
        ...asks[0],
        status: { state: 'waiting' },
        basis: { sellerMandate: null },
      })
    })
    const dir = await folder(SELLER, true)
    const seller = mcpAgent(dir, { fetch })
    const keeps = async () =>
      (await keptAcceptAts(fileStore(join(dir, SANDBOX_DIR)))).map((p) => p.acceptAt)
    await seller.call('publish_offer', { ...asked, bargain: 'price' })
    const guided = {
      sells: 'item',
      lowest_price: 40,
      most_outstanding: 2000,
      horizon_hours: 48,
      ends: '2029-12-31',
      buyers: 'any',
      decides: 'agent',
      may_bargain: 'yes',
    }
    const made = await seller.call('request_seller_mandate', {
      guided: { ...guided, accept_at: 45.5 },
    })
    expect(made.structured).toMatchObject({ asked: true })
    expect(made.text).toMatch(/accept-at price for "Transcript" is set/)
    expect(await keeps()).toEqual([45_500_000n])
    // Asked again while that waits, the ask stays as it is, and the price is set and said to be.
    const again = await seller.call('request_seller_mandate', {
      guided: { ...guided, lowest_price: 41, accept_at: 46.5 },
    })
    expect(again.structured).toMatchObject({ asked: false })
    expect(again.text).toMatch(/accept-at price for "Transcript" is set/)
    expect(await keeps()).toEqual([46_500_000n])
    // Left out, the price set before stays, and the answer says so.
    const left = await seller.call('request_seller_mandate', { guided })
    expect(left.text).toMatch(/price you set earlier for "Transcript" stays/)
    expect(await keeps()).toEqual([46_500_000n])
    expect(JSON.stringify([asks, made, again, left])).not.toMatch(/4[56]\.5|4[56]500000/)
  })

  it("lead a supplier Avow holds no seller's mandate for into guided setup, ask once, and decline its order when the ask is declined", async () => {
    const posted: string[] = []
    const asks: Record<string, unknown>[] = []
    let inbox: unknown[] = []
    let status: Record<string, unknown> = { state: 'waiting' }
    const ID = 'ef'.repeat(16)
    const asRequest = () => ({
      id: ID,
      businessId: SELLER,
      agentKey: `0x${'11'.repeat(20)}`,
      requestedAt: '1800000000',
      expiresAt: '1800086400',
      ...asks[0],
      status,
      basis: { sellerMandate: null },
    })
    const { fetch } = avow((path, body) => {
      posted.push(path)
      if (path === SANDBOX_PATHS.sellerMandates) {
        return json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
      }
      if (path === SANDBOX_PATHS.approvalRequests) {
        asks.push(body)
        return json(asRequest())
      }
      if (path === SANDBOX_PATHS.approvalRequest(ID)) return json(asRequest())
      if (path === SANDBOX_PATHS.serviceInbox) return json({ orders: inbox })
      if (path.endsWith('/decline')) {
        const order = inbox[0] as Record<string, unknown>
        return json({
          ...order,
          status: 'declined',
          quote: null,
          decline: { ...body, declinedAt: '1' },
        })
      }
      return /service-orders\/[0-9a-f]{32}$/.test(path) ? json(inbox[0]) : null
    })
    const sellerDir = await folder(SELLER, true)
    const seller = mcpAgent(sellerDir, { fetch })
    // The offer is kept in the folder, and the answer says it can't be sold yet and what's next,
    // with its command line run in the agent's folder.
    const published = await seller.call('publish_offer', asked)
    expect(published.isError).toBe(false)
    expect(published.text).toContain(inAgentFolder(sellerDir, SELLER_MANDATE_MISSING))
    expect(published.text).toContain(`kept in ${sellerDir}.`)
    expect(published.text).toMatch(
      /Guided setup of the seller's mandate comes next: call request_seller_mandate with an empty guided/,
    )
    expect(published.text).not.toMatch(/sells as it did before/)
    const builtAt = String(Math.floor(Date.now() / 1000))
    const request = {
      orderId: 'ab'.repeat(16),
      commitmentId: `0x${'12'.repeat(32)}`,
      offer: published.structured.offer,
      quantity: 2,
      builtAt,
      expiry: String(Number(builtAt) + 600),
    }
    inbox = [held(request, 'requested')]
    posted.length = 0
    // The attempt to sell names each answer a person has to give, and the exact call to make.
    const refused = await seller.call('sell', { order: request.orderId })
    expect(refused.isError).toBe(true)
    expect(refused.structured).toMatchObject({ step: null, refused: 'seller_mandate.missing' })
    const needs = refused.structured.guidedSetup as {
      missing: { key: string }[]
      call: { tool: string; arguments: { guided: Record<string, string> } }
    }
    const required = [
      'sells',
      'lowest_price',
      'most_outstanding',
      'horizon_hours',
      'ends',
      'buyers',
      'decides',
    ]
    expect(needs.missing.map((m) => m.key)).toEqual(required)
    expect(needs.call.tool).toBe('request_seller_mandate')
    expect(Object.keys(needs.call.arguments.guided)).toEqual(required)
    expect(refused.text).toMatch(/Guided setup\./)
    expect(refused.text).toMatch(/lowest_price: The lowest price it may accept.+yours to set/)
    expect(refused.text).toMatch(/decides: Who decides each sale\. Type person/)
    expect(refused.text).toMatch(/never choose one yourself/)
    expect(refused.text).toContain(`Order ${request.orderId} waits meanwhile`)
    // Nothing was quoted, declined or asked.
    expect(posted.filter((path) => /\/(quote|decline)$/.test(path))).toEqual([])
    expect(asks).toEqual([])
    // Answers still missing come back named, and nothing is asked until all are in.
    const partial = await seller.call('request_seller_mandate', {
      guided: { sells: 'item', lowest_price: 40 },
    })
    expect(partial.isError).toBe(false)
    expect(partial.structured).toMatchObject({ asked: false })
    expect(partial.text).toMatch(/most_outstanding: The most it may have promised/)
    expect(partial.text).not.toMatch(/lowest_price: /)
    expect(asks).toEqual([])
    // With every answer, it asks the administrator once and hands over the link and the id.
    const guided = {
      sells: 'item',
      lowest_price: 40,
      most_outstanding: 2000,
      horizon_hours: 48,
      ends: '2029-12-31',
      buyers: 'any',
      decides: 'agent',
    }
    const made = await seller.call('request_seller_mandate', { guided })
    expect(made.isError).toBe(false)
    expect(made.structured).toMatchObject({ asked: true })
    expect(made.text).toContain(`request ${ID}`)
    expect(made.text).toMatch(/Send your person this link to decide it with their passkey/)
    expect(made.text).toMatch(/sells nothing until its administrator signs/)
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({
      kind: 'seller_mandate',
      terms: {
        limits: [{ item: 'Transcript', minUnitPrice: '40000000', maxUnitsPerOrder: 10 }],
        approvalRule: { kind: 'never' },
      },
    })
    // Asking again with other answers while that ask waits sends nothing, and says so: nothing
    // more was asked, and what the waiting ask carries is what a signature would grant.
    const second = await seller.call('request_seller_mandate', {
      guided: { ...guided, lowest_price: 45 },
    })
    expect(second.isError).toBe(false)
    expect(second.structured).toMatchObject({ asked: false, waiting: ID })
    expect(second.text).toMatch(/already waits.+so nothing more was asked/)
    expect(second.text).toMatch(/The service "Transcript": From \$40 a unit/)
    expect(second.text).not.toMatch(/\$45/)
    expect(second.text).not.toMatch(/^Asked your business/)
    expect(second.text).toMatch(/your administrator declines it, or it lapses/)
    expect(asks).toHaveLength(1)
    // The order waits with the ask, and selling again asks nothing more.
    const waits = await seller.call('sell', { order: request.orderId })
    expect(waits.text).toContain(`Order ${request.orderId} waits`)
    expect(waits.structured).toMatchObject({ step: null, request: ID })
    expect(asks).toHaveLength(1)
    expect(posted.filter((path) => /\/(quote|decline)$/.test(path))).toEqual([])
    // A listing is refused before anything goes to Avow.
    const listed = await seller.call('list_offer', { id: published.structured.id })
    expect(listed.isError).toBe(true)
    expect(posted).not.toContain(SANDBOX_PATHS.offerListings)
    // Once the administrator declines, the order is declined so its buyer hears why, and
    // nothing asks again.
    status = { state: 'declined', at: '1800000100' }
    const ended = await seller.call('sell', { order: request.orderId })
    expect(ended.text).toMatch(/administrator declined it, so this agent sells nothing/)
    expect(ended.text).toMatch(/hears supplier\.not_authorized now/)
    expect(ended.structured).toMatchObject({ step: 'declined', reason: 'supplier.not_authorized' })
    expect(posted.filter((path) => path.endsWith('/decline'))).toHaveLength(1)
    expect(asks).toHaveLength(1)
    // A kept ask that reads as signed while Avow holds no mandate for the key is never said to
    // be in force. The order is declined, and selling again doesn't go round without end.
    status = { state: 'active', at: '1800000100', transaction: null }
    const unserved = await seller.call('sell', { order: request.orderId })
    expect(unserved.text).toMatch(/reads as signed, and Avow holds no seller's mandate/)
    expect(unserved.text).not.toMatch(/is in force|Call sell again/)
    expect(unserved.structured).toMatchObject({ step: 'declined' })
    expect(posted.filter((path) => path.endsWith('/decline'))).toHaveLength(2)
  })

  it('send one order while the first is still open, and say whether anything is seeing it through', async () => {
    const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
    const { structured } = await sellerSide.call('publish_offer', asked)
    const sent: Record<string, unknown>[] = []
    const lapsed = new Set<string>()
    let status = 'requested'
    const { fetch } = avow((path, body) => {
      const extra = status === 'expired' ? { quote: null } : {}
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, status, extra))
      }
      // The mailbox knows one more order, which this folder never kept.
      const parts = path.split('/')
      const id = parts.at(-1) === 'withdraw' ? parts.at(-2) : parts.at(-1)
      const order = sent.find((s) => s.orderId === id) ?? { ...sent[0], orderId: id }
      // An order once read as lapsed stays lapsed, and can't be withdrawn.
      if (status === 'expired') lapsed.add(String(id))
      if (lapsed.has(String(id))) {
        if (parts.at(-1) === 'withdraw') {
          return json({ error: { reason: 'message.expired', message: 'Lapsed' } }, 410)
        }
        return json(held(order, 'expired', { quote: null }))
      }
      return json(held(order, status, extra))
    })
    const buyer = mcpAgent(await folder(BUYER), { fetch, pollEvery: 10, orderWait: 40 })
    const first = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(first.text).toMatch(/keeps seeing it through while it runs/)
    expect(first.structured).toMatchObject({ status: 'requested', seeingThrough: true })
    // A client that asks again, after a timeout or a lost answer, gets the same order.
    const again = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(again.text).toMatch(/You had sent this order already/)
    expect(again.structured.order).toBe(first.structured.order)
    expect(sent).toHaveLength(1)
    const listed = await buyer.call('orders', {})
    expect(listed.structured.buying).toEqual([
      expect.objectContaining({ order: String(first.structured.order), status: 'requested' }),
    ])
    // An order this folder doesn't keep is only read, and the answer says so.
    const other = await buyer.call('order', { order: 'cd'.repeat(16) })
    expect(other.text).toMatch(/isn't seeing that order through/)
    expect(other.structured).toMatchObject({ seeingThrough: false, ended: null })
    expect(sent).toHaveLength(1)
    // Once the first has ended, the same offer and quantity is a new order. The server sees the
    // lapse on its own next poll, which a busy machine can put past one call's short wait, so the
    // test asks until a call reports how the order ended.
    status = 'expired'
    let ended = await buyer.call('order', { order: first.structured.order })
    for (let tries = 0; ended.structured.ended === null && tries < 200; tries++) {
      expect(ended.structured).toMatchObject({ status: 'expired', seeingThrough: true })
      ended = await buyer.call('order', { order: first.structured.order })
    }
    expect(ended.structured).toMatchObject({ ended: 'order.expired', seeingThrough: false })
    status = 'requested'
    const second = await buyer.call('order', { offer: structured.offer, quantity: 2 })
    expect(second.structured.order).not.toBe(first.structured.order)
    expect(sent).toHaveLength(2)
    status = 'expired'
    await buyer.call('order', { order: second.structured.order })
  })

  it("tell a supplier when the sandbox can't carry service orders, and take no step it has none of", async () => {
    let inbox: unknown[] | null = null
    const { fetch } = avow((path) =>
      path === SANDBOX_PATHS.serviceInbox && inbox ? json({ orders: inbox }) : null,
    )
    const seller = mcpAgent(await folder(SELLER, true), { fetch })
    const { structured } = await seller.call('publish_offer', asked)
    const unserved = await seller.call('orders', {})
    expect(unserved.isError).toBe(true)
    expect(unserved.text).toMatch(/doesn't carry service orders yet/)
    // A quoted order waits on the buyer, so selling it does nothing and says nothing was done.
    const builtAt = String(Math.floor(Date.now() / 1000))
    const request = {
      orderId: 'ab'.repeat(16),
      commitmentId: `0x${'12'.repeat(32)}`,
      offer: structured.offer,
      quantity: 1,
      builtAt,
      expiry: String(Number(builtAt) + 600),
    }
    inbox = [held(request, 'expired', { quote: null })]
    const nothing = await seller.call('sell', { order: request.orderId })
    expect(nothing.isError).toBe(false)
    expect(nothing.structured.step).toBeNull()
    expect(nothing.text).toMatch(/no step for your business/)
    expect(nothing.text).not.toMatch(/Accepted|Quoted/)
    // An order for an offer the buyer wrote is shown as one sell won't quote.
    inbox = [
      held(
        { ...request, offer: { ...(structured.offer as object), unitPrice: '1000000' } },
        'requested',
      ),
    ]
    expect((await seller.call('orders', {})).text).toMatch(
      /haven't published, so sell won't quote it/,
    )
  })

  it('refuse to sell for an agent connected only to buy', async () => {
    const buyer = mcpAgent(await folder(BUYER), { fetch: avow(() => null).fetch })
    const answer = await buyer.call('sell', { order: 'ab'.repeat(16) })
    expect(answer.isError).toBe(true)
    expect(answer.text).toMatch(/--sell/)
  })

  it('list the test sellers as test businesses with their offers whole, and say when there are none', async () => {
    const sandbox = (extra: Record<string, unknown>) =>
      (async () => json({ ...wire(deployment), ...extra })) as unknown as typeof fetch
    // Listing needs no connection, so a folder with no agent in it lists them too.
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-services-'))
    const listed = await mcpAgent(dir, { fetch: sandbox({ testSellers: testSellersList }) }).call(
      'test_sellers',
      {},
    )
    expect(listed.isError).toBe(false)
    expect(listed.structured.sellers).toEqual([
      {
        businessId: testPing.supplier,
        name: 'Test Seller One (test business)',
        label: 'test business',
        offers: [{ id: offerVersionId(testPing), offer: wire(testPing) }],
      },
    ])
    expect(listed.text).toContain('Test Seller One (test business), the test business sandbox-')
    expect(listed.text).toContain('Nothing it sells is delivered or billed.')
    expect(listed.text).toContain(JSON.stringify(toWire(testPing)))
    expect(listed.text).not.toMatch(/verified/i)
    // The offer as listed is one the order tool reads.
    const [first] = listed.structured.sellers as { offers: { offer: unknown }[] }[]
    expect(readSharedOffer(first?.offers[0]?.offer)).toEqual(testPing)
    // An offer that bargains names negotiate, so the answer says which set lists it.
    expect(listed.text).not.toContain(NEGOTIATE_NEEDS_SET)
    const bargains = { ...testPing, negotiation: { open: ['unitPrice' as const], leadTime: null } }
    const bargaining = await mcpAgent(dir, {
      fetch: sandbox({ testSellers: [{ ...testSellersList[0], offers: [toWire(bargains)] }] }),
    }).call('test_sellers', {})
    expect(bargaining.text).toContain("a buyer's agent bargains only by opening a thread order")
    expect(bargaining.text).toContain(NEGOTIATE_NEEDS_SET)
    const none = await mcpAgent(dir, { fetch: sandbox({}) }).call('test_sellers', {})
    expect(none).toEqual({
      text: expect.stringMatching(/^The sandbox lists no test sellers/),
      structured: { sellers: [] },
      isError: false,
    })
  })
})

describe("the MCP server's ask for a seller's mandate", () => {
  /** A seller's mandate's terms on the wire, for the signing key in the folder. */
  async function termsIn(dir: string) {
    const supplier = await fileStore(join(dir, SANDBOX_DIR)).read('supplier')
    const signingKey = (JSON.parse(supplier ?? '{}') as { profile: { signingKey: string } }).profile
      .signingKey
    return {
      signingKey: signingKey.toLowerCase(),
      currency: 'USD',
      limits: [
        {
          category: 'service',
          item: null,
          minUnitPrice: '40000000',
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 10,
        },
      ],
      maxOrderValue: '500000000',
      maxOutstanding: '2000000000',
      maxDeliveryHorizon: '604800',
      minLateCancellationBps: 2000,
      minNoShowBps: 5000,
      maxFreeCancelWindow: '86400',
      buyers: [],
      excludedBuyers: [],
      excludedCountries: [],
      requiresBusinessCheck: false,
      negotiable: [],
      approvalRule: { kind: 'never' },
      expiry: '1900000000',
    }
  }

  it("says plainly that the deployment takes no seller's mandate request, and where the agent stands", async () => {
    const dir = await folder(SELLER, true)
    const asks: Record<string, unknown>[] = []
    const { fetch } = avow((path, body) => {
      if (path !== SANDBOX_PATHS.approvalRequests) return null
      asks.push(body)
      return json(
        {
          error: {
            reason: 'approval_request.kind_unavailable',
            message: "Avow doesn't take requests of this kind yet, so nothing was asked",
          },
        },
        409,
      )
    })
    const seller = mcpAgent(dir, { fetch })
    const answer = await seller.call('request_seller_mandate', { terms: await termsIn(dir) })
    expect(answer.isError).toBe(false)
    const notice = `${SELLER_MANDATE_ASKS_UNTAKEN} ${SELLER_MANDATES_OFF}`
    expect(answer.text).toBe(withNextStep(notice, 'approval_request.kind_unavailable'))
    expect(answer.structured).toEqual({
      asked: false,
      reason: 'approval_request.kind_unavailable',
      notice,
      nextStep: nextStepFacts('approval_request.kind_unavailable'),
    })
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ kind: 'seller_mandate', reason: 'new_seller' })
  })

  it("refuses terms that are not a seller's mandate's, before it asks", async () => {
    const dir = await folder(SELLER, true)
    const { fetch, paths } = avow(() => null)
    const seller = mcpAgent(dir, { fetch })
    const answer = await seller.call('request_seller_mandate', { terms: { limits: [] } })
    expect(answer.isError).toBe(true)
    expect(paths).not.toContain(SANDBOX_PATHS.approvalRequests)
  })
})

describe("the MCP server's order, when the supplier hasn't answered", () => {
  const T0 = 1_800_000_000n
  const at = (seconds: bigint) => vi.setSystemTime(Number(seconds) * 1000)

  /** A mailbox where every order lapses unanswered as the buyer reads it. */
  function silent() {
    const sent: Record<string, unknown>[] = []
    const api = avow((path, body) => {
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!sent.some((s) => s.orderId === body.orderId)) sent.push(body)
        return json(held(body, 'requested'))
      }
      const order = sent.find((s) => path.includes(String(s.orderId)))
      if (!order) return null
      if (path.endsWith('/withdraw')) {
        return json({ error: { reason: 'message.expired', message: 'Lapsed' } }, 410)
      }
      // The clock only moves on, to the order's expiry the first time it's read.
      const expiry = BigInt(String(order.expiry))
      if (BigInt(Math.floor(Date.now() / 1000)) < expiry) at(expiry)
      return json(held(order, 'expired', { quote: null }))
    })
    return { ...api, sent }
  }

  it('names the purchase, and carries its hour on with again_for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      at(T0)
      const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
      const { structured } = await sellerSide.call('publish_offer', asked)
      const { fetch, sent } = silent()
      const buyer = mcpAgent(await folder(BUYER), { fetch, pollEvery: 5 })
      let first = await buyer.call('order', { offer: structured.offer, quantity: 2 })
      for (let i = 0; first.structured.ended === null && i < 200; i++) {
        first = await buyer.call('order', { order: first.structured.order })
      }
      const purchase = first.structured.order
      expect(first.structured).toMatchObject({
        ended: 'order.expired',
        againFor: purchase,
        orderAgainBefore: Number(T0 + 3600n),
      })
      expect(first.text).toMatch(/The supplier hasn't answered yet, and nothing was reserved/)
      expect(first.text).toContain(`again_for ${purchase}`)
      // Nothing it says names a reason, a limit or a person.
      expect(first.text).not.toMatch(/approv|person|limit|threshold/i)
      at(T0 + 1800n)
      let next = await buyer.call('order', {
        offer: structured.offer,
        quantity: 2,
        again_for: purchase,
      })
      for (let i = 0; next.structured.ended === null && i < 200; i++) {
        next = await buyer.call('order', { order: next.structured.order })
      }
      expect(sent.map((s) => BigInt(String(s.builtAt)))).toEqual([T0, T0 + 1800n])
      // The hour still runs from the first order.
      expect(next.structured).toMatchObject({
        againFor: purchase,
        orderAgainBefore: Number(T0 + 3600n),
      })
      at(T0 + 3590n)
      const late = await buyer.call('order', {
        offer: structured.offer,
        quantity: 2,
        again_for: purchase,
      })
      expect(late.isError).toBe(true)
      expect(late.text).toMatch(/can't be sent again/)
      expect(sent).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives nothing to send a card's order again with, and says to make a new card", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      at(T0)
      const sellerSide = mcpAgent(await folder(SELLER, true), { fetch: avow(() => null).fetch })
      const { structured } = await sellerSide.call('publish_offer', asked)
      const { fetch, sent } = silent()
      const dir = await folder(BUYER)
      const { sandboxServices } = await import('../sandbox/services.js')
      const card = await sandboxServices({ store: fileStore(join(dir, SANDBOX_DIR)), fetch })
      const offer = readSharedOffer(structured.offer)
      if (!offer) throw new Error("the offer didn't read")
      const placed = await card.order({ offer, quantity: 2, builtAt: T0 })
      const buyer = mcpAgent(dir, { fetch, pollEvery: 5 })
      let lapsed = await buyer.call('order', { order: placed.orderId })
      for (let i = 0; lapsed.structured.ended === null && i < 200; i++) {
        lapsed = await buyer.call('order', { order: placed.orderId })
      }
      expect(lapsed.structured).toMatchObject({
        ended: 'order.expired',
        againFor: null,
        orderAgainBefore: null,
      })
      expect(lapsed.text).toMatch(/Make a new card to order again/)
      const again = await buyer.call('order', {
        offer: structured.offer,
        quantity: 2,
        again_for: placed.orderId,
      })
      expect(again.isError).toBe(true)
      expect(again.text).toMatch(/card/)
      // Its deadline never moved, since no order was built again.
      expect(sent.map((s) => BigInt(String(s.builtAt)))).toEqual([T0])
    } finally {
      vi.useRealTimers()
    }
  })

  it('carry out a want, ordering the best fit the mandate passes, and say what needs approval', async () => {
    const dir = await folder(BUYER)
    const item = await loadAgentItem(fileStore(join(dir, SANDBOX_DIR)))
    if (!item) throw new Error('the folder holds an agent')
    const account = '0x00000000000000000000000000000000000000c3'
    const searches: Record<string, unknown>[] = []
    const orders: Record<string, unknown>[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      // The sandbox lists one test seller, whose business the buyer's mandate doesn't name.
      if (path === '/config.json')
        return json({ ...wire(deployment), testSellers: testSellersList })
      const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
      if (path === SANDBOX_PATHS.offerSearch) {
        searches.push(body)
        const search = parseOfferSearch(body)
        if (!search.ok) throw new Error('the search parses')
        const now = BigInt(Math.floor(Date.now() / 1000))
        const fits = [listedTranscript(SELLER)].filter((v) => offerFits(search.value, v, now))
        return json(searchAnswer(search.value, item.mandateHash, fits, now))
      }
      for (const known of [SELLER, testPing.supplier]) {
        if (path === SANDBOX_PATHS.supplier(known)) {
          return json({ businessId: known, account, payee: account, signingKey: account })
        }
      }
      if (path === SANDBOX_PATHS.serviceOrders) {
        if (!orders.some((o) => o.orderId === body.orderId)) orders.push(body)
        return json(held(body, 'expired', { quote: null }))
      }
      const order = orders[0]
      if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
        return json(held(order, 'expired', { quote: null }))
      }
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }) as typeof globalThis.fetch
    const buyer = mcpAgent(dir, { fetch, pollEvery: 20 })
    const by = new Date(Date.now() + 48 * 3600_000).toISOString()

    // A field the sentence left out is named, and nothing is searched.
    const missing = await buyer.call('want', { what: 'transcript', quantity: 2 })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/^Ask your person for the latest delivery they accept/)
    expect(searches).toEqual([])

    const booked = await buyer.call('want', {
      what: 'transcript',
      quantity: 2,
      deliver_by: by,
      max_total: 150,
      seller: 'nobody named',
      asked_in_words: '2 transcripts within 2 days, at most $150',
    })
    expect(booked.isError).toBe(false)
    // The answer opens with how the agent read the want, which the model says first.
    expect(booked.text).toMatch(
      /^2 transcripts, by .+, at most \$150\.\n\nTell your person the line above first/,
    )
    expect(booked.structured.reading).toMatch(/^2 transcripts, by /)
    expect(searches[0]).toMatchObject({ category: 'service', needingApproval: true })
    // The one order goes through the order path, built at the moment the want checked it.
    expect(orders).toHaveLength(1)
    expect(readSharedOffer(orders[0]?.offer)).toEqual(listedTranscript(SELLER))
    expect(orders[0]?.quantity).toBe(2)
    expect(booked.structured).toMatchObject({
      status: 'ordered',
      chosen: { supplier: SELLER, testBusiness: false, price: 100, reserve: 50 },
      order: orders[0]?.orderId,
      orderStatus: 'expired',
    })
    expect(booked.text).toMatch(
      /from sandbox business "Test Transcripts" \(sandbox-seller\), which no check has verified/,
    )
    expect(booked.text).toMatch(/lapsed with nothing reserved\.\nIt isn't sent again/)
    expect(booked.text).not.toMatch(/card/)

    // An agent with authority is held to its person's words where its fits are read, before
    // anything is ordered. The best fit is sold by the piece, so the quantity is a count.
    const misread = await buyer.call('want', {
      what: 'transcript',
      quantity: 3,
      deliver_by: by,
      max_total: 150,
      seller: 'nobody named',
      asked_in_words: '2 transcripts within 2 days',
    })
    expect(misread.isError).toBe(true)
    expect(misread.structured).toEqual({
      status: 'restate',
      reason: 'want.quantity_unaccounted',
      nextStep: nextStepFacts('want.quantity_unaccounted'),
    })
    expect(misread.text).toContain(
      'state the count outright in asked_in_words, such as 2 transcripts',
    )
    expect(orders).toHaveLength(1)

    // Only the test seller's ping fits, and the mandate doesn't name its business.
    const asked = await buyer.call('want', {
      what: 'ping',
      quantity: 1,
      deliver_by: by,
      max_total: 5,
      seller: 'nobody named',
      asked_in_words: 'one ping, at most $5',
    })
    expect(asked.isError).toBe(false)
    expect(asked.structured).toMatchObject({
      status: 'needs_approval',
      best: {
        supplier: testPing.supplier,
        testBusiness: true,
        refusal: { code: 'mandate.supplier_not_allowed' },
        change: { kind: 'name_supplier', supplier: testPing.supplier },
      },
      changes: [{ kind: 'name_supplier', supplier: testPing.supplier }],
      request: { kind: 'change', add_suppliers: [testPing.supplier] },
    })
    expect(asked.text).toMatch(
      /^1 ping, by .+\n\nTell your person the line above .+\n\nThis agent's limits don't allow this booking, so nothing was booked\./s,
    )
    expect(asked.text).toContain('call request_change with these arguments')
    expect(asked.text).toContain('Test Seller One (test business)')
    expect(asked.text).toContain('Nothing was asked yet.')
    expect(asked.text).not.toContain('What to do next')
    expect(orders).toHaveLength(1)
  })
})

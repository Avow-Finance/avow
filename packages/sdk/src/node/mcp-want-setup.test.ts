import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dollars,
  type FirmQuoteAnswerBody,
  type FirmQuoteAsk,
  type FirmQuoteAskStanding,
  firmQuoteAskJson,
  parseOfferSearch,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  toWire,
  verifyApiRequest,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { sellFirmQuote } from '../sandbox/firm-quote-selling.js'
import { holdSale, type SellerStanding } from '../sandbox/seller-mandate.js'
import { loadAgentItem } from '../sandbox/store.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { searchAnswer } from '../test/offer-search.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { readSharedOffer } from './services.js'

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
    getCode: async () => '0x6080',
  }),
}))

const { mcpAgent } = await import('./mcp.js')

const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const BUYER = 'sandbox-zushi'

/** Tinderbrook's test H100 hour, $2 a unit with half the price charged for a no-show. */
const h100: ServiceOfferVersion = {
  supplier: TINDERBROOK,
  item: {
    name: 'Test H100 hour',
    summary:
      'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
  },
  currency: 'USD',
  unitPrice: dollars(2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 3600n,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
}

const CEILINGS = {
  capPerCommitment: '3000000000',
  capOpenReserves: '10000000000',
  lifetime: '7776000',
  dailyLimit: '5000000000',
  maxOrderValue: '3000000000',
  maxOutstanding: '10000000000',
  sellerLifetime: '7776000',
}

/**
 * Avow's testnet as far as a want with no business needs it: the test sellers, the setup ceilings,
 * one setup request and, once the agent holds authority, the directory and the order path.
 */
function avow(
  o: {
    /** The offer the test seller lists in place of the $2 hour. */
    offer?: ServiceOfferVersion
    /** The seller's signing key Avow registered, which a firm quote is signed by. */
    signingKey?: string
    /** Answers a firm quote ask signed by `buyerKey`, as the seller's agent would through Avow. */
    quote?: (ask: FirmQuoteAsk, buyerKey: string) => Promise<FirmQuoteAskStanding>
  } = {},
) {
  const quoteAsks: { ask: FirmQuoteAsk; buyerKey: string }[] = []
  const asks: Record<string, unknown>[] = []
  const orders: Record<string, unknown>[] = []
  const searches: unknown[] = []
  let request: Record<string, unknown> | null = null
  let mandate = `0x${'00'.repeat(32)}`
  let booking: unknown = null
  const account = '0x00000000000000000000000000000000000000c3'
  const now = () => Math.floor(Date.now() / 1000)
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') {
      return json({
        ...wire(deployment),
        testSellers: [
          {
            businessId: TINDERBROOK,
            name: 'Tinderbrook Compute (test business)',
            offers: [toWire(o.offer ?? h100)],
          },
        ],
      })
    }
    if (path === SANDBOX_PATHS.setupCeilings) return json(CEILINGS)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.firmQuoteAsks && o.quote) {
      const ask = firmQuoteAskJson.parse(body)
      const buyerKey = signer(path, init)
      quoteAsks.push({ ask, buyerKey })
      return json(toWire(await o.quote(ask, buyerKey)))
    }
    if (path === SANDBOX_PATHS.setupRequests) {
      asks.push(body)
      request ??= {
        id: 'ab'.repeat(16),
        kind: 'setup',
        businessId: null,
        agentKey: signer(path, init),
        terms: body.terms,
        reason: 'new_business',
        basis: { mandate: null },
        requestedAt: String(now()),
        expiresAt: String(now() + 1800),
        status: { state: 'waiting' },
      }
      return json(request)
    }
    if (request && path === SANDBOX_PATHS.setupRequest(request.id as string)) return json(request)
    if (request && path === SANDBOX_PATHS.setupBooking(request.id as string)) {
      return json({ booking })
    }
    if (path === SANDBOX_PATHS.offerSearch) {
      searches.push(body)
      const search = parseOfferSearch(body)
      if (!search.ok) throw new Error('the search parses')
      return json(searchAnswer(search.value, mandate as `0x${string}`, []))
    }
    if (path === SANDBOX_PATHS.supplier(TINDERBROOK)) {
      return json({
        businessId: TINDERBROOK,
        account,
        payee: account,
        signingKey: o.signingKey ?? account,
      })
    }
    if (path === SANDBOX_PATHS.serviceOrders) {
      // Sending the same order again, as a retry does, is still one order.
      if (!orders.some((o) => o.orderId === body.orderId)) orders.push(body)
      return json({
        ...body,
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: mandate,
        },
        requestedAt: String(now()),
        status: 'expired',
        quote: null,
      })
    }
    const order = orders[0]
    if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
      return json({
        ...order,
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: mandate,
        },
        requestedAt: String(now()),
        status: 'expired',
        quote: null,
      })
    }
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return {
    fetch,
    asks,
    quoteAsks,
    orders,
    searches,
    /** Ends the setup the background wait follows, so it stops polling. */
    end: () => {
      if (request) request = { ...request, status: { state: 'expired', at: String(now()) } }
    },
    useMandate: (hash: string) => {
      mandate = hash
    },
    /** The approval Avow serves for the setup's booking once the page signed it. */
    useBooking: (signed: unknown) => {
      booking = signed
    },
  }
}

/** The key that signed a request to Avow. */
function signer(path: string, init?: RequestInit): string {
  const checked = verifyApiRequest({
    audience: deployment.apiUrl,
    chainId: deployment.chainId,
    method: 'POST',
    path,
    body: init?.body as Uint8Array,
    authorization: new Headers(init?.headers).get('authorization'),
  })
  if (!checked.ok) throw new Error(`the request is signed: ${checked.reason}`)
  return checked.value.credentials.signer.toLowerCase()
}

/** A seller's mandate for the test H100 hour at no less than $1.80, its price open to bargaining. */
function sellerMandateFor(signingKey: string): SellerMandate {
  return {
    mandateId: `0x${'51'.repeat(32)}`,
    businessId: TINDERBROOK,
    account: '0x00000000000000000000000000000000000acc01',
    signingKey: signingKey.toLowerCase() as `0x${string}`,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: 'Test H100 hour',
        minUnitPrice: 1_800_000n,
        maxUnitsPerOrder: 200,
        maxUnitsPerDay: 1000,
      },
    ],
    maxOrderValue: dollars(3000),
    maxOutstanding: dollars(10_000),
    maxDeliveryHorizon: 7n * 86_400n,
    minLateCancellationBps: 2000,
    minNoShowBps: 5000,
    maxFreeCancelWindow: 86_400n,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: ['unitPrice'],
    approvalRule: { kind: 'never' },
    expiry: BigInt(Math.floor(Date.now() / 1000) + 30 * 86_400),
    nonce: 1n,
    replaces: null,
  }
}

/** Two days from now, as a person in Japan writes the time, with its offset. */
const by = () =>
  `${new Date(Date.now() + 48 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`

describe('a want from an agent whose person has no business', () => {
  it('proposes one setup from the want, waits for the passkey, and books through the one path once active', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const sentence = { what: 'H100 hour', quantity: 192, deliver_by: by(), max_total: 400 }

    // With no business drafted, it asks for one and sends nothing.
    // Asking is the next step, so it isn't an error.
    const unnamed = await agent.call('want', sentence)
    expect(unnamed.isError).toBe(false)
    expect(unnamed.structured).toMatchObject({ status: 'needs_business' })
    expect(unnamed.text).toMatch(/Ask your person for the business's name and its country/)
    expect(fake.asks).toEqual([])

    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    expect(fake.asks).toHaveLength(1)
    const terms = fake.asks[0]?.terms as Record<string, Record<string, unknown>>
    expect(terms.business).toEqual({ legalName: 'Zushi Labs', country: 'JP' })
    expect(terms.label).toBe('My agent')
    const reasons = (terms.reasons as Record<string, Record<string, string>>).buyer ?? {}
    expect(reasons.expiry).toMatch(/^Needed by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\)\./)
    expect(terms.seller).toBeNull()
    expect(terms.buyer).toMatchObject({
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
      capPerCommitment: '192000000',
      capOpenReserves: '192000000',
      pricePeriodLimit: null,
    })
    // The setup approves one booking, fixed now: this seller, these units, its reserve.
    const proposedBooking = terms.booking as Record<string, string>
    expect(proposedBooking).toMatchObject({
      supplier: TINDERBROOK,
      category: SERVICE_CATEGORY,
      reserve: '192000000',
    })
    expect(terms.reasons?.buyer).toMatchObject({
      capPerCommitment:
        'Booking 192 H100 hours from Tinderbrook Compute (test business) reserves $192',
    })
    expect(asked.structured).toMatchObject({
      status: 'waiting_for_approval',
      chosen: { supplier: TINDERBROOK, testBusiness: true, price: 384, reserve: 192 },
      proposed: { perCommitment: 192, atOnce: 192, categories: ['service'] },
      setup: { at: 'waiting' },
    })
    expect(asked.text).toMatch(/^Waiting for your person's approval to set up a business/)
    // What the agent reads aloud is six short sentences: what one approval grants and until when
    // in the person's own time, the one booking in their words with its total, what's held now and
    // that the key moves it once, when and how the price is paid apart from the reserve, when the
    // booking has to be approved by and that it lapses after, the link and code, and that the link
    // grants nothing.
    const relay = asked.text.split('\n\n')[1] ?? ''
    expect(relay).toMatch(
      /^One approval with a new passkey sets up "Zushi Labs" and lets this agent commit only with Tinderbrook Compute \(test business\), only for services, holding at most \$192 at once, until \w{3} \d+ \w{3}, 8:59 am \(UTC\+9\)\. Then it books 192 H100 hours for \$384 in total and holds \$192 in your lock now, and the page sets this agent's key to move that \$192 once, so it makes this one booking and no other\. The \$384 is due 7 days after the delivery deadline, by the seller's invoice, and the \$192 held comes back unless the seller charges a late cancellation or a no-show, and a test business bills nothing\. Approve it by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\), since the booking lapses after that and this agent has to ask again\. Open https:\/\/testnet\.avow\.finance\/#setup-\S+ and check it shows pairing code [A-Z0-9-]+\. The link grants nothing by itself\.$/,
    )
    expect(relay).not.toMatch(/in total, up to|spend up to|balance|a day/)
    expect(relay.length).toBeLessThan(900)
    expect(asked.text).toMatch(
      /can be approved until .+ After that, call cancel_setup and want again/,
    )
    expect(asked.text).not.toMatch(/\d{2}:\d{2}:\d{2}|\.000Z/)
    // The agent's words and the page's reasons say the same time the person needs it by.
    const needed = /Needed by (.+?)\. /.exec(reasons.expiry ?? '')?.[1] ?? 'missing'
    expect(asked.text).toContain(`your person needs it by ${needed}.`)
    expect(asked.text).toContain(
      `192 units of "Test H100 hour" from Tinderbrook Compute (test business) (${TINDERBROOK}) costs $384 and reserves $192`,
    )
    expect(asked.text).toContain('The approval moves no money by itself')
    expect(asked.text).toMatch(/call want with no arguments to book it/)
    expect(asked.text).not.toMatch(/verified/)
    // Nothing is ordered before the setup is active.
    expect(fake.orders).toEqual([])
    expect((await loadPendingWant(store))?.want.quantity).toBe(192)

    // status reads where the setup stands and books nothing.
    const waiting = await agent.call('status', {})
    expect(waiting.text).toMatch(
      /^Still waiting for your person to approve the setup for this want, 192 H100 hours, and nothing was booked\./,
    )
    // The person hears again when the booking has to be approved by.
    expect(waiting.text).toMatch(
      /send them the next three sentences as they are\.\n\nApprove it by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\), since the booking lapses after that/,
    )
    expect(fake.orders).toEqual([])
    // Waiting on status books nothing either, and keeps the want for want to book.
    const waited = await agent.call('status', { wait_seconds: 1 })
    expect(waited.text).toMatch(/^Still waiting/)
    expect(fake.orders).toEqual([])
    expect(await loadPendingWant(store)).not.toBeNull()

    // A different want while one waits is refused.
    const other = await agent.call('want', { ...sentence, quantity: 100 })
    expect(other.isError).toBe(true)
    expect(other.text).toMatch(/A setup for an earlier want/)

    // The person approves, and the agent picks up a mandate naming the seller.
    const made = await folderWithAgent(BUYER, {
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
    })
    const item = await loadAgentItem(made.store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(item.mandateHash)
    // The page signed the booking's approval, which Avow serves the agent once the setup is active.
    const approval = {
      type: 'HumanApproval',
      schemaVersion: '1',
      chainId: deployment.chainId,
      lock: LOCK,
      message: {
        mandateHash: item.mandateHash,
        commitmentId: proposedBooking.commitmentId,
        termsHash: proposedBooking.termsHash,
        supplier: TINDERBROOK,
        payee: proposedBooking.payee,
        amount: '192000000',
        nonce: BigInt(`0x${'ab'.repeat(16)}`).toString(),
        expiry: String(Math.floor(Date.now() / 1000) + 600),
      },
      signature: `0x${'00'.repeat(65)}`,
    }
    fake.useBooking(approval)
    await store.write('agent', (await made.store.read('agent')) as string)
    fake.end()

    const approved = await agent.call('status', {})
    expect(approved.text).toContain('Call want with no arguments now to book the want')
    expect(fake.orders).toEqual([])

    const booked = await agent.call('want', {})
    // This fake lets the order lapse, so the booking the person approved reads as not made.
    expect(booked.text).toMatch(/^The booking your person approved didn't go through/)
    expect(booked.text).toContain(`connected to ${BUYER} by the setup your person approved`)
    // Exactly the booking the person approved is ordered, once, with no search for another.
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(readSharedOffer(fake.orders[0]?.offer)).toEqual(h100)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposedBooking.commitmentId,
      salt: proposedBooking.salt,
    })
    expect(booked.structured).toMatchObject({
      status: 'not_booked',
      commitmentId: proposedBooking.commitmentId,
      order: fake.orders[0]?.orderId,
    })
    expect(await loadPendingWant(store)).toBeNull()
  })

  it("names the chosen item where the person's words can't say the quantity, and an ended setup is no error", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    // The person asked for "H100", and 192 units of the item are hours, so the words say units of
    // the item by its name, never 192 H100s or the search word.
    const sentence = { what: 'H100', quantity: 192, deliver_by: by(), max_total: 400 }
    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
      name: 'Ops',
    })
    const relay = asked.text.split('\n\n')[1] ?? ''
    expect(relay).toContain('lets "Ops" commit only with')
    expect(relay).toContain('Then it books 192 units of "Test H100 hour" for $384 in total')
    const waiting = await agent.call('status', {})
    expect(waiting.text).toContain('this want, 192 units of "Test H100 hour", and nothing')
    expect(waiting.text).not.toContain('"H100"')
    // The link lapses, and a server started afresh reads that the setup ended, which isn't an
    // error, and lets the kept want go.
    fake.end()
    const restarted = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const ended = await restarted.call('want', {})
    expect(ended.structured).toMatchObject({ status: 'setup_ended' })
    expect(ended.isError).toBe(false)
  })

  it('says when no test seller fits, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const none = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 300,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(none.isError).toBe(false)
    expect(none.structured).toMatchObject({ status: 'no_fit' })
    expect(none.text).toMatch(/^No test seller's offer fits 192 units/)
    expect(fake.asks).toEqual([])
    const bare = await agent.call('want', {})
    expect(bare.isError).toBe(true)
    expect(bare.text).toMatch(/^Call want with what, quantity, deliver_by and max_total/)
  })

  it('orders nothing when Avow serves no approval for the setup booking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const sentence = { what: 'H100 hour', quantity: 192, deliver_by: by(), max_total: 400 }
    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.structured).toMatchObject({ status: 'waiting_for_approval' })
    const made = await folderWithAgent(BUYER, {
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
    })
    const item = await loadAgentItem(made.store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(item.mandateHash)
    await store.write('agent', (await made.store.read('agent')) as string)
    fake.end()
    const refused = await agent.call('want', sentence)
    expect(refused.isError).toBe(true)
    expect(refused.structured).toMatchObject({ status: 'booking_unapproved' })
    expect(fake.orders).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('asks the seller for a firm quote on a bargain fit, and proposes one booking at the price its agent signed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const seller = privateKeyToAccount(generatePrivateKey())
    const mandate = sellerMandateFor(seller.address)
    const answered: FirmQuoteAnswerBody[] = []
    const fake = avow({
      offer: listed,
      signingKey: seller.address,
      quote: async (ask, buyerKey) => {
        const waiting: FirmQuoteAskStanding = {
          id: 'cd'.repeat(16),
          buyerKey: buyerKey as `0x${string}`,
          seller: TINDERBROOK,
          ask,
          expiresAt: BigInt(Math.floor(Date.now() / 1000) + 120),
          answer: { kind: 'waiting' },
        }
        const now = BigInt(Math.floor(Date.now() / 1000))
        await sellFirmQuote(
          {
            businessId: TINDERBROOK,
            published: async () => [listed],
            sellerStanding: async () =>
              ({
                state: 'in_force',
                notice: '',
                chain: { current: { hash: `0x${'5e'.repeat(32)}`, signed: { message: mandate } } },
              }) as unknown as SellerStanding,
            signing: seller,
            settlement: {
              arbiter: deployment.arbiter,
              day90SupplierShareBps: deployment.day90SupplierShareBps,
            },
            factory: { chainId: deployment.chainId, verifyingContract: deployment.factory },
            checkSale: async (standing, sale) =>
              holdSale(
                standing,
                { ...sale, signingKey: seller.address, ledger: { unitsToday: 0, outstanding: 0n } },
                now,
              ),
            answer: async (_id, body) => {
              answered.push(body)
            },
            keep: async () => {},
            now: () => now,
          },
          waiting,
          { firmQuotes: true },
        )
        const body = answered.at(-1)
        return {
          ...waiting,
          answer:
            body && 'quote' in body
              ? { kind: 'quoted', quote: body.quote }
              : { kind: 'declined', reason: body?.decline ?? 'supplier.not_authorized' },
        }
      },
    })
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const asked = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    // One ask, at $1.76 an hour, signed by the key the setup then asks with.
    expect(fake.quoteAsks).toHaveLength(1)
    expect(fake.quoteAsks[0]?.ask.unitPrice).toBe(1_760_000n)
    expect(fake.asks).toHaveLength(1)
    const terms = fake.asks[0]?.terms as Record<string, Record<string, unknown>>
    const booking = terms.booking as Record<string, Record<string, Record<string, unknown>>>
    expect(booking.quote?.signed?.message).toMatchObject({
      unitPrice: '2000000',
      quantity: 192,
      buyerKey: fake.quoteAsks[0]?.buyerKey,
    })
    expect(booking.reserve).toBe('192000000')
    expect(terms.buyer).toMatchObject({ capPerCommitment: '192000000' })
    expect(asked.structured).toMatchObject({
      firmQuote: { outcome: 'agreed', opening: 337.92, agreed: 384, reserve: 192 },
    })
    expect(asked.text).toMatch(/Send your person the next eight sentences as they are\./)
    const relay = asked.text.split('\n\n')[1] ?? ''
    expect(relay).toMatch(
      /^Tinderbrook Compute \(test business\) asked \$422\.40\. Its agent agreed \$384\. One approval with a new passkey/,
    )
    expect(relay).toContain('Then it books 192 H100 hours for $384 in total and holds $192')
    expect(asked.text).toContain(
      "The seller's agent signed a firm quote for these exact terms at $384",
    )
    expect(asked.text).not.toMatch(/verified/)
    expect(fake.orders).toEqual([])
    fake.end()
  })
})

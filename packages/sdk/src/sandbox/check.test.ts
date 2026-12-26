import {
  auctionTimes,
  dollars,
  JOB_CATEGORY,
  mandateHash,
  NO_SETUP_CEILINGS,
  offerVersionId,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from '@avow-finance/spec'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { CountUnread } from './agent-count.js'
import { sandboxMandate } from './mandate.js'
import { addCommitment, memoryStore, saveAgentItem } from './store.js'

// What the lock holds under the mandate and what the key can still move today, in base units.
const chain = vi.hoisted(() => ({ open: 0n, leftToday: 0n, periodEnd: 0n, sent: 0, toSeller: 0 }))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => chain.open,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) => {
      if (call.functionName === 'getRemainingLimitWithPeriod') {
        return [chain.leftToday, chain.periodEnd]
      }
      throw new Error(`unexpected read ${call.functionName}`)
    },
  }),
}))

const { sandboxAgent } = await import('./agent.js')
const { chooseForWant, wantChange } = await import('./want.js')

const SELLER = 'sandbox-00000000000000000000000000000000000000c3'
const STRANGER = 'sandbox-00000000000000000000000000000000000000d4'

/**
 * An agent enrolled with $500 a commitment, $1,000 held at once and $1,000 a day, for the example
 * supplier's compute unless `o` names other suppliers and categories.
 */
async function enrolled(
  o: {
    suppliers?: string[]
    categories?: string[]
    days?: bigint
    priceCap?: bigint
    period?: { amount: bigint; period: bigint }
    /** A one-time limit on the key in place of its daily limit, as a setup with a booking gives. */
    oneTime?: bigint
    /** Avow's answer to a read of the agent's mandates, no such route when left out. */
    mandates?: () => Response
    /** Commitments the agent already made, each with its price and how long ago, in seconds. */
    made?: { price: bigint; ago: bigint }[]
    /**
     * What Avow answers when it's asked what it counts, given the agent's mandate, or no such route
     * when left out, as an API from before the count answers.
     */
    count?: (mandate: `0x${string}`) => Response
  } = {},
) {
  const root = Account.fromSecp256k1(generatePrivateKey())
  const agentKey = generatePrivateKey()
  const agent = Account.fromSecp256k1(agentKey, { access: root.address })
  const message = sandboxMandate({
    businessId: 'sandbox-business',
    agentId: 'agt_test',
    account: root.address,
    agentKey: agent.accessKeyAddress,
    suppliers: o.suppliers ?? [supplier.id],
    ...(o.categories ? { categories: o.categories } : {}),
    token: TOKEN,
    capPerCommitment: dollars(500),
    capOpenReserves: dollars(1000),
    ...(o.priceCap === undefined ? {} : { priceCapPerCommitment: o.priceCap }),
    ...(o.period === undefined ? {} : { pricePeriodLimit: o.period }),
    ...(o.oneTime === undefined ? { dailyLimit: dollars(1000) } : { oneTimeLimit: o.oneTime }),
    expiry: BigInt(Math.floor(Date.now() / 1000)) + (o.days ?? 300n) * 86_400n,
  })
  const store = memoryStore()
  await saveAgentItem(store, {
    agentKey,
    business: {
      chainId: deployment.chainId,
      apiUrl: deployment.apiUrl,
      factory: deployment.factory,
      token: TOKEN,
      account: root.address,
      lock: LOCK,
      businessId: 'sandbox-business',
    },
    mandate: await signMandate(message, domain, accountSigner(root.address, root)),
    mandateHash: mandateHash(message, domain),
    keyAuthorizedIn: `0x${'ab'.repeat(32)}`,
    suppliers: [supplier],
  })
  const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
  for (const [i, c] of (o.made ?? []).entries()) {
    await addCommitment(store, {
      reference: {
        kind: 'commitment',
        chainId: deployment.chainId,
        lock: LOCK,
        commitmentId: `0x${(i + 1).toString(16).padStart(64, '0')}`,
        side: 'buyer',
        termsHash: `0x${'cc'.repeat(32)}`,
      },
      amount: dollars(100),
      supplier: supplier.id,
      mandateHash: mandateHash(message, domain),
      madeAt: nowSeconds - c.ago,
      price: c.price,
    })
  }
  // Anything sent anywhere is counted, since a check sends nothing. The agent reads its mandates
  // from Avow once when it starts, which this API answers it has no route for, so the agent keeps
  // the one it was enrolled with.
  const fetch = (async (input: string | URL | Request) => {
    if (String(input).endsWith(SANDBOX_PATHS.agentMandates)) {
      return o.mandates?.() ?? NO_ROUTE()
    }
    if (String(input).endsWith(SANDBOX_PATHS.agentCount)) {
      return o.count?.(mandateHash(message, domain)) ?? NO_ROUTE()
    }
    // Avow publishes the seller's profile, and has none for a business it doesn't know.
    if (String(input).endsWith(SANDBOX_PATHS.supplier(SELLER))) {
      chain.toSeller++
      const account = '0x00000000000000000000000000000000000000c3'
      return Response.json({ businessId: SELLER, account, payee: account, signingKey: account })
    }
    if (String(input).endsWith(SANDBOX_PATHS.supplier(STRANGER))) {
      return Response.json({ error: { reason: 'supplier.unknown' } }, { status: 404 })
    }
    chain.sent++
    return new Response('{}', { status: 500 })
  }) as typeof globalThis.fetch
  return sandboxAgent({ store, deployment, session: null, fetch, log: () => {} })
}

/** What Avow answers for a route a deployment doesn't serve. */
const NO_ROUTE = () =>
  Response.json({ error: { reason: 'request.invalid', message: 'No such route' } }, { status: 404 })

const booking = (reserve: number, s = supplier.id) => ({
  supplier: s,
  resource: { gpu: 'H100', count: 8, hours: 1 },
  reserve,
})

beforeEach(() => {
  chain.open = 0n
  chain.leftToday = dollars(1000)
  chain.periodEnd = 0n
  chain.sent = 0
  chain.toSeller = 0
})

/** What Avow answers an agent whose key the business revoked. */
const REVOKED = () =>
  Response.json(
    { error: { reason: 'agent.revoked', message: "The agent's key is revoked" } },
    { status: 403 },
  )

describe('an agent its business stopped', () => {
  it.each([
    ['a read of its mandates', { mandates: REVOKED }],
    // Its mandates are kept for half a minute, so the count can be the first to hear of it.
    ['a read of its count', { count: REVOKED }],
  ])('is refused as revoked, never as Avow being away, when %s says so', async (_, says) => {
    const agent = await enrolled({ ...says, suppliers: [SELLER, supplier.id] })
    const refused = { passes: false, code: 'agent.revoked', layer: 'avow' }
    expect(await agent.check(booking(100))).toMatchObject(refused)
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 1 })).toMatchObject(refused)
    expect(chain.sent).toBe(0)
  })

  it('still reads as unavailable when Avow is only away', async () => {
    const away = () =>
      Response.json({ error: { reason: 'request.invalid', message: 'No' } }, { status: 400 })
    const agent = await enrolled({ mandates: away })
    expect(await agent.check(booking(100))).toMatchObject({ code: 'service.unavailable' })
  })
})

describe("checking a booking before it's made", () => {
  it('passes a booking inside every limit, with the amounts behind it, and sends nothing', async () => {
    chain.open = dollars(200)
    chain.leftToday = dollars(800)
    const agent = await enrolled()
    expect(await agent.check(booking(300))).toEqual({
      passes: true,
      needsAdministrator: false,
      amounts: {
        needed: dollars(300),
        left: dollars(800),
        authority: dollars(1000),
        capPerCommitment: dollars(500),
        price: dollars(24),
        priceCapPerCommitment: null,
        pricePeriodLimit: null,
        dailyLimit: dollars(1000),
        dailyLeft: dollars(800),
      },
    })
    expect(chain.sent).toBe(0)
  })

  it('holds a booking to the limit over a period, counting what it made within the window', async () => {
    const DAY = 86_400n
    const period = { amount: dollars(100), period: 7n * DAY }
    // $70 made two days ago counts, $500 made eight days ago doesn't, and this booking is $24.
    const made = [
      { price: dollars(70), ago: 2n * DAY },
      { price: dollars(500), ago: 8n * DAY },
    ]
    const fits = await enrolled({ period, made })
    expect(fits.pricePeriodLimit).toEqual({ limit: 100, periodSeconds: 7n * DAY })
    expect(await fits.committedInPeriod()).toBe(70)
    expect(await fits.check(booking(300))).toMatchObject({
      passes: true,
      amounts: {
        pricePeriodLimit: { limit: dollars(100), period: 7n * DAY, committed: dollars(70) },
      },
    })
    const full = await enrolled({ period, made: [{ price: dollars(77), ago: DAY }] })
    const refused = await full.check(booking(300))
    expect(refused).toMatchObject({
      passes: false,
      code: 'mandate.over_price_period_limit',
      layer: 'sdk',
    })
    // The $77 commitment made a day ago leaves the 7-day window six days from now.
    const sixDays = BigInt(Math.floor(Date.now() / 1000)) + 6n * DAY
    const at = refused.passes ? null : (refused.resumesAt ?? null)
    expect(at).not.toBeNull()
    expect(Number((at ?? 0n) - sixDays)).toBeGreaterThanOrEqual(-5)
    expect(Number((at ?? 0n) - sixDays)).toBeLessThanOrEqual(5)
    expect((await enrolled()).pricePeriodLimit).toBeNull()
    expect(chain.sent).toBe(0)
  })

  it('holds a booking to the price limit, which only the SDK and Avow read', async () => {
    // Eight H100s for an hour at the example supplier's rate come to $24.
    const agent = await enrolled({ priceCap: dollars(23) })
    expect(agent.priceCapPerCommitment).toBe(23)
    expect(await agent.check(booking(300))).toMatchObject({
      passes: false,
      code: 'mandate.over_price_limit',
      layer: 'sdk',
      amounts: { price: dollars(24), priceCapPerCommitment: dollars(23) },
    })
    const roomy = await enrolled({ priceCap: dollars(24) })
    expect(await roomy.check(booking(300))).toMatchObject({ passes: true })
    expect((await enrolled()).priceCapPerCommitment).toBeNull()
    expect(chain.sent).toBe(0)
  })

  it('names the layer that would refuse each limit', async () => {
    const agent = await enrolled()
    // The SDK refuses a supplier the mandate doesn't name, and a reserve over the per-commitment cap.
    expect(await agent.check(booking(100, 'someone-else'))).toMatchObject({
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
    })
    expect(await agent.check(booking(600))).toMatchObject({
      passes: false,
      code: 'mandate.over_commitment_cap',
      layer: 'sdk',
    })
    // Avow refuses what would take the lock's open reserves past the cap.
    chain.open = dollars(700)
    expect(await agent.check(booking(400))).toMatchObject({
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
      amounts: { left: dollars(300) },
    })
    // With nothing in the agent's folder, no release date says when enough comes back.
    expect(await agent.check(booking(400))).toMatchObject({ resumesAt: null })
    // The keychain refuses what the key can't move today, and says when its day starts again.
    chain.open = 0n
    chain.leftToday = dollars(250)
    chain.periodEnd = BigInt(Math.floor(Date.now() / 1000)) + 3_600n
    expect(await agent.check(booking(300))).toMatchObject({
      passes: false,
      code: 'keychain.over_daily_limit',
      layer: 'keychain',
      amounts: { dailyLeft: dollars(250) },
      resumesAt: chain.periodEnd,
    })
    // A period end already past names no time.
    chain.periodEnd = 1n
    expect(await agent.check(booking(300))).toMatchObject({ resumesAt: null })
    // Nor does one after the mandate ends, since the mandate refuses every booking from then.
    chain.periodEnd = BigInt(Math.floor(Date.now() / 1000)) + 400n * 86_400n
    expect(await agent.check(booking(300))).toMatchObject({ resumesAt: null })
    expect(chain.sent).toBe(0)
  })

  it("refuses every booking once the key's one-time limit is spent", async () => {
    // A $300 one-time limit, all of it moved by the one booking it was set for.
    const agent = await enrolled({ oneTime: dollars(300) })
    expect(agent.dailyLimit).toBeNull()
    chain.leftToday = 0n
    const refused = await agent.check(booking(300))
    expect(refused).toMatchObject({
      passes: false,
      code: 'keychain.over_one_time_limit',
      layer: 'keychain',
      amounts: { dailyLimit: null, dailyLeft: null },
    })
    // The mandate's caps would take it, so only the keychain's limit refuses.
    expect(refused.amounts.left).toBe(dollars(1000))
    expect(await agent.check(booking(1))).toMatchObject({
      passes: false,
      code: 'keychain.over_one_time_limit',
    })
    expect(chain.sent).toBe(0)
  })

  it("passes a booking within what's left of a one-time limit, and refuses one over it", async () => {
    const agent = await enrolled({ oneTime: dollars(300) })
    chain.leftToday = dollars(120)
    expect(await agent.check(booking(120))).toMatchObject({ passes: true })
    expect(await agent.check(booking(121))).toMatchObject({
      passes: false,
      code: 'keychain.over_one_time_limit',
      layer: 'keychain',
    })
    expect(chain.sent).toBe(0)
  })
})

const HOUR = 3600n

/** Transcription at $50 a unit. Not taking delivery can cost half the price, the larger charge. */
const transcripts = (from = SELLER): ServiceOfferVersion => ({
  supplier: from,
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
})

/** A buyer whose mandate names the seller and the categories an order between businesses needs. */
const buyer = (
  o: {
    suppliers?: string[]
    categories?: string[]
    days?: bigint
    priceCap?: bigint
    oneTime?: bigint
  } = {},
) =>
  enrolled({
    suppliers: [SELLER, STRANGER, 'sandbox-business'],
    categories: ['compute', JOB_CATEGORY, SERVICE_CATEGORY],
    ...o,
  })

describe("checking a service order before it's sent", () => {
  it('passes an order inside every limit, with the price and the reserve, and orders nothing', async () => {
    chain.open = dollars(200)
    const agent = await buyer()
    // Four units cost $200, and reserve half of that.
    const builtAt = BigInt(Math.floor(Date.now() / 1000))
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 4, builtAt })).toEqual({
      passes: true,
      price: dollars(200),
      // The terms it checked, built when asked, which a card shows the person.
      terms: serviceOfferTerms(transcripts(), 4, builtAt, {
        arbiter: deployment.arbiter,
        day90SupplierShareBps: deployment.day90SupplierShareBps,
      }),
      amounts: {
        needed: dollars(100),
        left: dollars(800),
        authority: dollars(1000),
        capPerCommitment: dollars(500),
        price: dollars(200),
        priceCapPerCommitment: null,
        pricePeriodLimit: null,
        dailyLimit: dollars(1000),
        dailyLeft: dollars(1000),
      },
      // The limits of the mandate it checked under, as the mandate states them.
      authorized: {
        perCommitment: dollars(500),
        atOnce: dollars(1000),
        suppliers: [SELLER, STRANGER, 'sandbox-business'],
        until: expect.any(BigInt),
      },
    })
    // It asked Avow whether it knows the seller, and nothing else left the machine.
    expect(chain.toSeller).toBe(1)
    expect(chain.sent).toBe(0)
  })

  it('reads limits only a signed mandate raises as though they were signed, and signs nothing', async () => {
    const agent = await buyer({ priceCap: dollars(150) })
    const order = { offer: transcripts(), quantity: 4 }
    chain.leftToday = 0n
    const price = { priceCapPerCommitment: dollars(200) }
    expect(await agent.checkOrder({ ...order, assumeSigned: price })).toMatchObject({
      passes: false,
      code: 'keychain.over_daily_limit',
    })
    // The administrator sets a higher daily limit on the chain with the mandate, so what the key
    // has left today under the old one no longer counts.
    const both = { ...price, dailyLimit: dollars(2000) }
    expect(await agent.checkOrder({ ...order, assumeSigned: both })).toMatchObject({
      passes: true,
    })
    expect(
      await agent.checkOrder({ ...order, assumeSigned: { ...both, expiry: 1n } }),
    ).toMatchObject({
      passes: false,
      code: 'mandate.expired',
    })
    // The next check reads the mandate the agent holds.
    expect(await agent.checkOrder(order)).toMatchObject({ code: 'mandate.over_price_limit' })
    expect(chain.sent).toBe(0)
  })

  it("refuses an order whose price is over the mandate's price limit", async () => {
    const agent = await buyer({ priceCap: dollars(150) })
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 4 })).toMatchObject({
      passes: false,
      code: 'mandate.over_price_limit',
      layer: 'sdk',
      price: dollars(200),
    })
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 3 })).toMatchObject({
      passes: true,
    })
  })

  it("refuses an offer that can't be priced in that quantity, before anything is read", async () => {
    const agent = await buyer()
    for (const order of [
      { offer: transcripts(), quantity: 11 },
      { offer: transcripts(), quantity: 0 },
      { offer: { ...transcripts(), unitPrice: 0n }, quantity: 1 },
    ]) {
      expect(await agent.checkOrder(order)).toEqual({
        passes: false,
        code: 'terms.template_invalid',
        layer: 'sdk',
        price: null,
        amounts: null,
        terms: null,
      })
    }
    expect(chain.sent).toBe(0)
  })

  it("refuses a seller the mandate doesn't name, and a mandate that names no services", async () => {
    const named = await buyer({ suppliers: [supplier.id] })
    expect(await named.checkOrder({ offer: transcripts(), quantity: 1 })).toMatchObject({
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
      price: dollars(50),
    })
    const computeOnly = await buyer({ categories: ['compute'] })
    expect(await computeOnly.checkOrder({ offer: transcripts(), quantity: 1 })).toMatchObject({
      passes: false,
      code: 'mandate.category_not_allowed',
      layer: 'sdk',
    })
  })

  it("refuses a seller Avow doesn't know, and an order a business sends itself", async () => {
    const agent = await buyer()
    expect(await agent.checkOrder({ offer: transcripts(STRANGER), quantity: 1 })).toMatchObject({
      passes: false,
      code: 'supplier.unknown',
      layer: 'avow',
    })
    const own = transcripts('sandbox-business')
    expect(await agent.checkOrder({ offer: own, quantity: 1 })).toMatchObject({
      passes: false,
      code: 'order.supplier_mismatch',
      layer: 'avow',
    })
  })

  it('counts the reserve against each limit, and never the price', async () => {
    const agent = await buyer()
    // Ten units cost $500 and reserve $250, inside a $500 cap on one commitment.
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 10 })).toMatchObject({
      passes: true,
      price: dollars(500),
      amounts: { needed: dollars(250) },
    })
    // A dearer service's reserve passes the cap on one commitment.
    const dear = { ...transcripts(), unitPrice: dollars(200) }
    expect(await agent.checkOrder({ offer: dear, quantity: 10 })).toMatchObject({
      passes: false,
      code: 'mandate.over_commitment_cap',
      layer: 'sdk',
      price: dollars(2000),
      amounts: { needed: dollars(1000) },
    })
    // What the lock already holds leaves too little.
    chain.open = dollars(900)
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 10 })).toMatchObject({
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
      amounts: { left: dollars(100) },
    })
    // The keychain refuses what the key can't move today.
    chain.open = 0n
    chain.leftToday = dollars(200)
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 10 })).toMatchObject({
      passes: false,
      code: 'keychain.over_daily_limit',
      layer: 'keychain',
    })
  })

  it("refuses when the mandate ends before the commitment's window does", async () => {
    // A transcript is delivered a day after it's ordered, and its window ends after that.
    const agent = await buyer({ days: 1n })
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 1 })).toMatchObject({
      passes: false,
      code: 'mandate.ends_before_window',
      layer: 'sdk',
    })
  })
})

describe("checking a bid on an offer auction before it's signed", () => {
  /** An auction of four transcripts from the seller, with a bid at `unitPrice` signed by `agent`. */
  const bidOn = (
    agent: { mandate: { message: { agentKey: string } } },
    unitPrice: bigint,
    from = SELLER,
  ) => {
    const base = transcripts(from)
    const now = BigInt(Math.floor(Date.now() / 1000))
    const notice = {
      notice: `0x${'01'.repeat(32)}` as const,
      seller: from,
      signingKey: '0x00000000000000000000000000000000000000c3' as const,
      base: offerVersionId(base),
      units: 4,
      floor: dollars(30),
      ...auctionTimes(now),
    }
    const posted = { kind: 'auction' as const, notice, base }
    const bid = {
      type: 'SealedBid' as const,
      schemaVersion: '1',
      chainId: deployment.chainId,
      lock: LOCK,
      message: {
        noticeHash: `0x${'02'.repeat(32)}` as const,
        bidder: 'sandbox-business',
        signer: agent.mandate.message.agentKey.toLowerCase() as `0x${string}`,
        offer: null,
        unitPrice,
        salt: `0x${'03'.repeat(32)}` as const,
        expiry: notice.horizon,
      },
      signature: '0x' as const,
    }
    return {
      posted,
      bid: { bid, offer: null, receivedAt: now },
      settlement: {
        arbiter: deployment.arbiter,
        day90SupplierShareBps: deployment.day90SupplierShareBps,
      },
    }
  }

  it("passes a bid inside every limit by the spec's bid check, and sends nothing", async () => {
    const agent = await buyer()
    expect(await agent.checkBid(bidOn(agent, dollars(40)))).toEqual({ passes: true })
    expect(chain.sent).toBe(0)
  })

  it("refuses a bid whose total is over the mandate's price limit, or whose seller Avow doesn't know", async () => {
    const agent = await buyer({ priceCap: dollars(150) })
    expect(await agent.checkBid(bidOn(agent, dollars(40)))).toEqual({
      passes: false,
      code: 'mandate.over_price_limit',
      layer: 'sdk',
    })
    expect(await agent.checkBid(bidOn(agent, dollars(35)))).toEqual({ passes: true })
    expect(await agent.checkBid(bidOn(agent, dollars(35), STRANGER))).toEqual({
      passes: false,
      code: 'supplier.unknown',
      layer: 'avow',
    })
  })

  it("refuses a bid on an auction whose seller the mandate doesn't name, by the spec's bid check, and sends nothing", async () => {
    const agent = await buyer({ suppliers: [STRANGER] })
    expect(await agent.checkBid(bidOn(agent, dollars(40)))).toEqual({
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
    })
    const anyone = await buyer({ suppliers: [], categories: [SERVICE_CATEGORY] })
    expect(await anyone.checkBid(bidOn(anyone, dollars(40)))).toMatchObject({
      passes: false,
      code: 'mandate.supplier_not_allowed',
    })
    expect(chain.sent).toBe(0)
  })

  it('refuses a bid while the lock already holds the most the mandate lets it hold at once', async () => {
    chain.open = dollars(950)
    const agent = await buyer()
    expect(await agent.checkBid(bidOn(agent, dollars(40)))).toEqual({
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
    })
  })
})

describe('a one-time limit the key spent', () => {
  /** A want for two transcripts, which the seller lists at $100 with a $50 reserve. */
  const wanted = () => ({
    what: 'transcript',
    quantity: 2,
    deliverBy: BigInt(Math.floor(Date.now() / 1000)) + 48n * HOUR,
    maxTotal: dollars(150),
  })
  /** What `want` reads, with the test sellers listing transcripts and the agent's own check. */
  const wantDeps = (agent: Awaited<ReturnType<typeof buyer>>) => ({
    clock: () => BigInt(Math.floor(Date.now() / 1000)),
    search: async () => ({
      ok: false as const,
      reason: 'offer.listing_unavailable' as const,
      notice: 'none',
    }),
    testSellers: async () => ({
      listed: true,
      sellers: [{ businessId: SELLER, name: 'Test Transcripts', offers: [transcripts()] }],
    }),
    check: agent.checkOrder,
    mandate: async () => agent.mandate.message,
    ceilings: async () => NO_SETUP_CEILINGS,
    agentKey: async () => agent.mandate.message.agentKey,
    bargainSecret: async () => `0x${'5e'.repeat(32)}` as const,
  })

  it('refuses an order, and want answers refused with no change to ask for', async () => {
    const agent = await buyer({ oneTime: dollars(300) })
    chain.leftToday = 0n
    expect(await agent.checkOrder({ offer: transcripts(), quantity: 2 })).toMatchObject({
      passes: false,
      code: 'keychain.over_one_time_limit',
      layer: 'keychain',
    })
    // No change to the mandate refills the keychain's limit, so even a wider mandate is refused.
    expect(
      await agent.checkOrder({
        offer: transcripts(),
        quantity: 2,
        assume: {
          capOpenReserves: { from: dollars(1000), to: dollars(5000) },
          reasons: { capOpenReserves: 'Room for more orders' },
        },
      }),
    ).toMatchObject({ passes: false, code: 'keychain.over_one_time_limit' })
    const choice = await chooseForWant(wantDeps(agent), wanted())
    expect(choice).toMatchObject({
      kind: 'refused',
      best: { refusal: { code: 'keychain.over_one_time_limit', layer: 'keychain' }, change: null },
      blocked: null,
    })
    expect(chain.sent).toBe(0)
  })

  it("books within what's left of it, and refuses past it", async () => {
    const agent = await buyer({ oneTime: dollars(300) })
    chain.leftToday = dollars(50)
    expect(await chooseForWant(wantDeps(agent), wanted())).toMatchObject({ kind: 'book' })
    chain.leftToday = dollars(49)
    expect(await chooseForWant(wantDeps(agent), wanted())).toMatchObject({
      kind: 'refused',
      best: { refusal: { code: 'keychain.over_one_time_limit' }, change: null },
    })
    expect(chain.sent).toBe(0)
  })
})

describe("Avow's count toward the agent's limits", () => {
  const week = { amount: dollars(300), period: 7n * 86_400n }
  /** Avow's answer, with what it counts within the week and approved within the day. */
  const counts =
    (committed: number, approvedToday: number) =>
    (mandate: `0x${string}`): Response =>
      Response.json({
        mandateHash: mandate,
        committedInPeriod: dollars(committed).toString(),
        approvedWithin: [{ period: '86400', units: dollars(approvedToday).toString() }],
      })
  beforeEach(() => {
    chain.open = 0n
    chain.leftToday = dollars(1000)
    chain.periodEnd = 0n
  })

  it('refuses a booking Avow would refuse, though the folder kept no commitment', async () => {
    const agent = await enrolled({ period: week, count: counts(300, 0) })
    expect(await agent.check(booking(100))).toMatchObject({
      passes: false,
      code: 'mandate.over_price_period_limit',
      amounts: { pricePeriodLimit: { committed: dollars(300) } },
      // The folder can't say when what only Avow counted leaves the week.
      resumesAt: null,
    })
    expect(await agent.committedInPeriod()).toBe(300)
    expect(await agent.counted()).toEqual({
      by: 'avow',
      committedInPeriod: 300,
      dailyLeft: 1000,
      oneTimeLeft: null,
    })
  })

  it('gives every figure from one read, and none from a count that fails next', async () => {
    for (const failed of [
      () => Response.json({ error: { reason: 'request.invalid', message: 'No' } }, { status: 400 }),
      // A 404 for anything but the route itself is a failed read, and no older deployment.
      () => Response.json({ error: { reason: 'sandbox.unknown', message: 'No' } }, { status: 404 }),
    ]) {
      let reads = 0
      const agent = await enrolled({
        period: week,
        made: [{ price: dollars(100), ago: 60n }],
        count: (mandate) => {
          reads += 1
          return reads === 1 ? counts(300, 950)(mandate) : failed()
        },
      })
      expect(await agent.counted()).toEqual({
        by: 'avow',
        committedInPeriod: 300,
        dailyLeft: 50,
        oneTimeLeft: null,
      })
      expect(reads).toBe(1)
      // The folder knows of $100 and the keychain of nothing, so neither stands in.
      expect(await agent.counted()).toEqual({ by: 'unread' })
      await expect(agent.dailyLeft()).rejects.toBeInstanceOf(CountUnread)
      await expect(agent.oneTimeLeft()).rejects.toBeInstanceOf(CountUnread)
      await expect(agent.committedInPeriod()).rejects.toBeInstanceOf(CountUnread)
      expect(await agent.check(booking(100))).toMatchObject({
        passes: false,
        code: 'service.unavailable',
      })
    }
  })

  it("counts a reserve on its way against a one-time limit, which the keychain hasn't seen move", async () => {
    chain.leftToday = dollars(300)
    const agent = await enrolled({
      oneTime: dollars(300),
      count: (mandate) =>
        Response.json({
          mandateHash: mandate,
          committedInPeriod: 'not_counted',
          approvedWithin: [{ period: '0', units: dollars(300).toString() }],
        }),
    })
    expect(await agent.oneTimeLeft()).toBe(0)
    expect(await agent.counted()).toMatchObject({ by: 'avow', dailyLeft: null, oneTimeLeft: 0 })
    const refused = await agent.check(booking(100))
    expect(refused).toMatchObject({ passes: false, code: 'mandate.over_payment_limit' })
    // The limit covers the booking, so raising it is no way on.
    const { code, layer, amounts } = refused as Extract<typeof refused, { passes: false }>
    expect(wantChange({ code, layer, amounts }, supplier.id, null)).toBeNull()
  })

  it('passes a booking Avow would take, though the folder still counts one its seller never accepted', async () => {
    const made = [{ price: dollars(300), ago: 60n }]
    expect(
      await (await enrolled({ period: week, made, count: counts(0, 0) })).check(booking(100)),
    ).toMatchObject({ passes: true })
    // Where Avow serves no count, the folder's stands in and says so.
    const older = await enrolled({ period: week, made })
    expect(await older.check(booking(100))).toMatchObject({
      passes: false,
      code: 'mandate.over_price_period_limit',
    })
    expect(await older.counted()).toMatchObject({ by: 'folder', committedInPeriod: 300 })
  })

  it("refuses a reserve past what Avow approves in a day, though the keychain hasn't seen it move", async () => {
    const agent = await enrolled({ count: counts(0, 950) })
    const refused = await agent.check(booking(100))
    expect(refused).toMatchObject({
      passes: false,
      code: 'mandate.over_payment_limit',
      layer: 'avow',
      amounts: { dailyLeft: dollars(50) },
    })
    expect(await agent.dailyLeft()).toBe(50)
    expect(await agent.check(booking(50))).toMatchObject({ passes: true })
  })

  it("promises nothing while Avow's count can't be read or was made under another mandate", async () => {
    const failing = await enrolled({
      period: week,
      count: () => Response.json({ error: { reason: 'request.invalid' } }, { status: 400 }),
    })
    const unavailable = { passes: false, code: 'service.unavailable', layer: 'avow' }
    expect(await failing.check(booking(100))).toMatchObject(unavailable)
    const replaced = await enrolled({
      period: week,
      count: () => counts(0, 0)(`0x${'ee'.repeat(32)}`),
    })
    expect(await replaced.check(booking(100))).toMatchObject(unavailable)
  })
})

import {
  chainedJobTerms,
  digestOf,
  dollars,
  encodeApiBody,
  jobOfferTerms,
  type NegotiationMove,
  offerIdOf,
  openingProposal,
  parseApprovalAsk,
  parseServiceQuote,
  parseThreadOrder,
  proposalTerms,
  proposedVersion,
  SALE_APPROVAL_LASTS,
  SANDBOX_PATHS,
  SERVICE_ACCEPT_WITHIN,
  SERVICE_CATEGORY,
  SERVICE_ORDER_CLOCK_SKEW,
  type SellerMandate,
  type ServiceOfferVersion,
  type ServiceQuote,
  type Signed,
  type SignedMove,
  saleContentOf,
  sellerKeyRevocationTypedData,
  sellerMandateHash,
  sellerMandateTermsOf,
  sellerMandateTypedData,
  sellerMandateVersion,
  serviceOfferTerms,
  supplierDeclineReason,
  type ThreadOrder,
  termsAgreementTypedData,
  termsAgreementVersion,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256, recoverAddress, stringToHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json } from '../test/agent-folder.js'
import { deployment, domain, LOCK } from '../test/sandbox-business.js'
import type { ServiceSellStep } from './services.js'

// Tempo's verifier is asked whether the business account signed a digest, which for a secp256k1
// root key is whether the signature recovers to the account.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck:
    () =>
    async ({ signer, digest, signature }: { signer: Address; digest: Hex; signature: Hex }) =>
      (await recoverAddress({ hash: digest, signature })).toLowerCase() === signer.toLowerCase(),
}))
// Accepting on the buyer's lock is the chain's part, which these tests stand in for and count.
const accepted = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../job/accept.js', async (original) => ({
  ...(await original<typeof import('../job/accept.js')>()),
  acceptJob: async () => {
    accepted.calls += 1
    return { ok: true, sent: null }
  },
}))
vi.mock('./fees.js', async (original) => ({
  ...(await original<typeof import('./fees.js')>()),
  fundFees: async () => {},
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))

const { sandboxServices } = await import('./services.js')
const {
  holdToNamedMandate,
  NAMED_MANDATE_CHANGED,
  SELLER_MANDATE_MISSING,
  SELLER_MANDATES_OFF,
  SellerMandateRefusal,
} = await import('./seller-mandate.js')
const { readSellerStanding, SELLER_STANDING_RETRY_FOR } = await import('./seller-mandate-read.js')
const { SALE_ASKS_UNTAKEN, SELLER_MANDATE_ASKS_UNTAKEN, SellAskWaiting } = await import(
  './services.js'
)
const { holdInTurn } = await import('./seller-sales.js')
const { write } = await import('./store.js')
const { readReplaced, REPLACED_KEPT_FOR } = await import('./published-offers.js')

/** A 32-byte id made from a word. */
const id = (word: string): Hex => keccak256(stringToHex(word))

const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const HOUR = 3600n

/** Transcription by the hour of audio, at $50 a unit, as its supplier writes it. */
const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 4,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
} as const

/** A selling agent's folder, with the root key of its business and its own signing key. */
async function seller() {
  const { store, root } = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const kept = JSON.parse((await store.read('supplier')) ?? '{}') as {
    profile: { signingKey: Address }
  }
  return { store, root, signingKey: kept.profile.signingKey }
}

/** A seller's mandate for services at $40 or more a unit, up to 4 a booking and 10 a day. */
const mandateFor = (account: Address, signingKey: Address, change: Partial<SellerMandate> = {}) =>
  ({
    mandateId: id('seller-mandate-1'),
    businessId: SELLER,
    account: account.toLowerCase() as Address,
    signingKey: signingKey.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: 'service',
        item: null,
        minUnitPrice: dollars(40),
        maxUnitsPerOrder: 4,
        maxUnitsPerDay: 10,
      },
    ],
    maxOrderValue: dollars(500),
    maxOutstanding: dollars(2000),
    maxDeliveryHorizon: 7n * 86_400n,
    minLateCancellationBps: 2000,
    minNoShowBps: 5000,
    maxFreeCancelWindow: 86_400n,
    buyers: [],
    excludedBuyers: ['sandbox-blocked'],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: [],
    approvalRule: { kind: 'never' },
    expiry: 1_900_000_000n,
    nonce: 1n,
    replaces: null,
    ...change,
  }) as SellerMandate

type Root = Awaited<ReturnType<typeof seller>>['root']
const envelope = <T>(
  type: Signed<T>['type'],
  message: T,
  signature: Hex,
  schemaVersion = '1',
): Signed<T> =>
  ({
    type,
    schemaVersion,
    chainId: deployment.chainId,
    lock: LOCK.toLowerCase(),
    message,
    signature,
  }) as Signed<T>
const signed = async (m: SellerMandate, by: Root) =>
  envelope(
    'SellerMandate',
    m,
    await by.sign({ hash: digestOf(sellerMandateTypedData(m, domain)) }),
    sellerMandateVersion(m),
  )

/**
 * Avow's API as far as a test needs it: the deployment, the seller's mandates it serves, and an
 * answer to everything else a seller sends, which records what was sent.
 */
function avow(
  mandates: (() => Promise<unknown>) | null,
  respond?: (init?: RequestInit) => Promise<Response>,
  others?: (path: string, body: Record<string, unknown>) => Response | null,
) {
  const posted: { path: string; body: Record<string, unknown>; raw: string }[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(JSON.parse(JSON.stringify(toWire(deployment))))
    const raw = init?.body ? new TextDecoder().decode(init.body as Uint8Array) : ''
    const body = raw ? JSON.parse(raw) : {}
    posted.push({ path, body, raw })
    if (path === SANDBOX_PATHS.sellerMandates) {
      if (respond) return respond(init)
      return mandates
        ? json(await mandates())
        : json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    return (
      others?.(path, body) ??
      json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    )
  }) as typeof globalThis.fetch
  return { fetch, posted }
}

/** An order for units of an offer, as the mailbox hands it to the seller. */
const orderFor = (version: ServiceOfferVersion, quantity: number, buyer = BUYER) => {
  const builtAt = BigInt(Math.floor(Date.now() / 1000))
  return {
    orderId: id(`order-${quantity}-${buyer}`).slice(2, 34),
    commitmentId: id(`commitment-${quantity}-${buyer}`),
    offer: version,
    quantity,
    builtAt,
    expiry: builtAt + 600n,
    buyer: {
      businessId: buyer,
      account: LOCK,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: `0x${'cd'.repeat(32)}` as Hex,
    },
    requestedAt: builtAt,
    status: 'requested',
  } as const
}

const quoted = (posted: { path: string; body: Record<string, unknown> }[], orderId: string) =>
  parseServiceQuote(posted.find((p) => p.path === SANDBOX_PATHS.serviceQuote(orderId))?.body)

/** The reason the seller declined an order with, as it reached the mailbox, or null for none. */
const declinedWith = (posted: { path: string; body: Record<string, unknown> }[], orderId: string) =>
  (posted.find((p) => p.path === SANDBOX_PATHS.serviceDecline(orderId))?.body.reason as string) ??
  null

/**
 * Sells one order and answers with the last step it reported. The quote this fake mailbox has no
 * route for still fails, and the declines each test checks are read from what was posted.
 */
async function lastStep(
  services: Awaited<ReturnType<typeof sandboxServices>>,
  order: Parameters<Awaited<ReturnType<typeof sandboxServices>>['sell']>[0],
) {
  const steps: ServiceSellStep[] = []
  await services.sell(order, (step) => steps.push(step)).catch(() => {})
  return steps.at(-1) ?? null
}

describe('a selling agent where Avow holds no seller’s mandates', () => {
  it('says plainly that the deployment holds none and Avow holds it to no limit, and sells as before', async () => {
    const { store } = await seller()
    const { fetch, posted } = avow(null)
    const services = await sandboxServices({ store, fetch })
    const standing = await services.sellerStanding()
    expect(standing).toEqual({ state: 'off', notice: SELLER_MANDATES_OFF })
    expect(SELLER_MANDATES_OFF).toMatch(/holds no seller's mandates on this deployment/)
    expect(SELLER_MANDATES_OFF).toMatch(/holds this agent to no seller's limit/)
    expect(SELLER_MANDATES_OFF).toMatch(/sells as it did before/)
    // Where the route is absent, nothing says Avow enforces a seller's authority.
    expect(SELLER_MANDATES_OFF).not.toMatch(/Avow (enforces|checks)/)
    // An offer no mandate would allow, at $1 a unit, is published as it was before.
    const { version, standing: said } = await services.publish({ ...draft, unitPrice: dollars(1) })
    expect(said).toEqual(standing)
    const steps: unknown[] = []
    const order = orderFor(version, 4)
    await services.sell(order, (s) => steps.push(s)).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    // With no mandate in force the agreement names none, and signs at version 1 as before.
    expect(quote.agreement).not.toHaveProperty('sellerMandate')
    expect(termsAgreementVersion(quote.agreement)).toBe('1')
    // The read is signed by the agent's signing key, under its business's lock.
    expect(posted.some((p) => p.path === SANDBOX_PATHS.sellerMandates)).toBe(true)
  })

  it('asks nothing of a buyer-only agent, which has no signing key to sell with', async () => {
    const { store } = await folderWithAgent(BUYER, {
      suppliers: [SELLER],
      categories: [SERVICE_CATEGORY],
    })
    const { fetch, posted } = avow(null)
    const services = await sandboxServices({ store, fetch })
    expect((await services.publish(draft)).standing).toBeNull()
    expect(services.signingKey).toBeNull()
    expect(posted.some((p) => p.path === SANDBOX_PATHS.sellerMandates)).toBe(false)
  })

  it('gives the address of the signing key it sells with, which a mandate it asks for names', async () => {
    const { store, signingKey } = await seller()
    const services = await sandboxServices({ store, fetch: avow(null).fetch })
    expect(services.signingKey?.toLowerCase()).toBe(signingKey.toLowerCase())
  })
})

/**
 * A seller Avow serves a seller's mandate for, with ways to serve another in its place or none,
 * as a deployment that holds seller's mandates answers each.
 */
async function under(
  change: Partial<SellerMandate> = {},
  extra?: (path: string, body: Record<string, unknown>) => Response | null,
) {
  const s = await seller()
  const mandate = mandateFor(s.root.address, s.signingKey, change)
  let current: SellerMandate | null = mandate
  // The orders sold here, so a decline is answered with the order it ends, as the mailbox does.
  const seen = new Map<string, unknown>()
  const api = avow(
    null,
    async () =>
      current
        ? json(toWire({ current: await signed(current, s.root), earlier: [], revocation: null }))
        : json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404),
    (path, body) => {
      const answered = extra?.(path, body)
      if (answered) return answered
      const orderId = /service-orders\/([0-9a-f]{32})\/decline$/.exec(path)?.[1]
      const order = orderId ? seen.get(orderId) : undefined
      if (!order) return null
      const declinedAt = String(Math.floor(Date.now() / 1000))
      const { quote: _, ...rest } = toWire(order) as Record<string, unknown>
      return json({ ...rest, status: 'declined', quote: null, decline: { ...body, declinedAt } })
    },
  )
  const opened = await sandboxServices({ store: s.store, fetch: api.fetch })
  const services: typeof opened = {
    ...opened,
    sell: (order, onStep) => {
      seen.set(order.orderId, order)
      return opened.sell(order, onStep)
    },
  }
  /** Serves a mandate with these changes in place of the first, as an administrator's new one. */
  const changeTo = (next: Partial<SellerMandate>) => {
    current = mandateFor(s.root.address, s.signingKey, { ...change, ...next })
  }
  /** Serves no mandate, as once the one in force has ended and Avow holds none for the key. */
  const end = () => {
    current = null
  }
  return { ...s, mandate, services, changeTo, end, ...api }
}

describe('a selling agent under a seller’s mandate', () => {
  it('reads its newest mandate as one chain the business account signed, and says who holds it to it', async () => {
    const { services, mandate } = await under()
    const standing = await services.sellerStanding()
    if (standing.state !== 'in_force') throw new Error('a mandate is in force')
    const hash = sellerMandateHash(mandate, domain)
    expect(standing.chain.current.hash).toBe(hash)
    expect(standing.notice).toContain(hash)
    expect(standing.notice).toMatch(/its own SDK holds it to/)
    // Avow served the mandate, so it holds seller's mandates and checks the sale as well.
    expect(standing.notice).toMatch(/Avow checks each service or job sale against it too/)
    expect(standing.notice).toMatch(/No lock or keychain holds a seller to it/)
    expect(standing.notice).not.toMatch(/doesn't enforce/)
  })

  it('publishes an offer the mandate allows, and refuses one under its price floor', async () => {
    const { services } = await under()
    await expect(services.publish(draft)).resolves.toMatchObject({
      standing: { state: 'in_force' },
    })
    const cheap = services.publish({ ...draft, unitPrice: dollars(10) })
    await expect(cheap).rejects.toBeInstanceOf(SellerMandateRefusal)
    await expect(cheap).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor' })
    expect(await services.published()).toMatchObject([{ unitPrice: dollars(50) }])
  })

  it('publishes a job offer its line for the job allows, and refuses one a person would decide', async () => {
    const jobs = {
      category: 'compute-job',
      item: 'fine-tuning',
      minUnitPrice: dollars(100),
      maxUnitsPerOrder: 1,
      maxUnitsPerDay: 3,
    } as const
    const { services } = await under({
      limits: [jobs, ...mandateFor(LOCK, LOCK).limits],
      approvalRule: { kind: 'above', amount: dollars(150) },
    })
    const job = {
      template: 'job/1',
      work: { kind: 'fine-tuning', summary: 'Fine-tune a small model on the dataset sent' },
      compute: { gpu: 'H100', count: 1, region: 'demo' },
      currency: 'USD',
      price: dollars(120),
      rules: {
        startAfter: HOUR,
        turnaround: 2n * HOUR,
        gracePeriod: 600n,
        dailyCapacity: 3,
        lateCancellationBps: 2_000,
        noShowBps: 5_000,
      },
    } as const
    await expect(services.publish(job)).resolves.toMatchObject({
      standing: { state: 'in_force' },
    })
    const dear = services.publish({ ...job, price: dollars(200) })
    await expect(dear).rejects.toBeInstanceOf(SellerMandateRefusal)
    await expect(dear).rejects.toMatchObject({ reason: 'seller_mandate.job_approval_unavailable' })
    const cheap = services.publish({ ...job, price: dollars(80) })
    await expect(cheap).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor' })
    expect(await services.published()).toMatchObject([{ price: dollars(120) }])
  })

  it('lists with Avow only an offer its newest mandate allows, and sends nothing for another', async () => {
    const { services, changeTo, posted } = await under()
    const published = await services.publish(draft)
    // The administrator raises the floor after the offer was published.
    changeTo({
      mandateId: id('seller-mandate-2'),
      limits: [
        {
          category: 'service',
          item: null,
          minUnitPrice: dollars(60),
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 10,
        },
      ],
    })
    const listed = services.listWithAvow(published.id)
    await expect(listed).rejects.toBeInstanceOf(SellerMandateRefusal)
    await expect(listed).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor' })
    expect(posted.some((p) => p.path === SANDBOX_PATHS.offerListings)).toBe(false)
  })

  it('refuses an offer whose largest booking goes past the units one order may take', async () => {
    const { services } = await under()
    const big = { ...draft, rules: { ...draft.rules, maxPerBooking: 5 } }
    await expect(services.publish(big)).rejects.toMatchObject({
      reason: 'seller_mandate.over_units_per_order',
    })
  })

  it('quotes a sale the mandate allows, and sends no quote for a buyer it excludes', async () => {
    const { services, posted } = await under()
    const { version } = await services.publish(draft)
    const fine = orderFor(version, 2)
    const steps: ServiceSellStep[] = []
    await services.sell(fine, (s) => steps.push(s)).catch(() => {})
    expect(quoted(posted, fine.orderId)).not.toBeNull()

    // The buyer hears that the seller won't deal with it, which BUYER_HEARS lets through.
    const excluded = orderFor(version, 2, 'sandbox-blocked')
    expect(await lastStep(services, excluded)).toMatchObject({ step: 'declined', refusal: null })
    expect(declinedWith(posted, excluded.orderId)).toBe('counterparty.not_eligible')
    expect(quoted(posted, excluded.orderId)).toBeNull()
  })

  it('names the mandate it sold under in the agreement, which its signing key signs at version 2', async () => {
    const { services, posted, mandate, signingKey } = await under()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    await services.sell(order).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    expect(quote.agreement.sellerMandate).toBe(sellerMandateHash(mandate, domain))
    expect(termsAgreementVersion(quote.agreement)).toBe('2')
    const signer = await recoverAddress({
      hash: digestOf(termsAgreementTypedData(quote.agreement, domain)),
      signature: quote.supplierSignature,
    })
    expect(signer.toLowerCase()).toBe(signingKey.toLowerCase())
  })

  it('counts what it already quoted today, and refuses a sale past the day’s units', async () => {
    const { services, posted } = await under({
      limits: [
        {
          category: 'service',
          item: null,
          minUnitPrice: dollars(40),
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 6,
        },
      ],
    })
    const { version } = await services.publish(draft)
    for (const [i, units] of [4, 2].entries()) {
      const order = { ...orderFor(version, units), orderId: id(`day-${i}`).slice(2, 34) }
      await services.sell(order).catch(() => {})
      expect(quoted(posted, order.orderId), `order ${i}`).not.toBeNull()
    }
    // The seller hears its own limit, and the buyer hears only that it isn't authorized.
    const past = { ...orderFor(version, 1), orderId: id('day-past').slice(2, 34) }
    expect(await lastStep(services, past)).toMatchObject({
      step: 'declined',
      refusal: 'seller_mandate.over_daily_units',
    })
    expect(declinedWith(posted, past.orderId)).toBe('supplier.not_authorized')
    expect(quoted(posted, past.orderId)).toBeNull()
  })

  it('lets only one of two orders quoted at once take the last of the day’s units', async () => {
    const { services, posted } = await under({
      limits: [
        {
          category: 'service',
          item: null,
          minUnitPrice: dollars(40),
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 6,
        },
      ],
    })
    const { version } = await services.publish(draft)
    const orders = [0, 1].map((i) => ({
      ...orderFor(version, 4),
      orderId: id(`race-${i}`).slice(2, 34),
    }))
    const steps = await Promise.all(orders.map((o) => lastStep(services, o)))
    const refused = steps.filter(
      (step) => step?.step === 'declined' && step.refusal === 'seller_mandate.over_daily_units',
    )
    expect(refused).toHaveLength(1)
    expect(orders.filter((o) => quoted(posted, o.orderId) !== null)).toHaveLength(1)
  })

  it('still counts a sale accepted days ago as outstanding until it is due', async () => {
    const { services, store, posted } = await under({ maxOutstanding: dollars(500) })
    const { version } = await services.publish(draft)
    const now = BigInt(Math.floor(Date.now() / 1000))
    // A sale of $400 quoted and accepted three days ago, delivered a week from now.
    const kept = JSON.parse((await store.read('services')) ?? '{}')
    kept.quoted = [
      {
        orderId: 'aa'.repeat(16),
        item: 'Transcript',
        at: String(now - 3n * 86_400n),
        until: String(now - 3n * 86_400n + 900n),
        accepted: true,
        hashes: [],
        sale: { units: 8, price: String(dollars(400)), deliverBy: String(now + 7n * 86_400n) },
      },
    ]
    await store.write('services', JSON.stringify(kept))
    const order = orderFor(version, 3)
    expect(await lastStep(services, order)).toMatchObject({
      step: 'declined',
      refusal: 'seller_mandate.over_outstanding',
    })
    expect(declinedWith(posted, order.orderId)).toBe('supplier.not_authorized')
    expect(quoted(posted, order.orderId)).toBeNull()
    // The kept sale is still there once the file is written again.
    const again = JSON.parse((await store.read('services')) ?? '{}')
    expect(again.quoted.map((q: { orderId: string }) => q.orderId)).toEqual(['aa'.repeat(16)])
  })

  it('counts the jobs it sold toward what it may have outstanding for a service', async () => {
    const { services, store, posted } = await under({ maxOutstanding: dollars(500) })
    const { version } = await services.publish(draft)
    const now = BigInt(Math.floor(Date.now() / 1000))
    // A job of $400 accepted an hour ago and due tomorrow, which the same mandate counts.
    await store.write(
      'job-sales',
      JSON.stringify({
        sales: {
          ['bb'.repeat(16)]: {
            category: 'compute-job',
            item: 'fine-tuning',
            units: 1,
            price: String(dollars(400)),
            at: String(now - 3600n),
            until: String(now - 3000n),
            deliverBy: String(now + 86_400n),
            accepted: true,
          },
        },
      }),
    )
    const order = orderFor(version, 3)
    expect(await lastStep(services, order)).toMatchObject({
      step: 'declined',
      refusal: 'seller_mandate.over_outstanding',
    })
    expect(declinedWith(posted, order.orderId)).toBe('supplier.not_authorized')
    expect(quoted(posted, order.orderId)).toBeNull()
  })

  it('declines a quoted order its newest mandate refuses, and frees its place once Avow takes the decline', async () => {
    const { services, store, posted, changeTo } = await under()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    await services.sell(order).catch(() => {})
    expect(quoted(posted, order.orderId)).not.toBeNull()
    changeTo({ excludedBuyers: [BUYER] })
    expect(await lastStep(services, order)).toMatchObject({ step: 'declined' })
    expect(declinedWith(posted, order.orderId)).toBe('counterparty.not_eligible')
    // A declined order can't be funded, so its quote holds no place against the day.
    const kept = JSON.parse((await store.read('services')) ?? '{}')
    expect(kept.quoted.some((q: { orderId: string }) => q.orderId === order.orderId)).toBe(false)
  })

  /** The order as the mailbox holds it once the buyer has funded the seller's quote. */
  const funded = (order: ReturnType<typeof orderFor>, quote: ServiceQuote) =>
    ({
      ...order,
      status: 'reserved',
      quote,
      reserve: { fundedIn: null, amount: dollars(50), acceptBy: order.builtAt + 900n },
    }) as const

  it('doesn’t accept an order whose agreement names a mandate replaced since the quote', async () => {
    const { services, posted, changeTo, mandate } = await under()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    // Avow's answer to the quote isn't one the test serves, so the step ends after it's sent.
    await services.sell(order).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    expect(quote.agreement.sellerMandate).toBe(sellerMandateHash(mandate, domain))
    // The administrator signs a new mandate the sale would pass, for the same key.
    changeTo({ mandateId: id('seller-mandate-2') })
    await expect(services.sell(funded(order, quote))).rejects.toThrow(NAMED_MANDATE_CHANGED)
    expect(posted.some((p) => p.path === SANDBOX_PATHS.serviceAccepted(order.orderId))).toBe(false)
  })

  it('doesn’t accept an order whose agreement names a mandate that has ended', async () => {
    const { services, posted, end } = await under()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    // Avow's answer to the quote isn't one the test serves, so the step ends after it's sent.
    await services.sell(order).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    end()
    await expect(services.sell(funded(order, quote))).rejects.toThrow(NAMED_MANDATE_CHANGED)
    expect(posted.some((p) => p.path === SANDBOX_PATHS.serviceAccepted(order.orderId))).toBe(false)
  })

  it('reads an agreement that names no mandate as the one in force only where Avow holds none', () => {
    const off = { state: 'off', notice: SELLER_MANDATES_OFF } as const
    expect(() => holdToNamedMandate(off, undefined)).not.toThrow()
    expect(() => holdToNamedMandate(off, id('seller-mandate-1'))).toThrow(NAMED_MANDATE_CHANGED)
    // Where Avow holds seller's mandates and none for the key, an agreement that names none was
    // held to no mandate, so it isn't accepted either.
    const missing = { state: 'missing', notice: SELLER_MANDATE_MISSING } as const
    expect(() => holdToNamedMandate(missing, undefined)).toThrow(SellerMandateRefusal)
    expect(() => holdToNamedMandate(missing, id('seller-mandate-1'))).toThrow(NAMED_MANDATE_CHANGED)
  })

  it('never says in a refusal under a mandate Avow served that Avow enforces no seller limit', async () => {
    const { services } = await under()
    const refused = await services.publish({ ...draft, unitPrice: dollars(10) }).catch((e) => e)
    expect(refused).toBeInstanceOf(SellerMandateRefusal)
    expect(refused.message).toBe(
      "The seller's mandate doesn't allow this offer (seller_mandate.under_price_floor).",
    )
  })

  it('refuses to sell at all once its mandate has ended', async () => {
    const { services } = await under({ expiry: 1_700_000_000n })
    await expect(services.publish(draft)).rejects.toMatchObject({
      reason: 'seller_mandate.expired',
    })
  })

  it('holds its move in a thread to the terms its mandate lets it move, as well as to the sale', async () => {
    const { services, store, signingKey } = await under()
    const standing = await services.sellerStanding()
    const now = BigInt(Math.floor(Date.now() / 1000))
    const base: ServiceOfferVersion = {
      ...draft,
      supplier: SELLER,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const opening = openingProposal({
      thread: id('thread-1'),
      commitmentId: id('commitment-1'),
      base,
      quantity: 2,
      builtAt: now,
      expiry: now + 240n,
    })
    const thread = {
      base,
      buyer: { businessId: BUYER, mandateHash: id('buyer-mandate') },
      settlement: {
        arbiter: deployment.arbiter,
        day90SupplierShareBps: deployment.day90SupplierShareBps,
      },
      moves: [{ move: opening, signature: '0x01' as Hex, quote: null, current: null }],
    }
    const hold = (proposal: NegotiationMove) =>
      holdInTurn(
        store,
        standing,
        {
          orderId: 'a'.repeat(32),
          terms: proposalTerms(base, proposal, thread.settlement),
          offer: proposedVersion(base, proposal),
          buyer: BUYER,
          signingKey,
          move: { thread, proposal },
        },
        now,
      )
    // The mandate lists no term its agent may move, so a counter on the price is refused, though
    // the sale itself is within every limit.
    const counter: NegotiationMove = {
      ...opening,
      seq: 1,
      side: 'supplier',
      kind: 'counter',
      unitPrice: dollars(45),
    }
    await expect(hold(counter)).rejects.toMatchObject({
      reason: 'seller_mandate.term_not_negotiable',
    })
    // The buyer's proposal at the listed price moves nothing, so accepting it passes.
    await expect(hold(opening)).resolves.toBeUndefined()
  })
})

describe('a selling agent that replaced an offer after quoting it, under a seller’s mandate', () => {
  /** The order as the mailbox holds it once the buyer has funded the seller's quote. */
  const funded = (order: ReturnType<typeof orderFor>, quote: ServiceQuote) =>
    ({
      ...order,
      status: 'reserved',
      quote,
      reserve: { fundedIn: null, amount: dollars(50), acceptBy: order.builtAt + 900n },
    }) as const

  /** A seller under a mandate that quoted an order of two units on the first version it published. */
  async function quotedThenReplaced(change: Partial<SellerMandate> = {}) {
    const s = await under(change)
    const { version: first } = await s.services.publish(draft)
    const order = orderFor(first, 2)
    // Avow's answer to the quote isn't one the test serves, so the step ends after it's sent.
    await s.services.sell(order).catch(() => {})
    const quote = quoted(s.posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    // The seller replaces the item's price, as a test seller does each day at midnight.
    const { version: next, id: nextId } = await s.services.publish({
      ...draft,
      unitPrice: dollars(60),
    })
    return { ...s, first, next, nextId, order, quote }
  }
  const acceptedOn = (posted: { path: string }[], orderId: string) =>
    posted.some((p) => p.path === SANDBOX_PATHS.serviceAccepted(orderId))

  it('accepts a funded order quoted on the version it replaced since', async () => {
    const { services, posted, order, quote, first } = await quotedThenReplaced()
    expect(await services.published()).not.toContainEqual(first)
    const before = accepted.calls
    // Avow's answer to the report isn't one the test serves, so the step ends after it's sent.
    await services.sell(funded(order, quote)).catch(() => {})
    expect(accepted.calls).toBe(before + 1)
    expect(acceptedOn(posted, order.orderId)).toBe(true)
  })

  it('declines a new order for the replaced version as superseded, naming the current one', async () => {
    const { services, posted, first, next } = await quotedThenReplaced()
    const again = { ...orderFor(first, 3), orderId: id('after-replacing').slice(2, 34) }
    expect(await lastStep(services, again)).toMatchObject({ step: 'declined' })
    expect(declinedWith(posted, again.orderId)).toBe('offer.superseded')
    const decline = posted.find((p) => p.path === SANDBOX_PATHS.serviceDecline(again.orderId))
    expect(decline?.body.current).toEqual(JSON.parse(JSON.stringify(toWire(next))))
    expect(quoted(posted, again.orderId)).toBeNull()
  })

  it('refuses a funded order once the item is withdrawn, the replaced version with it', async () => {
    const { services, posted, order, quote, nextId } = await quotedThenReplaced()
    expect(await services.withdraw(nextId)).toBe(true)
    const before = accepted.calls
    await expect(services.sell(funded(order, quote))).rejects.toThrow(
      /withdrew or hasn't published/,
    )
    expect(accepted.calls).toBe(before)
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('refuses a funded order on a replaced version withdrawn by itself', async () => {
    const { services, posted, order, quote, first } = await quotedThenReplaced()
    expect(await services.withdraw(offerIdOf(first))).toBe(true)
    await expect(services.sell(funded(order, quote))).rejects.toThrow(
      /withdrew or hasn't published/,
    )
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('refuses a funded order on a withdrawn version, even one published again since', async () => {
    const { services, posted } = await under()
    const { version, id: first } = await services.publish(draft)
    const order = orderFor(version, 2)
    await services.sell(order).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    expect(await services.withdraw(first)).toBe(true)
    // A new version of the item is published after the withdrawal, which replaces nothing.
    await services.publish({ ...draft, unitPrice: dollars(60) })
    await expect(services.sell(funded(order, quote))).rejects.toThrow(
      /withdrew or hasn't published/,
    )
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('refuses a funded order whose offer is a version it never published', async () => {
    const { services, posted, order, quote } = await quotedThenReplaced()
    // The mailbox's copy of the order names a version of the item nobody published, under the
    // quote the seller signed for the order.
    const never: ServiceOfferVersion = { ...order.offer, unitPrice: dollars(45) }
    const before = accepted.calls
    await expect(services.sell(funded({ ...order, offer: never }, quote))).rejects.toThrow(
      /withdrew or hasn't published/,
    )
    expect(accepted.calls).toBe(before)
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('still holds the acceptance on the replaced version to the mandate in force', async () => {
    const { services, posted, store, order, quote } = await quotedThenReplaced({
      maxOutstanding: dollars(500),
    })
    const now = BigInt(Math.floor(Date.now() / 1000))
    // A job of $450 accepted since the quote and due tomorrow, which the same mandate counts.
    await store.write(
      'job-sales',
      JSON.stringify({
        sales: {
          ['bb'.repeat(16)]: {
            category: 'compute-job',
            item: 'fine-tuning',
            units: 1,
            price: String(dollars(450)),
            at: String(now - 60n),
            until: String(now),
            deliverBy: String(now + 86_400n),
            accepted: true,
          },
        },
      }),
    )
    const before = accepted.calls
    await expect(services.sell(funded(order, quote))).rejects.toMatchObject({
      reason: 'seller_mandate.over_outstanding',
    })
    expect(accepted.calls).toBe(before)
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('keeps a replaced version for as long as a quote made before the replacement can be accepted', () => {
    // A quote is signed on terms built at most a skew after the seller read the order, and can be
    // accepted for SERVICE_ACCEPT_WITHIN from then, so the replaced version has to outlast both.
    expect(REPLACED_KEPT_FOR).toBeGreaterThanOrEqual(
      SERVICE_ACCEPT_WITHIN + SERVICE_ORDER_CLOCK_SKEW,
    )
    // It's kept no longer than that, so the folder holds only versions an acceptance can use.
    expect(REPLACED_KEPT_FOR).toBeLessThan(SERVICE_ACCEPT_WITHIN + 5n * SERVICE_ORDER_CLOCK_SKEW)
    const version = { ...draft, supplier: SELLER }
    const at = (replacedAt: bigint) => ({
      replaced: [{ version: toWire(version), replacedAt: String(replacedAt) }],
    })
    const now = 1_800_000_000n
    expect(readReplaced(at(now - REPLACED_KEPT_FOR + 1n), now)).toHaveLength(1)
    expect(readReplaced(at(now - REPLACED_KEPT_FOR), now)).toHaveLength(0)
  })

  it('refuses a funded order on the replaced version once the administrator raised the floor', async () => {
    const { services, posted, order, quote, changeTo } = await quotedThenReplaced()
    // The quote was at $50 a unit, and the new mandate's floor is $55.
    changeTo({
      mandateId: id('seller-mandate-2'),
      limits: [
        {
          category: 'service',
          item: null,
          minUnitPrice: dollars(55),
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 10,
        },
      ],
    })
    const before = accepted.calls
    // The agreement names the mandate replaced since, so the acceptance is refused before the
    // offer is read, and a mandate naming the higher floor would refuse the $50 price besides.
    await expect(services.sell(funded(order, quote))).rejects.toThrow(/names another/)
    expect(accepted.calls).toBe(before)
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })

  it('accepts no funded order on the replaced version once it has been kept its time', async () => {
    const { services, posted, store, order, quote } = await quotedThenReplaced()
    const kept = JSON.parse((await store.read('services')) ?? '{}')
    const past = String(BigInt(Math.floor(Date.now() / 1000)) - REPLACED_KEPT_FOR - 1n)
    kept.replaced = kept.replaced.map((r: object) => ({ ...r, replacedAt: past }))
    await store.write('services', JSON.stringify(kept))
    await expect(services.sell(funded(order, quote))).rejects.toThrow(
      /withdrew or hasn't published/,
    )
    expect(acceptedOn(posted, order.orderId)).toBe(false)
  })
})

describe('a selling agent that replaced an offer after agreeing a thread on it, under a seller’s mandate', () => {
  const ORDER = 'e'.repeat(32)
  /** An offer that opens its price to bargaining, which the mandate lets the agent move. */
  const bargained = { ...draft, negotiation: { open: ['unitPrice'], leadTime: null } } as const

  /**
   * A seller that agreed a buyer's thread at the listed price on the first version it published,
   * then replaced that version, with the thread as the mailbox holds it once the buyer funded it.
   */
  async function agreedThenReplaced() {
    let order: ThreadOrder | null = null
    const s = await under({ negotiable: ['unitPrice'] }, (path, body) => {
      if (!order) return null
      const wired = JSON.parse(JSON.stringify(toWire(order)))
      // The agent reads the thread before it moves, as the mailbox holds it.
      if (path === SANDBOX_PATHS.threadOrder(ORDER)) return json(wired)
      if (path !== SANDBOX_PATHS.threadMove(ORDER)) return null
      const next = parseThreadOrder({
        ...wired,
        status: 'agreed',
        thread: { ...wired.thread, moves: [...wired.thread.moves, body] },
      })
      if (!next) return json({ error: { reason: 'message.invalid', message: 'Bad move' } }, 400)
      order = next
      return json(JSON.parse(JSON.stringify(toWire(next))))
    })
    const { version: first, id: firstId } = await s.services.publish(bargained)
    const now = BigInt(Math.floor(Date.now() / 1000))
    const opening: SignedMove = {
      move: openingProposal({
        thread: id('thread-replaced'),
        commitmentId: id('commitment-thread-replaced'),
        base: first,
        quantity: 2,
        builtAt: now,
        expiry: now + 240n,
      }),
      signature: '0x01',
      quote: null,
      current: null,
    }
    order = {
      orderId: ORDER,
      thread: {
        base: first,
        buyer: { businessId: BUYER, mandateHash: id('buyer-mandate') },
        settlement: {
          arbiter: deployment.arbiter,
          day90SupplierShareBps: deployment.day90SupplierShareBps,
        },
        moves: [opening],
      },
      buyer: {
        businessId: BUYER,
        account: LOCK,
        lock: LOCK,
        chainId: deployment.chainId,
        mandateHash: id('buyer-mandate'),
      },
      requestedAt: now,
      status: 'open',
    }
    const steps: string[] = []
    await s.services.sellThread(order, (step) => steps.push(step.step))
    expect(steps).toEqual(['agreed'])
    const agreed = order as ThreadOrder
    // The seller replaces the item's price after the thread was agreed.
    const { id: nextId } = await s.services.publish({ ...bargained, unitPrice: dollars(60) })
    const funded: ThreadOrder = {
      ...agreed,
      status: 'reserved',
      reserve: { fundedIn: null, amount: dollars(50), acceptBy: now + 900n },
    }
    return { ...s, firstId, nextId, funded }
  }
  const acceptedOn = (posted: { path: string }[]) =>
    posted.some((p) => p.path === SANDBOX_PATHS.threadAccepted(ORDER))

  it('accepts a funded thread agreed on the version it replaced since', async () => {
    const { services, posted, funded, firstId } = await agreedThenReplaced()
    expect((await services.published()).map(offerIdOf)).not.toContain(firstId)
    const before = accepted.calls
    // Avow's answer to the report isn't one the test serves, so the step ends after it's sent.
    await services.sellThread(funded).catch(() => {})
    expect(accepted.calls).toBe(before + 1)
    expect(acceptedOn(posted)).toBe(true)
  })

  it('refuses a funded thread once the item is withdrawn, the replaced version with it', async () => {
    const { services, posted, funded, nextId } = await agreedThenReplaced()
    expect(await services.withdraw(nextId)).toBe(true)
    const before = accepted.calls
    await expect(services.sellThread(funded)).rejects.toThrow(/withdrew or hasn't published/)
    expect(accepted.calls).toBe(before)
    expect(acceptedOn(posted)).toBe(false)
  })

  it('refuses a funded thread on a replaced version withdrawn by itself', async () => {
    const { services, posted, funded, firstId } = await agreedThenReplaced()
    expect(await services.withdraw(firstId)).toBe(true)
    await expect(services.sellThread(funded)).rejects.toThrow(/withdrew or hasn't published/)
    expect(acceptedOn(posted)).toBe(false)
  })
})

describe('a selling agent Avow holds no seller’s mandate for, where it holds them', () => {
  /** A seller whose mandate route answers `seller_mandate.missing` until `sign` serves one. */
  async function unsigned() {
    const s = await under()
    s.end()
    return { ...s, sign: () => s.changeTo({}) }
  }
  const sent = (posted: { path: string }[]) =>
    posted.map((p) => p.path).filter((path) => path !== SANDBOX_PATHS.sellerMandates)

  it('says it can’t sell until its administrator signs one, and how to ask', async () => {
    const { services } = await unsigned()
    const standing = await services.sellerStanding()
    expect(standing).toEqual({ state: 'missing', notice: SELLER_MANDATE_MISSING })
    expect(standing.notice).toMatch(/Avow holds no seller's mandate for this agent's signing key/)
    expect(standing.notice).toMatch(
      /can't sell a service or a job until its business's administrator signs one/,
    )
    expect(standing.notice).toMatch(/request_seller_mandate/)
    expect(standing.notice).toMatch(/npx avow-sandbox ask-to-sell/)
    expect(standing.notice).toMatch(/askToSell/)
    // It doesn't sell as before, and its key isn't its only limit.
    expect(standing.notice).not.toMatch(/sells as it did before|only limit/)
  })

  it('keeps an offer it publishes in its folder, and says it can’t sell it yet', async () => {
    const { services, posted } = await unsigned()
    const { standing } = await services.publish(draft)
    expect(standing).toEqual({ state: 'missing', notice: SELLER_MANDATE_MISSING })
    expect(await services.published()).toMatchObject([{ unitPrice: dollars(50) }])
    expect(sent(posted)).toEqual([])
  })

  it('stops a sale before it takes a place, signs or sends anything, and declines nothing', async () => {
    const { services, store, posted } = await unsigned()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    const steps: ServiceSellStep[] = []
    const refused = await services.sell(order, (s) => steps.push(s)).catch((e) => e)
    expect(refused).toBeInstanceOf(SellerMandateRefusal)
    expect(refused).toMatchObject({ reason: 'seller_mandate.missing', of: 'missing' })
    expect(refused.message).toMatch(/until its business's administrator signs one/)
    expect(refused.message).toMatch(/request_seller_mandate/)
    // No quote and no decline went to Avow, no step was taken, and the day's places are untouched.
    expect(sent(posted)).toEqual([])
    expect(steps).toEqual([])
    const kept = JSON.parse((await store.read('services')) ?? '{}')
    expect(kept.quoted ?? []).toEqual([])
  })

  it('quotes the order it stopped once an administrator signs a mandate that allows it', async () => {
    const { services, posted, sign, mandate } = await unsigned()
    const { version } = await services.publish(draft)
    const order = orderFor(version, 2)
    await expect(services.sell(order)).rejects.toMatchObject({ of: 'missing' })
    expect(quoted(posted, order.orderId)).toBeNull()
    sign()
    await services.sell(order).catch(() => {})
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    expect(quote.agreement.sellerMandate).toBe(sellerMandateHash(mandate, domain))
    // Once a mandate is in force, a sale it doesn't allow is refused by it as any other is.
    const excluded = orderFor(version, 2, 'sandbox-blocked')
    expect(await lastStep(services, excluded)).toMatchObject({ step: 'declined' })
    expect(quoted(posted, excluded.orderId)).toBeNull()
  })

  it('sends no listing to Avow', async () => {
    const { services, posted } = await unsigned()
    const { id: offerId } = await services.publish(draft)
    await expect(services.listWithAvow(offerId)).rejects.toMatchObject({
      reason: 'seller_mandate.missing',
      of: 'missing',
    })
    expect(sent(posted)).toEqual([])
  })
})

describe('a selling agent whose mandates don’t read as one chain', () => {
  it('says it couldn’t read its mandates when the chain doesn’t read', async () => {
    const s = await seller()
    const stranger = (await seller()).root
    const mandate = mandateFor(s.root.address, s.signingKey)
    const served = async () =>
      toWire({ current: await signed(mandate, stranger), earlier: [], revocation: null })
    const services = await sandboxServices({ store: s.store, fetch: avow(served).fetch })
    const refused = await services.sellerStanding().catch((e) => e)
    expect(refused).toMatchObject({ of: 'chain' })
    expect(refused.message).toMatch(/couldn't read its seller's mandates/)
  })

  it('reads Avow holding no mandate for its key as a missing mandate, and any other 404 as a refusal', async () => {
    const s = await seller()
    const missing = avow(null, async () =>
      json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404),
    )
    const none = await sandboxServices({ store: s.store, fetch: missing.fetch })
    expect(await none.sellerStanding()).toEqual({
      state: 'missing',
      notice: SELLER_MANDATE_MISSING,
    })
    const unknown = avow(null, async () =>
      json({ error: { reason: 'request.signer_unknown', message: 'Unknown key' } }, 404),
    )
    const refused = await sandboxServices({ store: s.store, fetch: unknown.fetch })
    await expect(refused.sellerStanding()).rejects.toThrow(/Unknown key/)
    await expect(refused.publish(draft)).rejects.toThrow()
    expect(await refused.published()).toEqual([])
  })

  it('refuses to sell when the business account didn’t sign its mandate', async () => {
    const s = await seller()
    const stranger = (await seller()).root
    const mandate = mandateFor(s.root.address, s.signingKey)
    const served = async () =>
      toWire({ current: await signed(mandate, stranger), earlier: [], revocation: null })
    const services = await sandboxServices({ store: s.store, fetch: avow(served).fetch })
    await expect(services.sellerStanding()).rejects.toMatchObject({
      reason: 'seller_mandate.signature_invalid',
    })
    await expect(services.publish(draft)).rejects.toBeInstanceOf(SellerMandateRefusal)
  })

  it('refuses to sell once its key is revoked', async () => {
    const s = await seller()
    const mandate = mandateFor(s.root.address, s.signingKey)
    const revocation = {
      businessId: SELLER,
      account: mandate.account,
      signingKey: mandate.signingKey,
    }
    const served = async () =>
      toWire({
        current: await signed(mandate, s.root),
        earlier: [],
        revocation: envelope(
          'SellerKeyRevocation',
          revocation,
          await s.root.sign({ hash: digestOf(sellerKeyRevocationTypedData(revocation, domain)) }),
        ),
      })
    const services = await sandboxServices({ store: s.store, fetch: avow(served).fetch })
    await expect(services.sellerStanding()).rejects.toMatchObject({
      reason: 'seller_mandate.revoked',
    })
  })

  it('refuses to sell when Avow serves something that isn’t a chain of mandates', async () => {
    const s = await seller()
    const services = await sandboxServices({
      store: s.store,
      fetch: avow(async () => ({ current: 'nothing' })).fetch,
    })
    await expect(services.sellerStanding()).rejects.toThrow()
    await expect(services.publish(draft)).rejects.toThrow()
    expect(await services.published()).toEqual([])
  })
})

describe('reading the seller’s mandates when Avow can’t answer', () => {
  async function readWith(respond: (init?: RequestInit) => Promise<Response>) {
    const s = await seller()
    const signing = privateKeyToAccount(
      (JSON.parse((await s.store.read('supplier')) ?? '{}') as { signingKey: Hex }).signingKey,
    )
    return readSellerStanding({
      apiUrl: deployment.apiUrl,
      signing,
      domain,
      agent: { businessId: SELLER, account: s.root.address, signingKey: signing.address },
      isAccountSignature: async () => true,
      fetch: avow(null, respond).fetch,
      retryFor: 0n,
      attemptTimeout: 50,
    })
  }

  it('waits no more than its short retry for its mandates, and gives SELLER_STANDING_RETRY_FOR as that', () => {
    expect(SELLER_STANDING_RETRY_FOR).toBeGreaterThanOrEqual(20n)
    expect(SELLER_STANDING_RETRY_FOR).toBeLessThanOrEqual(30n)
  })

  it('refuses to sell on a 5xx, which says nothing about a mandate', async () => {
    await expect(readWith(async () => json({ error: { message: 'down' } }, 503))).rejects.toThrow(
      /No definite answer/,
    )
  })

  it('refuses to sell when no answer comes in time', async () => {
    // A request that hangs until its own timeout gives up on it.
    const never = (init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    await expect(readWith(never)).rejects.toThrow(/No definite answer/)
  })
})

describe('asking for a seller’s mandate', () => {
  const ID = 'ab'.repeat(16)
  /** A request for a seller's mandate as Avow answers it, at a state. */
  const requestAs = (ask: Record<string, unknown>, state: string, sellerMandate: Hex | null) => ({
    id: ID,
    businessId: SELLER,
    agentKey: `0x${'11'.repeat(20)}`,
    requestedAt: '1800000000',
    expiresAt: '1800086400',
    status:
      state === 'active'
        ? { state, at: '1800000100', transaction: null }
        : state === 'waiting'
          ? { state }
          : { state, at: '1800000100' },
    ...ask,
    basis: { sellerMandate },
  })
  const termsOf = (m: SellerMandate) => sellerMandateTermsOf(m)

  async function asking(o: {
    holds?: boolean
    /** Avow holds seller's mandates and none for this key. */
    unsigned?: boolean
    answer?: (body: Record<string, unknown>) => Response
    /** Where the request stands when it's read, in place of waiting and then active. */
    readAs?: () => string
  }) {
    const s = await seller()
    const mandate = mandateFor(s.root.address, s.signingKey)
    const served = o.holds
      ? async () =>
          toWire({ current: await signed(mandate, s.root), earlier: [], revocation: null })
      : null
    const asks: Record<string, unknown>[] = []
    const reads: string[] = []
    const missing = async () =>
      json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
    const api = avow(served, o.unsigned ? missing : undefined, (path, body) => {
      if (path === SANDBOX_PATHS.approvalRequests) {
        asks.push(body)
        return o.answer
          ? o.answer(body)
          : json(requestAs(body, 'waiting', o.holds ? sellerMandateHash(mandate, domain) : null))
      }
      if (path === SANDBOX_PATHS.approvalRequest(ID)) {
        reads.push(path)
        const state = o.readAs?.() ?? (reads.length < 3 ? 'waiting' : 'active')
        return json(requestAs(asks[0] ?? {}, state, null))
      }
      return null
    })
    const services = await sandboxServices({ store: s.store, fetch: api.fetch })
    const raw = () =>
      api.posted.filter((p) => p.path === SANDBOX_PATHS.approvalRequests).map((p) => p.raw)
    return { ...s, mandate, services, asks, reads, raw, posted: api.posted, fetch: api.fetch }
  }

  it('asks with the exact terms and the reason for a first mandate, and answers with the link', async () => {
    const { services, asks, raw, mandate } = await asking({})
    const outcome = await services.askToSell(termsOf(mandate))
    if (!outcome.ok) throw new Error('the ask was taken')
    const sent = { kind: 'seller_mandate', terms: termsOf(mandate), reason: 'new_seller' } as const
    // What went is exactly the ask, byte for byte as a signed body carries it, and one Avow's own
    // parser reads back.
    expect(raw()).toEqual([new TextDecoder().decode(encodeApiBody(sent))])
    const read = parseApprovalAsk(asks[0])
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.value).toEqual(sent)
    expect(outcome.asked.request).toMatchObject({ id: ID, kind: 'seller_mandate' })
    expect(outcome.asked.link).toContain(ID)
  })

  it('asks for a first mandate where Avow holds seller’s mandates and none for its key', async () => {
    const { services, asks, mandate } = await asking({ unsigned: true })
    const outcome = await services.askToSell(termsOf(mandate))
    expect(outcome.ok).toBe(true)
    expect(asks[0]?.reason).toBe('new_seller')
  })

  it('gives the reason for other limits when a mandate is in force', async () => {
    const { services, asks, mandate } = await asking({ holds: true })
    await services.askToSell({ ...termsOf(mandate), maxOrderValue: dollars(400) })
    expect(asks[0]?.reason).toBe('seller_limits')
  })

  it('says plainly that the deployment takes no such request, that nothing was asked and where the agent stands', async () => {
    const { services, mandate } = await asking({
      answer: () =>
        json(
          {
            error: {
              reason: 'approval_request.kind_unavailable',
              message: "Avow doesn't take requests of this kind yet, so nothing was asked",
            },
          },
          409,
        ),
    })
    const outcome = await services.askToSell(termsOf(mandate))
    // The notice ends with the standing the agent read before it asked, so it follows the answer.
    expect(outcome).toEqual({
      ok: false,
      reason: 'approval_request.kind_unavailable',
      notice: `${SELLER_MANDATE_ASKS_UNTAKEN} ${SELLER_MANDATES_OFF}`,
    })
    expect(SELLER_MANDATE_ASKS_UNTAKEN).toMatch(/doesn't take seller's mandate requests/)
    expect(SELLER_MANDATE_ASKS_UNTAKEN).toMatch(/nothing was asked/)
  })

  it('keeps the ask and its orders in the folder, so a restart finds it and asks nothing twice', async () => {
    const { services, store, mandate, raw, fetch } = await asking({ unsigned: true })
    expect(await services.keptSellAsk()).toBeNull()
    const outcome = await services.askToSell(termsOf(mandate), ['cd'.repeat(16)])
    if (!outcome.ok) throw new Error('the ask was taken')
    // A new process over the same folder reads the ask it made, with the request as Avow holds it.
    const again = await sandboxServices({ store, fetch })
    const kept = await again.keptSellAsk()
    expect(kept?.asked?.request.id).toBe(ID)
    expect(kept?.orders).toEqual(['cd'.repeat(16)])
    expect(kept?.terms).toEqual(termsOf(mandate))
    expect(raw()).toHaveLength(1)
  })

  it('keeps one ask open at a time, and sends the same terms again to find the one that waits', async () => {
    const { services, mandate, raw } = await asking({ unsigned: true })
    await services.askToSell(termsOf(mandate))
    const other = { ...termsOf(mandate), maxOrderValue: dollars(400) }
    const refused = await services.askToSell(other).catch((e) => e)
    expect(refused).toBeInstanceOf(SellAskWaiting)
    expect(refused.asked.request.id).toBe(ID)
    expect(raw()).toHaveLength(1)
    // The same terms go again, which Avow answers with the request already waiting.
    await expect(services.askToSell(termsOf(mandate))).resolves.toMatchObject({ ok: true })
    expect(raw()).toHaveLength(2)
  })

  it('keeps the ask that ended when Avow refuses a new one, so nothing asks again by itself', async () => {
    let refuse = false
    let state = 'waiting'
    const { services, mandate, raw } = await asking({
      unsigned: true,
      readAs: () => state,
      answer: (body) =>
        refuse
          ? json(
              { error: { reason: 'approval_request.cooling_down', message: 'Declined today' } },
              409,
            )
          : json(requestAs(body, 'waiting', null)),
    })
    await services.askToSell(termsOf(mandate))
    // The administrator declines, and a person asks for other limits within the day.
    state = 'declined'
    refuse = true
    const other = { ...termsOf(mandate), maxOrderValue: dollars(400) }
    await expect(services.askToSell(other)).rejects.toMatchObject({
      reason: 'approval_request.cooling_down',
    })
    expect(raw()).toHaveLength(2)
    // The terms Avow never held are forgotten, and the ask that was declined is still known.
    const kept = await services.keptSellAsk()
    expect(kept?.asked?.request.status.state).toBe('declined')
    expect(kept?.terms).toEqual(termsOf(mandate))
  })

  it('keeps the ask Avow still holds when it answers that another one waits', async () => {
    let waits = true
    const { services, store, mandate, raw } = await asking({
      unsigned: true,
      answer: (body) =>
        waits
          ? json(
              { error: { reason: 'approval_request.already_waiting', message: 'One waits' } },
              409,
            )
          : json(requestAs(body, 'waiting', null)),
    })
    // The folder kept terms whose ask Avow took, and the answer never came back.
    await write(store, 'seller-ask', { terms: termsOf(mandate), requestId: null, orders: [] })
    const other = { ...termsOf(mandate), maxOrderValue: dollars(400) }
    await expect(services.askToSell(other)).rejects.toMatchObject({
      reason: 'approval_request.already_waiting',
    })
    // The folder still holds the terms Avow holds, and not the ones it refused.
    expect(await services.keptSellAsk()).toMatchObject({ terms: termsOf(mandate), asked: null })
    // Sending those same terms again finds the request that waits.
    waits = false
    await services.askToSell(termsOf(mandate))
    expect((await services.keptSellAsk())?.asked?.request.id).toBe(ID)
    expect(raw()).toHaveLength(2)
  })

  it('counts a kept ask only for the signing key the agent sells with now', async () => {
    const { services, store, mandate, reads } = await asking({ unsigned: true })
    // An ask kept from before the folder's agent connected to sell again, with another key.
    const earlier = { ...termsOf(mandate), signingKey: `0x${'5e'.repeat(20)}` as Address }
    await write(store, 'seller-ask', { terms: earlier, requestId: ID, orders: ['cd'.repeat(16)] })
    expect(await services.keptSellAsk()).toBeNull()
    expect(await services.takeWaitedOrders()).toEqual([])
    // It's set aside without asking Avow about a request that isn't this agent's.
    expect(reads).toEqual([])
    // A new ask for the key it sells with now goes out as a first one.
    await expect(services.askToSell(termsOf(mandate))).resolves.toMatchObject({ ok: true })
  })

  it('gives the orders that waited once, so what became of each is said one time', async () => {
    const { services, mandate } = await asking({ unsigned: true })
    await services.askToSell(termsOf(mandate), ['cd'.repeat(16)])
    expect(await services.takeWaitedOrders()).toEqual(['cd'.repeat(16)])
    expect(await services.takeWaitedOrders()).toEqual([])
    // The ask itself is still kept.
    expect((await services.keptSellAsk())?.asked?.request.id).toBe(ID)
  })

  it('keeps no ask Avow refused, so nothing asks it again', async () => {
    const { services, mandate } = await asking({
      unsigned: true,
      answer: () =>
        json(
          { error: { reason: 'approval_request.cooling_down', message: 'Declined today' } },
          409,
        ),
    })
    await expect(services.askToSell(termsOf(mandate))).rejects.toMatchObject({
      reason: 'approval_request.cooling_down',
    })
    expect(await services.keptSellAsk()).toBeNull()
  })

  it('refuses terms for another signing key than its own before it asks', async () => {
    const { services, asks, mandate } = await asking({})
    const other = { ...termsOf(mandate), signingKey: `0x${'5e'.repeat(20)}` as Address }
    await expect(services.askToSell(other)).rejects.toThrow(/another signing key/)
    expect(asks).toEqual([])
  })

  it('refuses terms that aren’t well formed before it asks', async () => {
    const { services, asks, mandate } = await asking({})
    await expect(services.askToSell({ ...termsOf(mandate), limits: [] })).rejects.toThrow(
      RangeError,
    )
    expect(asks).toEqual([])
  })

  it('reads where the request stands until the mandate is in force', async () => {
    const { services, mandate, reads } = await asking({})
    const outcome = await services.askToSell(termsOf(mandate))
    if (!outcome.ok) throw new Error('the ask was taken')
    const states: string[] = []
    const settled = await services.awaitSellRequest(ID, {
      every: 1,
      onRead: (a) => states.push(a.request.status.state),
    })
    expect(settled.request.status.state).toBe('active')
    expect(states).toEqual(['waiting', 'waiting', 'active'])
    expect(reads).toHaveLength(3)
  })
})

describe('asking a person to approve one sale', () => {
  /** A mandate that hands every sale above $100 to a person. */
  const RULE = { approvalRule: { kind: 'above', amount: dollars(100) } } as const
  const now = () => BigInt(Math.floor(Date.now() / 1000))

  /**
   * A seller under that mandate, with Avow answering its asks to approve a sale as a deployment
   * that takes them does. Each ask Avow takes is a request of its own, which a test decides.
   */
  async function selling(
    o: {
      answer?: (body: Record<string, unknown>, asks: readonly { id: string }[]) => Response | null
      change?: Partial<SellerMandate>
    } = {},
  ) {
    type Ask = { id: string; body: Record<string, unknown>; status: Record<string, unknown> }
    const asks: Ask[] = []
    let hash: Hex | null = null
    let inbox: unknown[] = []
    const record = (a: Ask) => ({
      id: a.id,
      businessId: SELLER,
      agentKey: `0x${'11'.repeat(20)}`,
      requestedAt: String(now()),
      expiresAt: String(now() + 86_400n),
      status: a.status,
      kind: 'sale',
      terms: a.body.terms,
      reason: a.body.reason,
      basis: { sellerMandate: hash },
    })
    const u = await under({ ...RULE, ...o.change }, (path, body) => {
      if (path === SANDBOX_PATHS.serviceInbox) return json({ orders: inbox })
      // A quoted order leaves the inbox, whatever this stand-in answers the quote with, and Avow
      // marks the approval the quote's sale used as used.
      if (/service-orders\/[0-9a-f]{32}\/quote$/.test(path)) {
        inbox = []
        const units = (body.terms as { subject: { quantity: number } }).subject.quantity
        const used = asks.find(
          (a) =>
            a.status.state === 'approved' && (a.body.terms as { units: number }).units === units,
        )
        if (used) used.status = { state: 'active', at: String(now()), transaction: null }
      }
      if (path === SANDBOX_PATHS.approvalRequests) {
        const refused = o.answer?.(body, asks)
        if (refused) return refused
        const ask = { id: (asks.length + 1).toString(16).padStart(32, '0'), body, status: {} }
        ask.status = { state: 'waiting' }
        asks.push(ask)
        return json(record(ask))
      }
      const read = asks.find((a) => path === SANDBOX_PATHS.approvalRequest(a.id))
      return read ? json(record(read)) : null
    })
    hash = sellerMandateHash(u.mandate, domain)
    const { version } = await u.services.publish(draft)
    /** Decides the nth ask, as the administrator's passkey or the clock would. */
    const decide = (
      n: number,
      state: 'approved' | 'declined' | 'expired' | 'stale',
      at = now() - 60n,
    ) => {
      const ask = asks[n]
      if (!ask) throw new Error(`no ask ${n}`)
      ask.status = state === 'expired' ? { state, approvedAt: null } : { state, at: String(at) }
    }
    const quotes = (orderId: string) =>
      u.posted.filter((p) => p.path === SANDBOX_PATHS.serviceQuote(orderId)).length
    const serve = (orders: unknown[]) => {
      inbox = orders.map((order) => toWire(order))
    }
    return { ...u, version, asks, decide, quotes, serve }
  }

  /** Every step selling one order reported. */
  async function steps(
    services: Awaited<ReturnType<typeof sandboxServices>>,
    order: Parameters<Awaited<ReturnType<typeof sandboxServices>>['sell']>[0],
  ) {
    const seen: ServiceSellStep[] = []
    await services.sell(order, (step) => seen.push(step)).catch(() => {})
    return seen
  }

  const named = (order: ReturnType<typeof orderFor>, word: string) => ({
    ...order,
    orderId: id(word).slice(2, 34),
    commitmentId: id(`commitment-${word}`),
  })

  it('asks once with exactly the sale the spec names, and keeps the order open with nothing said to the buyer', async () => {
    const { services, version, asks, posted, signingKey } = await selling()
    // Four units at $50 is $200, above the $100 the mandate hands to a person.
    const order = orderFor(version, 4)
    const [step] = await steps(services, order)
    if (step?.step !== 'awaiting_approval') throw new Error('the order waits on a person')
    expect(step.first).toBe(true)
    expect(step.asked?.link).toContain(asks[0]?.id)
    const terms = serviceOfferTerms(version, 4, order.builtAt, deployment)
    const sale = saleContentOf(terms, version, { signingKey, buyer: BUYER })
    const sent = { kind: 'sale', terms: sale, reason: 'sale_needs_person' }
    const read = parseApprovalAsk(asks[0]?.body)
    expect(read.ok && read.value).toEqual(sent)
    // The order stays open: no quote, no decline, so the buyer hears nothing new.
    expect(quoted(posted, order.orderId)).toBeNull()
    expect(declinedWith(posted, order.orderId)).toBeNull()
    // Found waiting again, it's told no more and nothing more is asked.
    const [again] = await steps(services, order)
    expect(again).toMatchObject({ step: 'awaiting_approval', first: false })
    expect(asks).toHaveLength(1)
  })

  it('quotes the order once the request is approved, and uses the approval for no other order', async () => {
    const { services, version, asks, decide, quotes, posted } = await selling()
    const order = orderFor(version, 4)
    await steps(services, order)
    decide(0, 'approved')
    await steps(services, order)
    expect(quotes(order.orderId)).toBe(1)
    const quote = quoted(posted, order.orderId)
    expect(quote?.agreement.sellerMandate).toBeDefined()
    // The same buyer orders the same sale again. The approval was used, so this is a new sale,
    // asked about anew and never quoted on the first approval.
    const second = named(orderFor(version, 4), 'second-same-sale')
    const [step] = await steps(services, second)
    expect(step).toMatchObject({ step: 'awaiting_approval', first: true })
    expect(quotes(second.orderId)).toBe(0)
    expect(asks).toHaveLength(2)
  })

  it('quotes the buyer’s next order of the same sale when the first lapsed before the approval', async () => {
    const { services, version, decide, quotes } = await selling()
    await steps(services, orderFor(version, 4))
    decide(0, 'approved')
    const next = named(orderFor(version, 4), 'next-order')
    await steps(services, next)
    expect(quotes(next.orderId)).toBe(1)
  })

  it('keeps a second order from the same buyer waiting on the open ask, and asks nothing more', async () => {
    const { services, version, asks, posted } = await selling()
    await steps(services, orderFor(version, 4))
    // Three units is $150, a different sale of the same item to the same buyer.
    const second = orderFor(version, 3)
    const [step] = await steps(services, second)
    expect(step).toMatchObject({ step: 'awaiting_approval', first: true })
    expect(step?.step === 'awaiting_approval' && step.asked?.request.id).toBe(asks[0]?.id)
    expect(asks).toHaveLength(1)
    expect(declinedWith(posted, second.orderId)).toBeNull()
    // Another buyer's order is a sale of its own, with an ask of its own.
    await steps(services, orderFor(version, 4, 'sandbox-other'))
    expect(asks).toHaveLength(2)
  })

  it('asks anew for an order the approved request doesn’t cover, and quotes the one it does', async () => {
    const { services, version, asks, decide, quotes } = await selling()
    const first = orderFor(version, 4)
    const second = orderFor(version, 3)
    await steps(services, first)
    await steps(services, second)
    // The approval is for the four units asked about. It holds the waiting place no longer, so the
    // order for three asks about its own sale, as Avow takes.
    decide(0, 'approved')
    const [step] = await steps(services, second)
    expect(step).toMatchObject({ step: 'awaiting_approval', first: true })
    expect(step?.step === 'awaiting_approval' && step.asked?.request.id).toBe(asks[1]?.id)
    expect(asks[1]?.body.terms).toMatchObject({ units: 3 })
    expect(quotes(second.orderId)).toBe(0)
    await steps(services, first)
    expect(quotes(first.orderId)).toBe(1)
    expect(asks).toHaveLength(2)
  })

  it('accepts the order quoted on an approval after the same buyer orders the same sale again', async () => {
    const { services, version, asks, decide, quotes, posted } = await selling()
    const first = orderFor(version, 4)
    await steps(services, first)
    decide(0, 'approved')
    await steps(services, first)
    const quote = quoted(posted, first.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    // Before the first is funded, the buyer orders the same sale again, which is asked anew.
    const again = named(orderFor(version, 4), 'again-before-funding')
    expect(await steps(services, again)).toMatchObject([{ step: 'awaiting_approval' }])
    expect(asks).toHaveLength(2)
    expect(quotes(again.orderId)).toBe(0)
    // The buyer funds the first, which is accepted on the approval its quote used.
    const before = accepted.calls
    const reserved = {
      ...first,
      status: 'reserved',
      quote,
      reserve: { fundedIn: null, amount: dollars(100), acceptBy: first.builtAt + 900n },
    } as const
    await services.sell(reserved).catch(() => {})
    expect(accepted.calls).toBe(before + 1)
    expect(posted.some((p) => p.path === SANDBOX_PATHS.serviceAccepted(first.orderId))).toBe(true)
  })

  it('reads a state it doesn’t know in what the folder kept as none, and sells on', async () => {
    const { services, version, store, asks } = await selling()
    const order = orderFor(version, 4)
    await steps(services, order)
    const kept = JSON.parse((await store.read('sale-asks')) ?? '{}')
    kept.asks[0].state = 'misplaced'
    await store.write('sale-asks', JSON.stringify(kept))
    expect(await steps(services, order)).toMatchObject([
      { step: 'awaiting_approval', first: false },
    ])
    expect(await steps(services, orderFor(version, 3))).toMatchObject([
      { step: 'awaiting_approval', first: true },
    ])
    expect(asks).toHaveLength(1)
  })

  it('keeps a used approval until its day is over by when it was approved, whenever it was asked', async () => {
    const { services, version, decide, posted, store } = await selling()
    const order = orderFor(version, 4)
    await steps(services, order)
    decide(0, 'approved')
    await steps(services, order)
    const quote = quoted(posted, order.orderId)
    if (!quote) throw new Error('the seller quoted the order')
    const reserved = {
      ...order,
      status: 'reserved',
      quote,
      reserve: { fundedIn: null, amount: dollars(100), acceptBy: order.builtAt + 900n },
    } as const
    const age = async (askedAt: bigint, approvedAt: bigint) => {
      const kept = JSON.parse((await store.read('sale-asks')) ?? '{}')
      kept.asks[0].askedAt = String(askedAt)
      kept.asks[0].used.approvedAt = String(approvedAt)
      await store.write('sale-asks', JSON.stringify(kept))
    }
    // Asked three days ago by this clock, and approved a minute ago by Avow's, it's still kept.
    await age(now() - 3n * 86_400n, now() - 60n)
    const before = accepted.calls
    await services.sell(reserved).catch(() => {})
    expect(accepted.calls).toBe(before + 1)
    // Once its day is over it's gone, and nothing approved the sale the acceptance holds again.
    await age(now() - 60n, now() - SALE_APPROVAL_LASTS - 1n)
    await expect(services.sell(reserved)).rejects.toMatchObject({
      reason: 'approval.human_required',
    })
    expect(accepted.calls).toBe(before + 1)
  })

  it('uses an approval only while it lasts past the sale’s acceptance deadline, as Avow does', async () => {
    const { services, version, asks, decide, quotes } = await selling()
    const order = orderFor(version, 4)
    await steps(services, order)
    // Approved almost a day ago, so it lapses before the order's acceptance deadline.
    decide(0, 'approved', now() - SALE_APPROVAL_LASTS + 300n)
    expect(await steps(services, order)).toMatchObject([{ step: 'awaiting_approval' }])
    expect(quotes(order.orderId)).toBe(0)
    expect(asks).toHaveLength(2)
  })

  it('quotes the next identical order on an approval whose first quote never reached Avow', async () => {
    const { services, version, decide, quotes, store, asks } = await selling()
    const lost = orderFor(version, 4)
    await steps(services, lost)
    decide(0, 'approved')
    // The folder marked the approval used by an order whose quote never reached Avow, as after a
    // crash, so Avow still reads it approved.
    const kept = JSON.parse((await store.read('sale-asks')) ?? '{}')
    kept.asks[0].used = { orders: [lost.orderId], approvedAt: String(now() - 60n) }
    await store.write('sale-asks', JSON.stringify(kept))
    const next = named(orderFor(version, 4), 'after-a-crash')
    await steps(services, next)
    expect(quotes(next.orderId)).toBe(1)
    expect(asks).toHaveLength(1)
  })

  it('waits on its own request when Avow answers that it already waits, and asks no more', async () => {
    let lost = false
    const { services, version, asks, store, posted } = await selling({
      answer: (_, taken) =>
        lost && taken[0]
          ? json(
              {
                error: {
                  reason: 'approval_request.already_waiting',
                  requestId: taken[0].id,
                  message: 'One waits',
                },
              },
              409,
            )
          : null,
    })
    const order = orderFor(version, 4)
    await steps(services, order)
    // The folder loses what it kept, and the next order asks again.
    await store.write('sale-asks', JSON.stringify({ version: 1, asks: [] }))
    lost = true
    const next = named(orderFor(version, 4), 'after-a-loss')
    const [step] = await steps(services, next)
    expect(step).toMatchObject({
      step: 'awaiting_approval',
      link: expect.stringContaining(asks[0]?.id ?? 'no ask'),
    })
    expect(step?.step === 'awaiting_approval' && step.asked?.request.id).toBe(asks[0]?.id)
    const sent = () => posted.filter((p) => p.path === SANDBOX_PATHS.approvalRequests).length
    const before = sent()
    await steps(services, next)
    expect(sent()).toBe(before)
  })

  it('gives the link of another agent’s ask, and asks again only after a while', async () => {
    const theirs = 'ff'.repeat(16)
    const { services, version, posted } = await selling({
      answer: () =>
        json(
          {
            error: {
              reason: 'approval_request.already_waiting',
              requestId: theirs,
              message: 'One waits',
            },
          },
          409,
        ),
    })
    const order = orderFor(version, 4)
    const [step] = await steps(services, order)
    expect(step).toMatchObject({
      step: 'awaiting_approval',
      asked: null,
      link: expect.stringContaining(theirs),
      first: true,
    })
    await steps(services, order)
    expect(posted.filter((p) => p.path === SANDBOX_PATHS.approvalRequests)).toHaveLength(1)
  })

  it('holds no order on an ask made under an earlier signing key', async () => {
    const { services, version, asks, store } = await selling()
    const order = orderFor(version, 4)
    await steps(services, order)
    const kept = JSON.parse((await store.read('sale-asks')) ?? '{}')
    kept.asks[0].sale.signingKey = `0x${'44'.repeat(20)}`
    await store.write('sale-asks', JSON.stringify(kept))
    await steps(services, order)
    expect(asks).toHaveLength(2)
  })

  for (const [state, refusal] of [
    ['declined', 'approval.human_required'],
    ['expired', 'approval_request.expired'],
    ['stale', 'approval_request.stale'],
  ] as const) {
    it(`declines every order that waited once the request is ${state}, as the buyer may hear it`, async () => {
      const { services, version, decide, quotes, posted, asks } = await selling()
      const first = orderFor(version, 4)
      const second = orderFor(version, 3)
      await steps(services, first)
      await steps(services, second)
      decide(0, state)
      for (const order of [first, second]) {
        expect(await steps(services, order)).toMatchObject([{ step: 'declined', refusal }])
        expect(declinedWith(posted, order.orderId)).toBe(supplierDeclineReason(refusal))
        expect(declinedWith(posted, order.orderId)).toBe('supplier.not_authorized')
        expect(quotes(order.orderId)).toBe(0)
      }
      // Nothing asks again for an order that waited on the ask that ended.
      expect(asks).toHaveLength(1)
    })
  }

  it('declines with Avow’s reason when Avow refuses the ask, as within a day of a decline', async () => {
    const { services, version, posted } = await selling({
      answer: () =>
        json({ error: { reason: 'approval_request.cooling_down', message: 'Wait a day' } }, 429),
    })
    const order = orderFor(version, 4)
    expect(await steps(services, order)).toMatchObject([
      { step: 'declined', refusal: 'approval_request.cooling_down' },
    ])
    expect(declinedWith(posted, order.orderId)).toBe('supplier.not_authorized')
  })

  it('keeps the order open with no link when another agent of the business holds the ask', async () => {
    const { services, version, posted } = await selling({
      answer: () =>
        json({ error: { reason: 'approval_request.already_waiting', message: 'One waits' } }, 409),
    })
    const order = orderFor(version, 4)
    expect(await steps(services, order)).toEqual([
      expect.objectContaining({ step: 'awaiting_approval', asked: null, first: true }),
    ])
    expect(await steps(services, order)).toMatchObject([{ first: false }])
    expect(declinedWith(posted, order.orderId)).toBeNull()
    expect(quoted(posted, order.orderId)).toBeNull()
  })

  it('asks nothing for a sale under the amount, and quotes it at once', async () => {
    const { services, version, asks, quotes } = await selling()
    const order = orderFor(version, 2)
    await steps(services, order)
    expect(asks).toHaveLength(0)
    expect(quotes(order.orderId)).toBe(1)
  })

  it('never asks about a sale past a limit, which no approval lifts', async () => {
    const { services, version, asks, posted } = await selling()
    // Five units is past the four one order may take.
    const order = orderFor({ ...version, rules: { ...version.rules, maxPerBooking: 5 } }, 5)
    await steps(services, order)
    expect(asks).toHaveLength(0)
    expect(declinedWith(posted, order.orderId)).not.toBeNull()
  })

  it('quotes once from listen, which asks, waits and quotes on the read after the approval', async () => {
    const { services, version, asks, decide, quotes, serve } = await selling()
    const order = orderFor(version, 4)
    serve([order])
    const stop = new AbortController()
    const seen: string[] = []
    let reads = 0
    const done = services.listen({
      every: 5,
      signal: stop.signal,
      onStep: (_, step) => {
        seen.push(step.step === 'awaiting_approval' && step.first ? 'told' : step.step)
      },
      onRead: () => {
        reads += 1
        if (reads === 3) decide(0, 'approved')
        if (reads === 8) stop.abort()
      },
    })
    await done
    expect(asks).toHaveLength(1)
    expect(quotes(order.orderId)).toBe(1)
    expect(seen[0]).toBe('told')
    expect(seen.filter((s) => s === 'told')).toHaveLength(1)
    expect(seen).not.toContain('declined')
  })

  it('asks for a new order from code, with the request and link, and refuses one the mandate doesn’t hand to a person', async () => {
    const { services, version, asks } = await selling()
    const order = orderFor(version, 4)
    const outcome = await services.askToApproveSale(order)
    if (!outcome.ok) throw new Error('the ask was taken')
    expect(outcome.asked.request).toMatchObject({ id: asks[0]?.id, kind: 'sale' })
    expect(outcome.asked.link).toContain(asks[0]?.id)
    // This call sent the request, so a page for it may open. Asking again finds it waiting, sends
    // nothing and says so, so no page opens a second time.
    expect(outcome.askedNow).toBe(true)
    const again = await services.askToApproveSale(order)
    if (!again.ok) throw new Error('the ask still waits')
    expect(again.asked.request.id).toBe(outcome.asked.request.id)
    expect(again.askedNow).toBe(false)
    await expect(services.askToApproveSale(orderFor(version, 2))).rejects.toThrow(
      /doesn't hand this sale to a person/,
    )
    expect(asks).toHaveLength(1)
  })

  it('says nothing is asked where the deployment holds no seller’s mandates', async () => {
    const { store } = await seller()
    const services = await sandboxServices({ store, fetch: avow(null).fetch })
    const { version } = await services.publish(draft)
    expect(await services.askToApproveSale(orderFor(version, 4))).toEqual({
      ok: false,
      reason: 'approval_request.kind_unavailable',
      notice: `${SALE_ASKS_UNTAKEN} ${SELLER_MANDATES_OFF}`,
    })
  })

  it('keeps a job the mandate hands to a person refused as seller_mandate.job_approval_unavailable', async () => {
    const jobs = {
      category: 'compute-job',
      item: 'fine-tuning',
      minUnitPrice: dollars(100),
      maxUnitsPerOrder: 1,
      maxUnitsPerDay: 3,
    } as const
    const { store, services, signingKey, asks } = await selling({
      change: { limits: [jobs, ...mandateFor(LOCK, LOCK).limits] },
    })
    const standing = await services.sellerStanding()
    const job = {
      template: 'job/1',
      supplier: SELLER,
      work: { kind: 'fine-tuning', summary: 'Fine-tune a small model on the dataset sent' },
      compute: { gpu: 'H100', count: 1, region: 'demo' },
      currency: 'USD',
      price: dollars(200),
      rules: {
        startAfter: HOUR,
        turnaround: 2n * HOUR,
        gracePeriod: 600n,
        dailyCapacity: 3,
        lateCancellationBps: 2_000,
        noShowBps: 5_000,
      },
    } as const
    // A job's version 3 terms name the compute it runs on.
    const compute = {
      kind: 'commitment',
      chainId: deployment.chainId,
      lock: LOCK,
      commitmentId: id('the compute'),
      side: 'buyer',
      termsHash: id('the compute terms'),
    } as const
    const terms = chainedJobTerms(jobOfferTerms(job, now(), deployment), [
      { on: compute, condition: 'accepted', disclosed: 'subject' },
    ])
    const held = holdInTurn(
      store,
      standing,
      { orderId: 'ee'.repeat(16), terms, offer: null, buyer: BUYER, signingKey },
      now(),
    )
    await expect(held).rejects.toMatchObject({ reason: 'seller_mandate.job_approval_unavailable' })
    expect(asks).toHaveLength(0)
  })
})

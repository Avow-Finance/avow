import {
  type Approval,
  type AvowDomain,
  approvalDigest,
  approvalTypedData,
  type DeclineReason,
  digestOf,
  dollars,
  type FirmQuote,
  type FirmQuoteAnswerBody,
  type FirmQuoteAskStanding,
  type FundedFirmQuote,
  lockTerms,
  type Mandate,
  MESSAGE_VERSIONS,
  mandateHash,
  PASSKEY_FUNDING_KEY,
  PASSKEY_FUNDS_HEADER,
  PASSKEY_FUNDS_READ,
  proposedVersion,
  type RailState,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  type Signed,
  type SupplierAuthorization,
  type SupplierAuthorizationAnswer,
  serviceOfferTerms,
  supplierAuthorizationTypedData,
  TESTNET_DEMO_PROFILE,
  toWire,
} from '@avow-finance/spec'
import { type LockedBacking, MemoryChain } from '@avow-finance/verifier'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { avowRequests, signingRequestKey } from '../http.js'
import { type AcceptableReserve, acceptReserve, type JobAcceptanceDeps } from '../job/accept.js'
import { fundedQuoteSentence } from '../node/listen.js'
import { accountSigner, signMandate } from '../sign.js'
import { id, TOKEN } from '../test/fixture.js'
import {
  acceptFundedQuote,
  type FundedQuoteDeps,
  FundedQuoteRefused,
  fundedQuotePlace,
  fundedQuoteSelling,
} from './firm-quote-funded.js'
import { keepFirmQuote } from './firm-quote-kept.js'
import { type FirmQuoteSellingDeps, sellFirmQuote } from './firm-quote-selling.js'
import type { BargainPolicy } from './seller-bargain.js'
import { holdSale, SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import { type Quoted, readQuoted } from './service-quoted.js'
import { inTurn, memoryStore, readJson, type SandboxStore, write } from './store.js'

/*
 * A person with no business asked for 192 test H100 hours. Tinderbrook's agent signed a firm quote
 * at $2.00 an hour, and the person's passkey then set their business up and sent the reserve in one
 * transaction. No order reached Tinderbrook and it signed no agreement. Every key is made for the
 * run and held only in memory.
 */

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
/** When the seller's agent reads its funded quotes, a minute after it signed. */
const LATER = NOW + 60n
const CHAIN_ID = 42431
const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const BUYER = `sandbox-${'b0'.repeat(20)}`
const FACTORY: AvowDomain = {
  chainId: CHAIN_ID,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
const BUYER_LOCK: Address = '0x00000000000000000000000000000000000010c4'
const BUYER_DOMAIN: AvowDomain = { chainId: CHAIN_ID, verifyingContract: BUYER_LOCK }
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'
const ASK_ID = 'ab'.repeat(16)
const KEY_TX = id('the passkey put the agent key on and sent the reserve')
const COMMITMENT = id('192 test H100 hours')
const SALT: Hex = `0x${'42'.repeat(32)}`

const avow = privateKeyToAccount(generatePrivateKey())
const buyerRoot = privateKeyToAccount(generatePrivateKey())
const buyerAgent = privateKeyToAccount(generatePrivateKey())
const otherAgent = privateKeyToAccount(generatePrivateKey())
const sellerAccount = privateKeyToAccount(generatePrivateKey()).address
const signing = privateKeyToAccount(generatePrivateKey())

const listed: ServiceOfferVersion = {
  supplier: TINDERBROOK,
  item: {
    name: 'Test H100 hour',
    summary:
      'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
  },
  currency: 'USD',
  unitPrice: usd(2.2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

function sellerMandate(change: Partial<SellerMandate> = {}): SellerMandate {
  return {
    mandateId: `0x${'51'.repeat(32)}`,
    businessId: TINDERBROOK,
    account: sellerAccount.toLowerCase() as Address,
    signingKey: signing.address.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: 'Test H100 hour',
        minUnitPrice: usd(1.8),
        maxUnitsPerOrder: 200,
        maxUnitsPerDay: 1000,
      },
    ],
    maxOrderValue: dollars(3000),
    maxOutstanding: dollars(10_000),
    maxDeliveryHorizon: 7n * DAY,
    minLateCancellationBps: 2000,
    minNoShowBps: 2000,
    maxFreeCancelWindow: DAY,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: ['unitPrice'],
    approvalRule: { kind: 'never' },
    expiry: NOW + 30n * DAY,
    nonce: 1n,
    replaces: null,
    ...change,
  }
}

const inForce = (m: SellerMandate): SellerStanding =>
  ({
    state: 'in_force',
    notice: '',
    chain: { current: { hash: `0x${'5e'.repeat(32)}`, signed: { message: m } } },
  }) as unknown as SellerStanding

const QUOTING: BargainPolicy = { firmQuotes: true, acceptAt: usd(2) }

/**
 * The folder once its agent answered the buyer's ask, with the real rule and the real mandate
 * check: the quote it signed and kept, and what it said beside the answer.
 */
async function quotedFolder(o: { follows?: boolean; offer?: ServiceOfferVersion } = {}) {
  const store = memoryStore()
  const answers: { body: FirmQuoteAnswerBody; says: { followsPasskeyFunds: boolean } }[] = []
  const deps: FirmQuoteSellingDeps = {
    businessId: TINDERBROOK,
    published: async () => [o.offer ?? listed],
    sellerStanding: async () => inForce(sellerMandate()),
    signing,
    settlement: SETTLEMENT,
    factory: FACTORY,
    ...(o.follows === undefined ? {} : { followsPasskeyFunds: o.follows }),
    checkSale: async (standing, sale) =>
      holdSale(
        standing,
        {
          terms: sale.terms,
          offer: sale.offer,
          buyer: sale.buyer,
          signingKey: signing.address,
          ledger: { unitsToday: 0, outstanding: 0n },
        },
        NOW,
      ),
    answer: async (_id, body, says) => {
      answers.push({ body, says })
    },
    keep: (quote, offer) => keepFirmQuote(store, quote, offer, NOW),
    now: () => NOW,
  }
  const ask: FirmQuoteAskStanding = {
    id: ASK_ID,
    buyerKey: buyerAgent.address,
    seller: TINDERBROOK,
    ask: {
      offer: o.offer ?? listed,
      quantity: 192,
      unitPrice: usd(2),
      leadTime: HOUR,
      builtAt: NOW,
      commitmentId: COMMITMENT,
      salt: SALT,
    },
    expiresAt: NOW + 120n,
    answer: { kind: 'waiting' },
  }
  const step = await sellFirmQuote(deps, ask, QUOTING)
  if (step.step !== 'quoted')
    throw new Error(
      `the seller quoted, and it ${JSON.stringify(step, (_k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 300)}`,
    )
  return { store, quote: step.quote, answers }
}

/** The buyer's mandate its setup signed: this one seller, every reserve handed to a person. */
function buyerMandate(agentKey: Address = buyerAgent.address): Mandate {
  return {
    mandateId: id('the buyer mandate'),
    businessId: BUYER,
    agentId: 'agt_research',
    account: buyerRoot.address,
    agentKey,
    actions: ['reserve'],
    currency: 'USD',
    capPerCommitment: dollars(400),
    capOpenReserves: dollars(400),
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
    paymentLimits: [{ token: TOKEN.token, amount: dollars(400), period: DAY }],
    approvalRule: { kind: 'always' },
    expiry: NOW + 30n * DAY,
    nonce: 1n,
  }
}

/** The terms the quote fixes, as anyone builds them from the listed offer and the quote. */
const termsOf = (q: FirmQuote, offer: ServiceOfferVersion = listed) =>
  serviceOfferTerms(proposedVersion(offer, q), q.quantity, q.builtAt, SETTLEMENT)

/** Avow's approval of the reserve the passkey sent, which names the account's own key. */
function approvalOf(q: FirmQuote, m: Mandate, change: Partial<Approval> = {}): Approval {
  return {
    commitmentId: q.commitmentId,
    token: TOKEN.token,
    ...lockTerms(termsOf(q), TOKEN.decimals),
    supplier: sellerAccount,
    supplierSigner: signing.address,
    payee: PAYEE,
    termsHash: q.termsHash,
    mandateHash: mandateHash(m, BUYER_DOMAIN),
    capPerCommitment: m.capPerCommitment,
    capOpenReserves: m.capOpenReserves,
    fundingKey: PASSKEY_FUNDING_KEY,
    nonce: 1n,
    // Avow's approval never outlasts the quote.
    expiry: q.expiry < LATER + 120n ? q.expiry : LATER + 120n,
    ...change,
  }
}

/** The reserve as the buyer's lock holds it under an approval. */
function onLock(a: Approval, state: RailState, change: Partial<LockedBacking>): LockedBacking {
  return {
    state,
    token: a.token,
    amount: a.amount,
    held: a.amount,
    payee: a.payee,
    supplier: a.supplier,
    supplierSigner: a.supplierSigner,
    freeCancelBy: a.freeCancelBy,
    acceptBy: a.acceptBy,
    chargeDeadline: a.chargeDeadline,
    contestWindow: a.contestWindow,
    releaseDate: a.releaseDate,
    charges: a.charges,
    day90SupplierShareBps: a.day90SupplierShareBps,
    arbiter: a.arbiter,
    termsHash: a.termsHash,
    mandateHash: a.mandateHash,
    approvalHash: approvalDigest(a, BUYER_DOMAIN),
    fundingKey: a.fundingKey,
    reportCount: 0,
    reportKind: null,
    reportAmount: 0n,
    hasReport: false,
    contested: false,
    chargeStart: 0n,
    pausedAt: 0n,
    hasRuling: false,
    ...change,
  }
}

/** The places the folder's sales hold, kept in the store's `services` file as the SDK keeps them. */
const placesIn = (store: SandboxStore, now: bigint) => ({
  read: async (): Promise<Quoted[]> => {
    const text = await store.read('services')
    return readQuoted(text ? readJson(text, 'services') : {}, now)
  },
  change: (change: (quoted: readonly Quoted[]) => Promise<Quoted[] | null>) =>
    inTurn(store, async () => {
      const text = await store.read('services')
      const json = text ? readJson(text, 'services') : {}
      const quoted = await change(readQuoted(json, now))
      if (quoted) await write(store, 'services', toWire({ ...json, quoted }) as object)
    }),
})

interface Scene {
  folder?: Awaited<ReturnType<typeof quotedFolder>>
  standing?: () => Promise<SellerStanding>
  published?: readonly ServiceOfferVersion[]
  /** The buyer's mandate, when it's for another agent's key than the quote's. */
  mandate?: Mandate
  approval?: Partial<Approval>
  /** What the lock holds, apart from the approval's own values, or null for nothing. */
  lock?: Partial<LockedBacking> | null
  state?: RailState
  fromFactory?: boolean
  /** The quote as Avow lists it, when it differs from the one the folder kept. */
  shown?: (quote: Signed<FirmQuote>) => Signed<FirmQuote>
  now?: bigint
}

/**
 * The seller's side when it reads its funded quotes: the folder with its kept quote, the buyer's
 * lock as the chain holds it, Avow answering an authorization as the API does, and the verifier's
 * own checks before anything is signed.
 */
async function scene(o: Scene = {}) {
  const folder = o.folder ?? (await quotedFolder())
  const q = folder.quote.message
  const now = o.now ?? LATER
  const mandate = o.mandate ?? buyerMandate()
  const approval = approvalOf(q, mandate, o.approval)
  const chain = new MemoryChain(CHAIN_ID)
  chain.setLock(BUYER_LOCK, {
    fromFactory: o.fromFactory ?? true,
    account: buyerRoot.address,
    token: TOKEN.token,
    timing: TESTNET_DEMO_PROFILE.lockTiming,
  })
  if (o.lock !== null) {
    chain.setBacking(
      BUYER_LOCK,
      q.commitmentId,
      'buyer',
      onLock(approval, o.state ?? 'reserved', o.lock ?? {}),
    )
  }
  chain.setAgentKey(
    buyerRoot.address,
    mandate.agentKey,
    { active: true, expiry: null, witness: mandateHash(mandate, BUYER_DOMAIN) },
    KEY_TX,
  )
  const authorization: SupplierAuthorization = {
    commitmentId: q.commitmentId,
    termsHash: q.termsHash,
    salt: q.salt,
    amount: approval.amount,
    token: TOKEN.token,
    buyerBusinessId: BUYER,
    kybReference: 'mock-kyb-1',
    kybTestData: true,
    agentKey: mandate.agentKey,
    agentKeyAuthorizedIn: KEY_TX,
    mandateHash: mandateHash(mandate, BUYER_DOMAIN),
    payee: PAYEE,
    acceptBy: approval.acceptBy,
    chargeDeadline: approval.chargeDeadline,
    releaseDate: approval.releaseDate,
    nonce: 1n,
    expiry: now + 300n,
  }
  const envelope = { chainId: CHAIN_ID, lock: BUYER_LOCK }
  const answer = async (): Promise<SupplierAuthorizationAnswer> => ({
    ok: true,
    authorization: {
      type: 'SupplierAuthorization',
      schemaVersion: MESSAGE_VERSIONS.SupplierAuthorization,
      ...envelope,
      message: authorization,
      signature: await avow.sign({
        hash: digestOf(supplierAuthorizationTypedData(authorization, BUYER_DOMAIN)),
      }),
    },
    approval: {
      type: 'Approval',
      schemaVersion: MESSAGE_VERSIONS.Approval,
      ...envelope,
      message: approval,
      signature: await avow.sign({ hash: digestOf(approvalTypedData(approval, BUYER_DOMAIN)) }),
    },
    mandate: await signMandate(mandate, BUYER_DOMAIN, accountSigner(buyerRoot.address, buyerRoot)),
  })

  const asked: unknown[] = []
  const sent: { to: Address; data: Hex }[] = []
  const reserves: AcceptableReserve[] = []
  const accepting: JobAcceptanceDeps = {
    config: {
      chainId: CHAIN_ID,
      avowKeys: [avow.address],
      businessId: TINDERBROOK,
      payee: PAYEE,
      acceptedTokens: [TOKEN],
      profile: TESTNET_DEMO_PROFILE,
      acceptTestData: true,
      account: sellerAccount,
      signingKey: signing.address,
    },
    chain,
    dependencies: { readers: [] },
    authorize: async (c) => {
      asked.push(c)
      return answer()
    },
    signingKey: signing,
    send: async (call) => {
      sent.push(call)
      // The lock takes the acceptance, as the chain does while the call is on its way.
      chain.setBacking(BUYER_LOCK, q.commitmentId, 'buyer', onLock(approval, 'accepted', {}))
      return { transactionHash: id('the acceptance'), blockNumber: 4325n }
    },
    now: () => now,
  }
  const places = placesIn(folder.store, now)
  const told: { id: string; acceptedIn: Hex | null }[] = []
  const declined: { id: string; reason: DeclineReason }[] = []
  const deps: FundedQuoteDeps = {
    store: folder.store,
    seller: {
      businessId: TINDERBROOK,
      account: sellerAccount,
      payee: PAYEE,
      signingKey: signing.address,
    },
    published: async () => o.published ?? [listed],
    sellerStanding: o.standing ?? (async () => inForce(sellerMandate())),
    settlement: SETTLEMENT,
    chain,
    places: places.change,
    accept: (reserve) => {
      reserves.push(reserve)
      return acceptReserve(accepting, reserve)
    },
    accepted: async (id, acceptedIn) => {
      told.push({ id, acceptedIn })
    },
    decline: async (id, reason) => {
      declined.push({ id, reason })
    },
    now: () => now,
  }
  const listedQuote: FundedFirmQuote = {
    id: ASK_ID,
    quote: o.shown ? o.shown(folder.quote) : folder.quote,
    buyer: {
      businessId: BUYER,
      account: buyerRoot.address,
      lock: BUYER_LOCK,
      chainId: CHAIN_ID,
      mandateHash: mandateHash(mandate, BUYER_DOMAIN),
    },
    fundedIn: KEY_TX,
  }
  /** Nothing went to Avow, the verifier or the lock. */
  const untouched = () => {
    expect(asked).toEqual([])
    expect(sent).toEqual([])
    expect(told).toEqual([])
  }
  return {
    deps,
    listed: listedQuote,
    q,
    chain,
    approval,
    asked,
    sent,
    told,
    declined,
    reserves,
    places,
    untouched,
    run: () => acceptFundedQuote(deps, listedQuote),
  }
}

describe('a reserve the buyer’s passkey funded on a firm quote', () => {
  it('is accepted on the buyer’s lock with no order and no agreement, and Avow is told', async () => {
    const s = await scene()
    const step = await s.run()
    expect(step).toMatchObject({ step: 'accepted', acceptedIn: id('the acceptance') })
    // One call went to the buyer's lock, for an authorization asked under that lock.
    expect(s.sent).toHaveLength(1)
    expect(s.sent[0]?.to.toLowerCase()).toBe(BUYER_LOCK)
    expect(s.asked).toEqual([{ chainId: CHAIN_ID, lock: BUYER_LOCK, commitmentId: COMMITMENT }])
    expect(s.told).toEqual([{ id: ASK_ID, acceptedIn: id('the acceptance') }])
    expect(s.declined).toEqual([])
    // The sale holds one accepted place of the offer's day, with what the mandate counts.
    expect(await s.places.read()).toMatchObject([
      {
        orderId: fundedQuotePlace(COMMITMENT),
        item: 'Test H100 hour',
        accepted: true,
        sale: { units: 192, price: usd(384) },
      },
    ])
    expect(fundedQuoteSentence(ASK_ID, step)).toMatch(/accepted on the buyer's lock/)
  })

  it('hands the verifier its own terms, built from the kept quote and the offer it publishes', async () => {
    const s = await scene()
    await s.run()
    expect(s.reserves).toHaveLength(1)
    expect(toWire(s.reserves[0]?.terms)).toEqual(toWire(termsOf(s.q)))
    expect(s.reserves[0]?.agreed).toEqual({
      commitmentId: COMMITMENT,
      termsHash: s.q.termsHash,
      category: SERVICE_CATEGORY,
      buyerBusinessId: BUYER,
      mandateHash: s.listed.buyer.mandateHash,
    })
  })

  it('is accepted once, however often Avow lists it', async () => {
    const s = await scene()
    await s.run()
    const again = await s.run()
    // The second read finds the acceptance on the lock, signs nothing and tells Avow again.
    expect(again).toMatchObject({ step: 'accepted', acceptedIn: null })
    expect(s.sent).toHaveLength(1)
    expect(s.asked).toHaveLength(1)
    expect(await s.places.read()).toHaveLength(1)
    expect(s.told.at(-1)).toEqual({ id: ASK_ID, acceptedIn: null })
  })
})

describe('the seller’s mandate at acceptance, with the buyer known', () => {
  it('declines a buyer the mandate won’t deal with, which the quote couldn’t know', async () => {
    const s = await scene({
      standing: async () => inForce(sellerMandate({ excludedBuyers: [BUYER] })),
    })
    const step = await s.run()
    // The spec passes this one refusal on to the buyer as it is.
    expect(step).toMatchObject({
      step: 'declined',
      reason: 'counterparty.not_eligible',
      refusal: null,
    })
    expect(s.declined).toEqual([{ id: ASK_ID, reason: 'counterparty.not_eligible' }])
    s.untouched()
    expect(await s.places.read()).toEqual([])
  })

  it('declines under a mandate replaced since the quote, and the buyer hears no limit', async () => {
    const raised = sellerMandate({
      limits: [
        {
          category: SERVICE_CATEGORY,
          item: 'Test H100 hour',
          minUnitPrice: usd(2.1),
          maxUnitsPerOrder: 200,
          maxUnitsPerDay: 1000,
        },
      ],
    })
    const s = await scene({ standing: async () => inForce(raised) })
    const step = await s.run()
    expect(step).toMatchObject({ step: 'declined', reason: 'supplier.not_authorized' })
    if (step.step !== 'declined') throw new Error('declined')
    // The agent keeps its own reason, and only the agent.
    expect(step.refusal).toMatch(/^seller_mandate\./)
    expect(s.declined).toEqual([{ id: ASK_ID, reason: 'supplier.not_authorized' }])
    s.untouched()
    expect(fundedQuoteSentence(ASK_ID, step)).toMatch(/stays on the buyer's lock/)
  })

  it('declines a price the mandate no longer lets the agent move', async () => {
    const s = await scene({ standing: async () => inForce(sellerMandate({ negotiable: [] })) })
    const step = await s.run()
    expect(step).toMatchObject({
      step: 'declined',
      reason: 'supplier.not_authorized',
      refusal: 'seller_mandate.term_not_negotiable',
    })
    s.untouched()
  })

  it('counts what the folder already sold today against the mandate', async () => {
    const folder = await quotedFolder()
    // 900 units of the item accepted today leave 100 of the mandate's 1,000 a day.
    await placesIn(folder.store, LATER).change(async () => [
      {
        orderId: 'an-earlier-order',
        item: 'Test H100 hour',
        at: LATER - 600n,
        until: LATER + HOUR,
        accepted: true,
        hashes: [],
        sale: { units: 900, price: usd(1800), deliverBy: LATER + DAY },
      },
    ])
    const s = await scene({ folder })
    const step = await s.run()
    expect(step).toMatchObject({
      step: 'declined',
      reason: 'supplier.not_authorized',
      refusal: 'seller_mandate.over_daily_units',
    })
    s.untouched()
  })

  it.each([
    [
      'a revoked key',
      async () => {
        throw new SellerMandateRefusal('seller_mandate.revoked', 'chain')
      },
    ],
    [
      'mandates that don’t read as one chain',
      async () => {
        throw new SellerMandateRefusal('seller_mandate.chain_mismatch', 'chain')
      },
    ],
    ['no mandate where Avow holds them', async () => ({ state: 'missing', notice: '' }) as const],
  ] as const)('accepts nothing and sends nothing with %s', async (_name, standing) => {
    const s = await scene({ standing: standing as () => Promise<SellerStanding> })
    await expect(s.run()).rejects.toBeInstanceOf(SellerMandateRefusal)
    s.untouched()
    // Not even a decline, as for an order.
    expect(s.declined).toEqual([])
    expect(await s.places.read()).toEqual([])
  })

  it('sells with its key as its only limit where the deployment holds no seller’s mandates', async () => {
    const s = await scene({ standing: async () => ({ state: 'off', notice: '' }) })
    expect(await s.run()).toMatchObject({ step: 'accepted' })
  })
})

describe('what the agent accepts', () => {
  it('leaves a quote this folder never kept', async () => {
    const other = await quotedFolder()
    const s = await scene({ folder: { ...other, store: memoryStore() } })
    expect(await s.run()).toEqual({ step: 'left', why: 'not_kept' })
    s.untouched()
    expect(s.declined).toEqual([])
  })

  it('leaves a quote Avow lists with anything changed from the kept one', async () => {
    const s = await scene({
      shown: (quote) => ({ ...quote, message: { ...quote.message, unitPrice: usd(1.9) } }),
    })
    expect(await s.run()).toEqual({ step: 'left', why: 'not_kept' })
    s.untouched()
  })

  it('reads the lock itself, and leaves a quote Avow lists as funded when the lock holds nothing', async () => {
    const s = await scene({ lock: null })
    expect(await s.run()).toEqual({ step: 'left', why: 'not_on_lock' })
    s.untouched()
    expect(s.declined).toEqual([])
  })

  it('leaves a lock no factory the SDK trusts made', async () => {
    const s = await scene({ fromFactory: false })
    expect(await s.run()).toEqual({ step: 'left', why: 'not_on_lock' })
    s.untouched()
  })

  it.each([
    ['another terms hash', { termsHash: id('other terms') }],
    ['another payee', { payee: '0x000000000000000000000000000000000000dead' as Address }],
    ['another supplier', { supplier: '0x000000000000000000000000000000000000dead' as Address }],
    ['another signing key', { supplierSigner: otherAgent.address }],
    ['a reserve an agent’s key sent', { fundingKey: buyerAgent.address }],
  ] as const)('leaves a reserve under the commitment id with %s', async (_name, change) => {
    const s = await scene({ lock: change })
    expect(await s.run()).toEqual({ step: 'left', why: 'other_reserve' })
    s.untouched()
    expect(await s.places.read()).toEqual([])
  })

  it.each([
    ['another amount', { amount: 1n, held: 1n }],
    ['a later acceptance deadline', { acceptBy: NOW + 30n * DAY }],
    ['a later release', { releaseDate: NOW + 300n * DAY }],
  ] as const)(
    'signs nothing for a reserve with %s than the quote’s terms take',
    async (_name, change) => {
      const s = await scene({ lock: change })
      const refused = await s.run().catch((error: unknown) => error)
      expect(refused).toBeInstanceOf(FundedQuoteRefused)
      expect(refused).toMatchObject({ code: 'chain.reserve_mismatch', layer: 'service' })
      expect(s.sent).toEqual([])
      expect(s.told).toEqual([])
      // A refusal that may pass later is no decline.
      expect(s.declined).toEqual([])
    },
  )

  it('accepts a reserve that landed while the quote stood, read after the quote ended', async () => {
    const folder = await quotedFolder()
    // The lock took the reserve under an approval that ended with the quote, so by the chain's
    // own time it landed on a standing quote, whatever this agent's clock says when it reads.
    const s = await scene({ folder, now: folder.quote.message.expiry + 30n })
    expect(await s.run()).toMatchObject({ step: 'accepted' })
    expect(s.sent).toHaveLength(1)
  })

  it('leaves a reserve that was released or cancelled', async () => {
    const s = await scene({ state: 'released' })
    expect(await s.run()).toEqual({ step: 'left', why: 'not_reserved' })
    s.untouched()
  })

  it('signs nothing when the approval the lock holds outlasts the quote', async () => {
    const folder = await quotedFolder()
    const s = await scene({ folder, approval: { expiry: folder.quote.message.expiry + 1n } })
    const refused = await s.run().catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'firm_quote.expired', layer: 'service' })
    expect(s.sent).toEqual([])
  })

  it('signs nothing for a buyer whose agent key isn’t the one the quote was signed for', async () => {
    const s = await scene({ mandate: buyerMandate(otherAgent.address) })
    const refused = await s.run().catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'firm_quote.mismatch', layer: 'service' })
    expect(s.sent).toEqual([])
    expect(s.told).toEqual([])
  })

  it('declines when the folder no longer publishes the offer', async () => {
    const s = await scene({ published: [] })
    expect(await s.run()).toMatchObject({ step: 'declined', reason: 'offer.withdrawn' })
    s.untouched()
  })

  it('declines when the folder replaced the offer version', async () => {
    const s = await scene({ published: [{ ...listed, unitPrice: usd(2.5) }] })
    expect(await s.run()).toMatchObject({ step: 'declined', reason: 'offer.superseded' })
    expect(s.declined).toEqual([{ id: ASK_ID, reason: 'offer.superseded' }])
    s.untouched()
  })

  it('declines once the offer’s day is full', async () => {
    const one = { ...listed, rules: { ...listed.rules, dailyCapacity: 1 } }
    const folder = await quotedFolder({ offer: one })
    await placesIn(folder.store, LATER).change(async () => [
      {
        orderId: 'an-earlier-order',
        item: 'Test H100 hour',
        at: LATER - 600n,
        until: LATER + HOUR,
        accepted: true,
        hashes: [],
        sale: { units: 1, price: usd(2.2), deliverBy: LATER + DAY },
      },
    ])
    const s = await scene({ folder, published: [one] })
    const step = await s.run()
    expect(step).toMatchObject({ step: 'declined', reason: 'capacity.exhausted', refusal: null })
    s.untouched()
    expect(await s.places.read()).toHaveLength(1)
  })
})

describe('a firm quote’s answer', () => {
  it('says the agent follows a funded quote only when it does, and only with a quote', async () => {
    const following = await quotedFolder({ follows: true })
    expect(following.answers).toHaveLength(1)
    expect(following.answers[0]?.says).toEqual({ followsPasskeyFunds: true })
    expect(following.answers[0]?.body).toHaveProperty('quote')
    // An agent that answers one ask and stops never reads a funded quote, so it doesn't say so.
    const once = await quotedFolder()
    expect(once.answers[0]?.says).toEqual({ followsPasskeyFunds: false })
  })
})

describe('the selling agent’s requests to Avow', () => {
  const API = 'https://api.testnet.avow.finance'
  const SELLER_LOCK: Address = '0x00000000000000000000000000000000000010c6'
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  /** A stand-in for Avow that records each request's path, body and passkey-funds header. */
  function avowAt(funded: (() => unknown) | null) {
    const posted: { path: string; body: unknown; follows: string | null }[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      posted.push({
        path,
        body: JSON.parse(
          typeof init?.body === 'string'
            ? init.body
            : new TextDecoder().decode(init?.body as Uint8Array),
        ),
        follows: new Headers(init?.headers).get(PASSKEY_FUNDS_HEADER),
      })
      if (path === SANDBOX_PATHS.firmQuoteFunded) {
        return funded
          ? json(funded())
          : json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
      }
      return json({})
    }) as typeof globalThis.fetch
    return { fetch, posted }
  }

  async function wired(funded: (() => unknown) | null, published?: ServiceOfferVersion[]) {
    const s = await scene(published ? { published } : {})
    const { fetch, posted } = avowAt(funded)
    const selling = fundedQuoteSelling({
      context: {
        needSupplier: () => ({
          asSupplier: avowRequests({ baseUrl: API, key: signingRequestKey(signing), fetch }),
          signing,
          supplier: {
            signingKey: '0x',
            profile: {
              businessId: TINDERBROOK,
              account: sellerAccount,
              payee: PAYEE,
              signingKey: signing.address,
            },
            business: {},
          } as never,
        }),
        acceptReserve: s.deps.accept,
        chain: s.chain,
        send: fetch,
        deployment: { apiUrl: API } as never,
        domain: { chainId: CHAIN_ID, verifyingContract: SELLER_LOCK },
      },
      store: s.deps.store,
      published: s.deps.published,
      sellerStanding: s.deps.sellerStanding,
      settlement: SETTLEMENT,
      places: s.deps.places,
      now: s.deps.now,
    })
    return { s, selling, posted }
  }

  it('say the agent follows a funded quote in the header, on the request made for that', async () => {
    const { selling, posted } = await wired(null)
    await selling.sayingItFollows({
      domain: { chainId: CHAIN_ID, verifyingContract: SELLER_LOCK },
      path: SANDBOX_PATHS.firmQuoteAnswer(ASK_ID),
      body: {},
      read: (value) => ({ ok: true, value }),
    })
    expect(posted.at(-1)).toMatchObject({
      path: SANDBOX_PATHS.firmQuoteAnswer(ASK_ID),
      follows: PASSKEY_FUNDS_READ,
    })
  })

  it('read nothing as funded on a deployment with no such route', async () => {
    const { selling, posted } = await wired(null)
    expect(await selling.funded()).toEqual([])
    // Reading the list says nothing about following a funded quote.
    expect(posted.at(-1)?.follows).toBeNull()
  })

  it('read the funded list, accept what it names and tell Avow at the quote’s own path', async () => {
    let listed: unknown = null
    const { s, selling, posted } = await wired(() => ({ funded: [listed] }))
    listed = toWire(s.listed)
    const [read] = await selling.funded()
    if (!read) throw new Error('Avow listed one funded quote')
    expect(await selling.accept(read)).toMatchObject({ step: 'accepted' })
    expect(s.sent).toHaveLength(1)
    expect(posted.at(-1)).toMatchObject({
      path: SANDBOX_PATHS.firmQuoteFundedAccepted(ASK_ID),
      body: { acceptedIn: id('the acceptance') },
    })
  })

  it('tell Avow a decline at the quote’s own path, with the reason alone', async () => {
    const { s, selling, posted } = await wired(null, [])
    expect(await selling.accept(s.listed)).toMatchObject({
      step: 'declined',
      reason: 'offer.withdrawn',
    })
    expect(posted.at(-1)).toMatchObject({
      path: SANDBOX_PATHS.firmQuoteFundedDecline(ASK_ID),
      body: { reason: 'offer.withdrawn' },
    })
  })
})

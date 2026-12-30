import {
  dollars,
  encodeApiBody,
  enforceableTerms,
  NO_SETUP_CEILINGS,
  pairingCode,
  SANDBOX_PATHS,
  SETUP_BOOKING_REFRESH_HEADER,
  SETUP_BOOKING_REFRESH_READ,
  SETUP_CANCELLATION_HEADER,
  SETUP_JOIN_HEADER,
  SETUP_MOVE_READ,
  type ServiceOfferVersion,
  type SetupBooking,
  type SetupCeilings,
  sandboxBusinessId,
  serviceOfferTerms,
  setupAskJson,
  setupBudgetEnd,
  setupSigningKeyDigest,
  termsHash,
  verifyApiRequest,
} from '@avow-finance/spec'
import { isAddressEqual, recoverAddress } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { setup as wantSetup } from '../test/quoted-want.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { approvalLink } from './connect.js'
import { sandboxMandate } from './mandate.js'
import { type SetupEvent, type SetupProposal, SetupStillOpen } from './setup-request.js'
import { loadAgentItem, memoryStore } from './store.js'
import { momentWords } from './time-words.js'

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    // A balance read finds the signing key funded, and every other read finds the business's lock.
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === 'balanceOf' ? 10n ** 18n : LOCK,
    getCode: async () => '0x6080',
  }),
}))

const {
  setUpAvow,
  setupLandedSentence,
  readSetupStanding,
  cancelSetup,
  savedSetup,
  setupLink,
  setupLinkWaitsSentence,
  readSetupCeilings,
  SetupBusinessNeeded,
  SetupChoicesUnread,
  SetupProposalRefused,
} = await import('./setup-request.js')

const root = Account.fromSecp256k1(generatePrivateKey())
const BUSINESS = sandboxBusinessId(root.address)
const NOW = BigInt(Math.floor(Date.now() / 1000))
const wire = (value: unknown) => JSON.parse(new TextDecoder().decode(encodeApiBody(value)))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const proposal = {
  business: { legalName: 'Acme Robotics', country: 'JP' },
  label: 'Research agent',
  buyer: {
    suppliers: [supplier.id],
    capPerCommitment: dollars(50),
    capOpenReserves: dollars(200),
    pricePeriodLimit: null,
    expiry: NOW + 30n * 86_400n,
  },
  seller: null,
  reasons: {
    buyer: {
      suppliers: 'The task books GPUs from the demo supplier',
      capPerCommitment: 'One run costs about $40',
      capOpenReserves: 'Four runs at once at most',
      expiry: 'The project ends this month',
    },
    seller: null,
  },
}

/** What a selling agent proposes beside its buyer's mandate, without the signing key it makes. */
const sellerTerms = {
  currency: 'USD',
  limits: [
    {
      category: 'service',
      item: null,
      minUnitPrice: 40_000_000n,
      maxUnitsPerOrder: 4,
      maxUnitsPerDay: 10,
    },
  ],
  maxOrderValue: 500_000_000n,
  maxOutstanding: 2_000_000_000n,
  maxDeliveryHorizon: 604_800n,
  minLateCancellationBps: 2000,
  minNoShowBps: 5000,
  maxFreeCancelWindow: 5_400n,
  buyers: [],
  excludedBuyers: [],
  excludedCountries: [],
  requiresBusinessCheck: false,
  negotiable: [],
  approvalRule: { kind: 'never' },
  expiry: NOW + 30n * 86_400n,
} as const

/** The seller's part of a proposal, with lists of its own. */
const sellerProposed = () => ({
  ...sellerTerms,
  limits: [...sellerTerms.limits],
  negotiable: [],
  buyers: [],
  excludedBuyers: [],
  excludedCountries: [],
})

/**
 * Avow as an agent starting a setup sees it. A setup waits for `activeAfter` reads, then reads as
 * active for the business, and the business then answers the agent's ask with its approval.
 */
function avow(
  o: {
    /** The person allowed the booking for a business they already had. */
    joined?: boolean
    activeAfter?: number
    /** How the setup ends, where `moved` is its person signing in to a business they have. */
    end?: 'expired' | 'cancelled' | 'failed' | 'moved'
    reworded?: boolean
    /** The ceilings Avow publishes, or none, as a deployment from before them answers. */
    ceilings?: SetupCeilings
    /** Whether Avow says it takes a budget, or nothing, as a deployment from before budgets. */
    budgets?: boolean
    /** Whether Avow says it takes a setup with no business name or country. */
    businessOptional?: boolean
    /** Whether Avow says its pages show a price to ask above. */
    askAbovePrice?: boolean
    /** Whether Avow says it takes an agent that only sells. */
    sellerOnly?: boolean
    /** The option the setup's page asks to refresh, said with every answer. */
    refreshes?: string
  } = {},
) {
  const asks: { body: unknown; signer: string; lock: string }[] = []
  // The asks of the request a moved setup left, which an approval binds on the second.
  const openAsks: { body: Record<string, unknown>; signer: string; lock: string }[] = []
  const reads: string[] = []
  const signed = (path: string, init: RequestInit) => {
    const checked = verifyApiRequest({
      audience: deployment.apiUrl,
      chainId: deployment.chainId,
      method: 'POST',
      path,
      body: init.body as Uint8Array,
      authorization: new Headers(init.headers).get('authorization'),
    })
    if (!checked.ok) throw new Error(checked.reason)
    return checked.value.credentials
  }
  let request: Record<string, unknown> | null = null
  let state: Record<string, unknown> = { state: 'waiting' }
  // What each signed request said in the header asking why a setup was cancelled.
  const heard: (string | undefined)[] = []
  // What each signed request said in the header asking where a booking stands for refreshing.
  const heardRefresh: (string | undefined)[] = []
  const heardJoin: (string | undefined)[] = []
  // The refreshes sent, which a deployment from before them has no route for.
  const refreshes: unknown[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.setupCeilings && o.ceilings) return json(wire(o.ceilings))
    if (
      path === SANDBOX_PATHS.setupChoices &&
      [o.budgets, o.businessOptional, o.askAbovePrice, o.sellerOnly].some(
        (said) => said !== undefined,
      )
    ) {
      return json({
        budget: o.budgets ?? false,
        ...(o.businessOptional === undefined ? {} : { businessOptional: o.businessOptional }),
        ...(o.askAbovePrice === undefined ? {} : { askAbovePrice: o.askAbovePrice }),
        ...(o.sellerOnly === undefined ? {} : { sellerOnly: o.sellerOnly }),
      })
    }
    if (path === SANDBOX_PATHS.supplier(BUSINESS)) {
      const held = asks.at(-1)?.body as { terms: { seller: { signingKey: string } | null } }
      return json({
        businessId: BUSINESS,
        account: root.address.toLowerCase(),
        payee: root.address.toLowerCase(),
        signingKey: held.terms.seller?.signingKey ?? root.address.toLowerCase(),
      })
    }
    if (!init?.body) return json({ error: { reason: 'request.invalid' } }, 404)
    heard.push((init.headers as Record<string, string>)[SETUP_CANCELLATION_HEADER])
    if (path.startsWith(SANDBOX_PATHS.setupRequests)) {
      heardRefresh.push((init.headers as Record<string, string>)[SETUP_BOOKING_REFRESH_HEADER])
      heardJoin.push((init.headers as Record<string, string>)[SETUP_JOIN_HEADER])
    }
    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
    if (path === SANDBOX_PATHS.setupRequests) {
      const { signer, lock } = signed(path, init)
      asks.push({ body, signer, lock })
      if (!setupAskJson.safeParse(body).success) {
        return json({ error: { reason: 'message.invalid' } }, 400)
      }
      // A new key's ask is a new setup, which waits afresh, and so is an ask after the last ended
      // without being carried out, under a request of its own.
      const ended = state.state === 'expired' || state.state === 'cancelled'
      if (request && (request.agentKey !== signer.toLowerCase() || ended)) {
        request = null
        state = { state: 'waiting' }
        reads.length = 0
      }
      request ??= {
        id: (ended ? 'cd' : 'ab').repeat(16),
        kind: 'setup',
        businessId: null,
        agentKey: signer.toLowerCase(),
        terms: o.reworded ? { ...body.terms, label: 'Another agent' } : body.terms,
        reason: 'new_business',
        basis: { mandate: null },
        requestedAt: String(NOW),
        expiresAt: String(NOW + 1800n),
        ...(o.refreshes
          ? { bookingRefresh: { revision: 0, wanted: true, option: o.refreshes } }
          : {}),
      }
      return json({ ...request, status: state })
    }
    if (request && path === SANDBOX_PATHS.setupRequest(request.id as string)) {
      signed(path, init)
      reads.push(path)
      if (reads.length >= (o.activeAfter ?? 1)) {
        state = o.end
          ? o.end === 'failed'
            ? { state: 'failed', at: String(NOW), reason: 'setup.business_exists' }
            : o.end === 'moved'
              ? { state: 'cancelled', at: String(NOW), reason: 'setup.moved_to_connect' }
              : {
                  state: o.end,
                  ...(o.end === 'expired' ? { approvedAt: null } : { at: String(NOW) }),
                }
          : { state: 'active', at: String(NOW), transaction: `0x${'ab'.repeat(32)}` }
      }
      const businessId = state.state === 'active' ? BUSINESS : null
      const joined = o.joined && businessId ? { joined: true } : {}
      return json({ ...request, businessId, status: state, ...joined })
    }
    if (request && path === SANDBOX_PATHS.setupBookingRefresh(request.id as string)) {
      signed(path, init)
      refreshes.push(body)
      return json({ error: { reason: 'request.invalid', message: 'There is no such route' } }, 404)
    }
    if (request && path === SANDBOX_PATHS.setupCancel(request.id as string)) {
      signed(path, init)
      state = { state: 'cancelled', at: String(NOW) }
      return json({ ...request, status: state })
    }
    if (path === SANDBOX_PATHS.openAgentRequests) {
      const { signer, lock } = signed(path, init)
      openAsks.push({ body, signer, lock })
      return json({
        agentKey: signer.toLowerCase(),
        label: body.label,
        pairingCode: pairingCode(signer),
        requestedAt: String(NOW),
        expiresAt: String(NOW + 3600n),
        signingKey: body.signingKey ?? null,
        ...(openAsks.length < 2 ? { state: 'open' } : { state: 'bound', businessId: BUSINESS }),
      })
    }
    if (path === SANDBOX_PATHS.agentRequests) {
      const agentKey = signed(path, init).signer
      const message = sandboxMandate({
        businessId: BUSINESS,
        agentId: 'agt_research',
        account: root.address,
        agentKey,
        suppliers: [supplier.id],
        token: TOKEN,
        capPerCommitment: dollars(50),
        capOpenReserves: dollars(200),
        dailyLimit: dollars(1000),
        expiry: NOW + 86_400n,
      })
      const mandate = await signMandate(message, domain, accountSigner(root.address, root))
      return json({
        businessId: BUSINESS,
        agentKey: agentKey.toLowerCase(),
        lock: LOCK.toLowerCase(),
        label: 'Research agent',
        pairingCode: pairingCode(agentKey),
        requestedAt: String(NOW),
        expiresAt: String(NOW + 3600n),
        signingKey: (body as { signingKey?: string }).signingKey ?? null,
        state: 'approved',
        approval: wire({ mandate, keyAuthorizedIn: `0x${'ab'.repeat(32)}` }),
        supplierRegistration: null,
      })
    }
    if (path === '/v1/enrollments') {
      const m = body.mandate.message
      return json({
        businessId: m.businessId,
        agentId: m.agentId,
        agentKey: m.agentKey,
        mandateHash: `0x${'cd'.repeat(32)}`,
      })
    }
    return json({ error: { reason: 'request.invalid' } }, 404)
  }) as typeof globalThis.fetch
  return { fetch, asks, reads, heard, heardRefresh, heardJoin, refreshes, openAsks }
}

describe('a setup its person allowed for a business they already have', () => {
  const landed = async (joined: boolean) => {
    const world = avow({ joined })
    const events: SetupEvent[] = []
    const item = await setUpAvow({
      proposal,
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => events.push(e),
    })
    return { world, item, active: events.find((e) => e.type === 'active') }
  }

  it('says it joined that business and picks up its authority there', async () => {
    const { item, active, world } = await landed(true)
    expect(active).toEqual({ type: 'active', businessId: BUSINESS, joined: true })
    expect(item.mandate.message.businessId).toBe(BUSINESS)
    // It never asks the business again as an agent that connects does.
    expect(world.openAsks).toEqual([])
  })

  it('is told apart from one that made its business', async () => {
    const { active } = await landed(false)
    expect(active).toEqual({ type: 'active', businessId: BUSINESS, joined: false })
    const at = { businessId: BUSINESS }
    expect(setupLandedSentence({ ...at, joined: false })).toBe(`Set up ${BUSINESS}.`)
    expect(setupLandedSentence({ ...at, joined: true })).not.toMatch(/Set up/)
  })

  it('is asked for on every call, since Avow lets a business join only an SDK that hears it', async () => {
    const { world } = await landed(true)
    expect(world.heardJoin.length).toBeGreaterThan(1)
    expect(new Set(world.heardJoin)).toEqual(new Set(['booking']))
  })
})

describe('a setup that asks above a price', () => {
  const asking = (inPeriod: bigint) => ({
    ...proposal,
    buyer: proposal.buyer && {
      ...proposal.buyer,
      pricePeriodLimit: { amount: inPeriod, period: 7n * 86_400n },
      approvalAbovePrice: 400_000_000n,
    },
    reasons: {
      ...proposal.reasons,
      buyer: proposal.reasons.buyer && {
        ...proposal.reasons.buyer,
        pricePeriodLimit: 'You said $1,200 a week',
        approvalAbovePrice: 'You asked to hear about anything above $400',
      },
    },
  })
  const send = (world: ReturnType<typeof avow>, inPeriod = 1_200_000_000n) =>
    setUpAvow({
      proposal: asking(inPeriod),
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
    })

  it('is sent where Avow says its pages show it', async () => {
    const world = avow({ askAbovePrice: true })
    await send(world)
    expect(world.asks[0]?.body).toMatchObject({
      terms: {
        buyer: { approvalAbovePrice: '400000000' },
        readsMandateVersions: ['1', '2', '3', '4', '5'],
      },
    })
  })

  it('says which mandates the agent reads wherever Avow asks, and nowhere else', async () => {
    for (const askAbovePrice of [true, false]) {
      const world = avow({ askAbovePrice })
      await setUpAvow({ proposal, store: memoryStore(), fetch: world.fetch, pollEvery: 1 })
      const { terms } = setupAskJson.parse(world.asks[0]?.body)
      expect(terms.readsMandateVersions).toEqual(
        askAbovePrice ? ['1', '2', '3', '4', '5'] : undefined,
      )
    }
  })

  it('stops before anything is sent where Avow does not, or where it could never ask', async () => {
    for (const says of [{ askAbovePrice: false }, {}, { budgets: true }]) {
      const world = avow(says)
      await expect(send(world)).rejects.toMatchObject({
        reason: 'approval_request.kind_unavailable',
      })
      expect(world.asks).toHaveLength(0)
    }
    const world = avow({ askAbovePrice: true })
    await expect(send(world, 400_000_000n)).rejects.toThrow(/could never ask you/)
    expect(world.asks).toHaveLength(0)
  })
})

describe("a setup that leaves out the business's name or country", () => {
  it('is sent as it is where Avow takes one, and is told with no name for a setup with no booking', async () => {
    const world = avow({ businessOptional: true })
    const names: (string | null)[] = []
    await setUpAvow({
      proposal: { ...proposal, business: {} },
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => {
        if (e.type === 'asked') names.push(e.businessName)
      },
    })
    expect(world.asks[0]?.body).toMatchObject({ terms: { business: {} } })
    const sent = setupAskJson.parse(world.asks[0]?.body)
    expect(sent.terms.business).toEqual({})
    expect(names).toEqual([null])
  })

  it('is named, while still open, only as its page names it', () => {
    const open = (state: string, terms: object) =>
      new SetupStillOpen({
        request: {
          id: 'ab'.repeat(16),
          status: { state },
          expiresAt: NOW,
          terms: { business: {}, ...terms },
        },
        link: 'https://example.test/#setup-x',
        pairingCode: 'AB-12',
      } as never).message
    expect(open('waiting', { booking: {} })).toContain('setting up "Test business ABAB"')
    expect(open('waiting', {})).toContain('setting up a new business')
    // The name the person approved can be another than the page offered.
    expect(open('executing', { booking: {} })).toContain('Avow is setting up a new business for it')
  })

  it('stops before a key is made or anything is sent where Avow needs them, naming what', async () => {
    // One says it needs them, one has no choices to say, and one says nothing of this one.
    for (const says of [{ businessOptional: false }, {}, { budgets: true }]) {
      const store = memoryStore()
      const world = avow(says)
      const refused = setUpAvow({
        proposal: { ...proposal, business: { legalName: 'Acme Robotics' } },
        store,
        fetch: world.fetch,
        pollEvery: 1,
      })
      await expect(refused).rejects.toBeInstanceOf(SetupBusinessNeeded)
      await expect(refused).rejects.toMatchObject({ missing: ['country'] })
      await expect(refused).rejects.toThrow(/Ask your person for the business's country/)
      expect(world.asks).toHaveLength(0)
      expect(await savedSetup(store)).toBeNull()
    }
  })

  it('says a failed read failed, and never that Avow needs them', async () => {
    const world = avow({ businessOptional: true })
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === SANDBOX_PATHS.setupChoices) throw new Error('offline')
      return world.fetch(input, init)
    }) as typeof globalThis.fetch
    const store = memoryStore()
    const refused = setUpAvow({ proposal: { ...proposal, business: {} }, store, fetch })
    await expect(refused).rejects.toBeInstanceOf(SetupChoicesUnread)
    expect(world.asks).toHaveLength(0)
    expect(await savedSetup(store)).toBeNull()
    // A setup that names both needs nothing of the answer, so it goes ahead.
    await setUpAvow({ proposal, store: memoryStore(), fetch, pollEvery: 1 })
    expect(world.asks).toHaveLength(1)
  })

  it("needs both beside a seller's mandate, wherever it is sent", async () => {
    const world = avow({ businessOptional: true })
    const refused = setUpAvow({
      proposal: {
        ...proposal,
        business: {},
        seller: sellerProposed(),
        reasons: { ...proposal.reasons, seller: { terms: 'It sells eval runs' } },
      },
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
    })
    await expect(refused).rejects.toMatchObject({ missing: ['legalName', 'country'] })
    expect(world.asks).toHaveLength(0)
  })
})

describe('a setup for an agent that only sells', () => {
  const selling = () => ({
    ...proposal,
    buyer: null,
    seller: sellerProposed(),
    reasons: { buyer: null, seller: { terms: 'It sells eval runs' } },
  })

  it("asks with a seller's mandate and no buyer's where Avow says it takes one", async () => {
    const world = avow({ sellerOnly: true, activeAfter: 99 })
    const stop = new AbortController()
    await expect(
      setUpAvow({
        proposal: selling(),
        store: memoryStore(),
        fetch: world.fetch,
        pollEvery: 1,
        signal: stop.signal,
        onEvent: (e) => e.type === 'waiting' && stop.abort(new Error('Enough')),
      }),
    ).rejects.toThrow('Enough')
    expect(world.asks[0]?.body).toMatchObject({
      terms: { buyer: null, seller: { currency: 'USD' } },
      signingKeyProof: expect.stringMatching(/^0x/),
    })
  })

  it('makes no key and sends nothing anywhere else', async () => {
    for (const says of [{}, { budgets: true }, { sellerOnly: false }]) {
      const store = memoryStore()
      const world = avow(says)
      await expect(
        setUpAvow({ proposal: selling(), store, fetch: world.fetch, pollEvery: 1 }),
      ).rejects.toMatchObject({ reason: 'setup.buyer_required' })
      expect(world.asks).toHaveLength(0)
      expect(await savedSetup(store)).toBeNull()
    }
  })
})

describe("the deployment's ceilings", () => {
  const ceilings: SetupCeilings = {
    capPerCommitment: dollars(100),
    capOpenReserves: dollars(1000),
    lifetime: 90n * 86_400n,
    dailyLimit: dollars(1000),
    maxOrderValue: dollars(100),
    maxOutstanding: dollars(1000),
    sellerLifetime: 90n * 86_400n,
  }

  it('reads them from Avow, and reads none from a deployment that publishes none', async () => {
    expect(await readSetupCeilings(deployment, avow({ ceilings }).fetch)).toEqual(ceilings)
    expect(await readSetupCeilings(deployment, avow().fetch)).toEqual(NO_SETUP_CEILINGS)
  })

  it('refuses a proposal over them before it makes a key or sends anything, naming the ceiling', async () => {
    const store = memoryStore()
    const world = avow({ ceilings })
    const broad = { ...proposal, buyer: { ...proposal.buyer, capPerCommitment: dollars(150) } }
    const refused = setUpAvow({ proposal: broad, store, fetch: world.fetch, pollEvery: 1 })
    await expect(refused).rejects.toBeInstanceOf(SetupProposalRefused)
    await expect(refused).rejects.toThrow(/the \$100 a setup may allow here/)
    expect(world.asks).toHaveLength(0)
    expect(await savedSetup(store)).toBeNull()
  })

  it('refuses a country that names none the same way, with the code to give in its place', async () => {
    for (const country of ['UK', 'ZZ']) {
      const store = memoryStore()
      const world = avow({ ceilings })
      const business = { ...proposal.business, country }
      const refused = setUpAvow({
        proposal: { ...proposal, business },
        store,
        fetch: world.fetch,
        pollEvery: 1,
      })
      await expect(refused).rejects.toMatchObject({ reason: 'setup.terms_invalid' })
      await expect(refused).rejects.toThrow(/or GB for the United Kingdom\.$/)
      expect(world.asks).toHaveLength(0)
      expect(await savedSetup(store)).toBeNull()
    }
  })

  it('sends a proposal within them as before', async () => {
    const world = avow({ ceilings })
    await setUpAvow({ proposal, store: memoryStore(), fetch: world.fetch, pollEvery: 1 })
    expect(world.asks).toHaveLength(1)
  })

  describe('with a budget offered beside a booking', () => {
    const offer: ServiceOfferVersion = {
      supplier: supplier.id,
      item: { name: 'Test hour', summary: 'A test hour from a test business.' },
      currency: 'USD',
      unitPrice: dollars(2),
      rules: {
        evidence: 'None. This is a test item and nothing is delivered.',
        leadTime: 3600n,
        maxPerBooking: 20,
        dailyCapacity: 3,
        freeCancelWindow: 900n,
        lateCancellationBps: 2_000,
        noShowBps: 2_000,
        payment: { route: 'invoice', dueAfterDelivery: 7n * 86_400n },
      },
    }
    const salt = `0x${'5a'.repeat(32)}` as const
    const terms = serviceOfferTerms(offer, 10, NOW, {
      arbiter: deployment.arbiter,
      day90SupplierShareBps: deployment.day90SupplierShareBps,
    })
    const reserve = enforceableTerms(terms).reserve
    const booking: SetupBooking = {
      supplier: supplier.id,
      payee: '0x000000000000000000000000000000000000beef',
      category: 'service',
      commitmentId: `0x${'c0'.repeat(32)}`,
      salt,
      terms,
      termsHash: termsHash(terms, salt),
      reserve,
    }
    const booked = (amount: bigint) => ({
      ...proposal,
      buyer: {
        ...proposal.buyer,
        categories: ['service' as const],
        capPerCommitment: reserve,
        capOpenReserves: reserve,
      },
      reasons: {
        ...proposal.reasons,
        buyer: { ...proposal.reasons.buyer, categories: 'Services alone' },
      },
      booking,
      budget: {
        amount,
        weeklyTotal: amount * 3n,
        suppliers: [supplier.id],
        expiry: setupBudgetEnd(NOW),
      },
    })

    /** The terms Avow was sent. */
    const sentTerms = (world: ReturnType<typeof avow>) => {
      const sent = world.asks[0]?.body as { terms: Record<string, unknown> } | undefined
      if (!sent) throw new Error('Avow was sent a setup')
      return sent.terms
    }

    it('drops a budget the ceilings now refuse, and sends the booking as Allow once', async () => {
      const world = avow({ ceilings, budgets: true })
      const store = memoryStore()
      await setUpAvow({ proposal: booked(dollars(150)), store, fetch: world.fetch, pollEvery: 1 })
      expect(world.asks).toHaveLength(1)
      expect(sentTerms(world).budget).toBeUndefined()
      expect(sentTerms(world).booking).toMatchObject({ commitmentId: booking.commitmentId })
    })

    it('drops the budget where Avow says nothing of budgets, or says it takes none', async () => {
      for (const budgets of [undefined, false]) {
        const world = avow({ ceilings, ...(budgets === undefined ? {} : { budgets }) })
        const store = memoryStore()
        await setUpAvow({ proposal: booked(dollars(50)), store, fetch: world.fetch, pollEvery: 1 })
        expect(sentTerms(world).budget).toBeUndefined()
        expect(sentTerms(world).booking).toBeDefined()
      }
    })

    it('sends a budget within them, its total for the week beside its amount', async () => {
      const world = avow({ ceilings, budgets: true })
      const store = memoryStore()
      await setUpAvow({ proposal: booked(dollars(50)), store, fetch: world.fetch, pollEvery: 1 })
      const sent = world.asks[0]?.body as { terms: { budget: unknown } }
      expect(sent.terms.budget).toMatchObject({ amount: '50000000', weeklyTotal: '150000000' })
    })
  })
})

describe('setting a business up from the agent', () => {
  it('asks under the factory with its own key, gives one link and code, and connects once the setup is active', async () => {
    const store = memoryStore()
    const world = avow({ activeAfter: 2 })
    const events: string[] = []
    let link = ''
    let code = ''
    const item = await setUpAvow({
      proposal,
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => {
        events.push(e.type)
        if (e.type === 'asked') {
          link = e.link
          code = e.pairingCode
        }
      },
    })
    expect(events).toEqual(['asked', 'waiting', 'waiting', 'active', 'approved', 'enrolled'])
    const ask = world.asks[0]
    expect(ask?.lock.toLowerCase()).toBe(deployment.factory.toLowerCase())
    expect(link).toBe(setupLink('ab'.repeat(16)))
    expect(link).toMatch(/#setup-[0-9a-f]{32}$/)
    expect(code).toBe(pairingCode(ask?.signer as `0x${string}`))
    // The agent signed with the key it kept, and it enrolled for the business the setup made.
    expect(item.business.businessId).toBe(BUSINESS)
    expect(item.mandate.message.agentKey.toLowerCase()).toBe(ask?.signer.toLowerCase())
    // The ask names the network, and its reasons stay apart from its limits.
    const terms = (world.asks[0]?.body as { terms: Record<string, unknown> } | undefined)?.terms
    expect(terms?.chainId).toBe(deployment.chainId)
    expect(terms?.reasons).toEqual(proposal.reasons)
  })

  it("never puts the agent's key in what it sends, returns or tells", async () => {
    const store = memoryStore()
    const world = avow()
    const told: unknown[] = []
    await setUpAvow({
      proposal,
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => told.push(e),
    })
    const kept = JSON.parse((await store.read('setup')) ?? '{}') as { agentKey: string }
    const secret = kept.agentKey.slice(2).toLowerCase()
    expect(JSON.stringify(world.asks).toLowerCase()).not.toContain(secret)
    expect(
      JSON.stringify(told, (_, v) => (typeof v === 'bigint' ? String(v) : v)).toLowerCase(),
    ).not.toContain(secret)
    expect(JSON.stringify(await savedSetup(store)).toLowerCase()).not.toContain(secret)
  })

  it('keeps whether want proposed the setup, through a resume', async () => {
    const plain = memoryStore()
    await setUpAvow({ proposal, store: plain, fetch: avow().fetch, pollEvery: 1 })
    expect(await savedSetup(plain)).toMatchObject({ forWant: false })
    const store = memoryStore()
    const world = avow()
    await setUpAvow({ proposal, forWant: true, store, fetch: world.fetch, pollEvery: 1 })
    expect(await savedSetup(store)).toMatchObject({ forWant: true })
  })

  it('makes a signing key for a seller, proves it holds it, and keeps the registration Avow made', async () => {
    const store = memoryStore()
    const world = avow()
    const events: string[] = []
    await setUpAvow({
      proposal: {
        ...proposal,
        seller: sellerProposed(),
        reasons: { ...proposal.reasons, seller: { terms: 'It sells evaluation runs' } },
      },
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => events.push(e.type),
    })
    expect(events).toContain('supplier')
    const body = world.asks[0]?.body as {
      terms: { seller: { signingKey: `0x${string}` } }
      signingKeyProof: `0x${string}`
    }
    const signingKey = body.terms.seller.signingKey
    const agentKey = world.asks[0]?.signer as `0x${string}`
    const digest = setupSigningKeyDigest(
      { agentKey, signingKey },
      { chainId: deployment.chainId, verifyingContract: deployment.factory },
    )
    const signer = await recoverAddress({ hash: digest, signature: body.signingKeyProof })
    expect(isAddressEqual(signer, signingKey)).toBe(true)
    expect(isAddressEqual(signingKey, agentKey)).toBe(false)
  })

  it('resumes after a restart with the same key and request, and reads and cancels it', async () => {
    const store = memoryStore()
    const world = avow({ activeAfter: 99 })
    const stop = new AbortController()
    const codes: string[] = []
    await expect(
      setUpAvow({
        proposal,
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: stop.signal,
        onEvent: (e) => {
          if (e.type === 'asked') codes.push(e.pairingCode)
          if (e.type === 'waiting') stop.abort(new Error('Stopped waiting'))
        },
      }),
    ).rejects.toThrow('Stopped waiting')
    const again = new AbortController()
    await expect(
      setUpAvow({
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: again.signal,
        onEvent: (e) => {
          if (e.type === 'asked') codes.push(e.pairingCode)
          if (e.type === 'waiting') again.abort(new Error('Stopped again'))
        },
      }),
    ).rejects.toThrow('Stopped again')
    expect(codes).toHaveLength(2)
    expect(codes[0]).toBe(codes[1])
    // Resuming asked nothing new: it read the request the folder started.
    expect(world.asks).toHaveLength(1)
    const read = await readSetupStanding({ store, fetch: world.fetch })
    expect(read?.request.status.state).toBe('waiting')
    expect(read?.link).toBe(setupLink('ab'.repeat(16)))
    const cancelled = await cancelSetup({ store, fetch: world.fetch })
    expect(cancelled.request.status.state).toBe('cancelled')
    // Every ask, read and cancellation asks Avow to say why a setup was cancelled, which Avow
    // leaves out for an SDK that doesn't ask.
    expect(world.heard.length).toBeGreaterThan(0)
    expect(world.heard.every((h) => h === SETUP_MOVE_READ)).toBe(true)
    await expect(setUpAvow({ store, fetch: world.fetch, pollEvery: 1 })).rejects.toThrow(
      'cancelled',
    )
    expect(await loadAgentItem(store)).toBeNull()
  })

  it('says whether the link its person was given before still works', async () => {
    const store = memoryStore()
    const world = avow({ activeAfter: 99 })
    const heard: { link: string; earlierLink: string }[] = []
    const until = async (o: { proposal?: typeof proposal }) => {
      const stop = new AbortController()
      await expect(
        setUpAvow({
          ...o,
          store,
          fetch: world.fetch,
          pollEvery: 1,
          signal: stop.signal,
          onEvent: (e) => {
            if (e.type === 'asked') heard.push({ link: e.link, earlierLink: e.earlierLink })
            if (e.type === 'waiting') stop.abort(new Error('Stopped'))
          },
        }),
      ).rejects.toThrow('Stopped')
    }
    await until({ proposal })
    await until({})
    await cancelSetup({ store, fetch: world.fetch })
    await until({ proposal })
    expect(heard).toEqual([
      { link: setupLink('ab'.repeat(16)), earlierLink: 'none' },
      { link: setupLink('ab'.repeat(16)), earlierLink: 'unchanged' },
      { link: setupLink('cd'.repeat(16)), earlierLink: 'replaced' },
    ])
    expect(world.asks).toHaveLength(2)
    expect(setupLinkWaitsSentence('replaced', NOW + 1800n)).toBe(
      `This setup's earlier link no longer works. Use this one, which waits until ${momentWords(NOW + 1800n)}.`,
    )
    // Said readably, in the person's own time when the agent knows their offset.
    expect(setupLinkWaitsSentence('none', NOW + 1800n, 540)).toBe(
      `It waits until ${momentWords(NOW + 1800n, 540)}.`,
    )
    expect(setupLinkWaitsSentence('none', NOW + 1800n)).not.toMatch(/\d{2}:\d{2}:\d{2}|\.000Z/)
    expect(setupLinkWaitsSentence('unchanged', NOW + 1800n)).toMatch(
      /^Your earlier link still works\. It waits until /,
    )
  })

  it('says the same of a link whose request expired before its person approved it', async () => {
    const store = memoryStore()
    const world = avow({ end: 'expired' })
    const heard: string[] = []
    const until = async () => {
      const stop = new AbortController()
      await expect(
        setUpAvow({
          proposal,
          store,
          fetch: world.fetch,
          pollEvery: 1,
          signal: stop.signal,
          onEvent: (e) => {
            if (e.type === 'asked') heard.push(e.earlierLink)
            if (e.type === 'waiting') stop.abort(new Error('Stopped'))
          },
        }),
      ).rejects.toThrow('Stopped')
    }
    await until()
    await until()
    expect(heard).toEqual(['none', 'replaced'])
    expect(world.asks).toHaveLength(2)
  })

  it('asks with the same key for whichever business approves it, once its person moved the setup to one they have', async () => {
    const store = memoryStore()
    const world = avow({ end: 'moved' })
    const events: { type: string; link?: string; pairingCode?: string }[] = []
    const item = await setUpAvow({
      proposal,
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => events.push(e),
    })
    const agentKey = world.asks[0]?.signer as `0x${string}`
    const moved = events.find((e) => e.type === 'moved')
    expect(moved?.pairingCode).toBe(pairingCode(agentKey))
    // The link opens the agent's request in the business's console, the one `connect` gives.
    expect(moved?.link).toBe(approvalLink(agentKey))
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['asked', 'moved', 'bound', 'approved', 'enrolled']),
    )
    // Its open asks came from the setup's own key, under the factory, with the setup's name.
    expect(world.openAsks.length).toBe(2)
    for (const ask of world.openAsks) {
      expect(isAddressEqual(ask.signer as `0x${string}`, agentKey)).toBe(true)
      expect(isAddressEqual(ask.lock as `0x${string}`, deployment.factory)).toBe(true)
      expect(ask.body.label).toBe(proposal.label)
    }
    expect(item.mandate.message.businessId).toBe(BUSINESS)
    expect(isAddressEqual(item.mandate.message.agentKey, agentKey)).toBe(true)
    // Nothing asked for a second setup.
    expect(world.asks).toHaveLength(1)
  })

  it('carries a moved setup on when the folder resumes it', async () => {
    const store = memoryStore()
    const world = avow({ end: 'moved' })
    const first = new AbortController()
    await expect(
      setUpAvow({
        proposal,
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: first.signal,
        onEvent: (e) => {
          if (e.type === 'waiting') first.abort(new Error('Stopped'))
        },
      }),
    ).rejects.toThrow('Stopped')
    const events: string[] = []
    const item = await setUpAvow({
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => events.push(e.type),
    })
    expect(events).not.toContain('asked')
    expect(events[0]).toBe('moved')
    expect(item.mandate.message.businessId).toBe(BUSINESS)
    expect(world.asks).toHaveLength(1)
  })

  it('holds no authority when a setup ends without being carried out', async () => {
    for (const end of ['expired', 'failed'] as const) {
      const store = memoryStore()
      const world = avow({ end })
      await expect(
        setUpAvow({ proposal, store, fetch: world.fetch, pollEvery: 1 }),
      ).rejects.toThrow('nothing was set up')
      expect(await loadAgentItem(store)).toBeNull()
    }
  })

  it('makes fresh keys after a setup that failed once approved', async () => {
    const store = memoryStore()
    const world = avow({ end: 'failed' })
    await expect(setUpAvow({ proposal, store, fetch: world.fetch, pollEvery: 1 })).rejects.toThrow(
      'this agent holds no authority',
    )
    await expect(setUpAvow({ proposal, store, fetch: world.fetch, pollEvery: 1 })).rejects.toThrow()
    expect(world.asks).toHaveLength(2)
    expect(world.asks[1]?.signer).not.toBe(world.asks[0]?.signer)
  })

  it("won't wait on a setup Avow answers with other terms than the ones asked for", async () => {
    const world = avow({ reworded: true })
    await expect(
      setUpAvow({ proposal, store: memoryStore(), fetch: world.fetch, pollEvery: 1 }),
    ).rejects.toThrow('another setup')
  })

  it('says whether Avow may hold a proposal, and takes it back only for a definite refusal', async () => {
    const heard = async (send: typeof fetch, given = proposal) => {
      const told: boolean[] = []
      await setUpAvow({
        proposal: given,
        store: memoryStore(),
        fetch: send,
        pollEvery: 1,
        onMayHold: (may) => told.push(may),
      }).catch(() => {})
      return told
    }
    const answering = (answer: () => Response): typeof fetch => {
      const world = avow()
      return (async (input, init) =>
        new URL(String(input)).pathname === SANDBOX_PATHS.setupRequests
          ? answer()
          : world.fetch(input, init)) as typeof fetch
    }
    const refusal = { error: { reason: 'setup.over_ceiling', message: 'Over the ceiling' } }
    expect(await heard(answering(() => Response.json(refusal, { status: 409 })))).toEqual([
      true,
      false,
    ])
    // Avow took the setup, or an answer nobody can read leaves that unknown.
    expect(await heard(avow().fetch)).toEqual([true])
    expect(await heard(avow({ reworded: true }).fetch)).toEqual([true])
    expect(await heard(answering(() => Response.json({ id: 'odd' })))).toEqual([true])
    // No answer came before the client gave up.
    const clock = vi.spyOn(Date, 'now')
    const lost = answering(() => {
      clock.mockReturnValue(Number(NOW + 600n) * 1000)
      throw new Error('socket closed')
    })
    expect(await heard(lost)).toEqual([true])
    clock.mockRestore()
    // Nothing is sent for a proposal the SDK refuses.
    const ceilings = { ...NO_SETUP_CEILINGS, capPerCommitment: 1n }
    expect(await heard(avow({ ceilings }).fetch)).toEqual([])
  })

  it('refuses to start in a folder that already has an agent, or to resume one it never started', async () => {
    const world = avow()
    await expect(setUpAvow({ store: memoryStore(), fetch: world.fetch })).rejects.toThrow(
      'no setup to resume',
    )
    const store = memoryStore()
    await setUpAvow({ proposal, store, fetch: world.fetch, pollEvery: 1 })
    await expect(setUpAvow({ proposal, store, fetch: world.fetch })).rejects.toThrow(
      'already has an agent',
    )
  })
})

describe("refreshing a waiting setup's booking", () => {
  it('asks Avow where its booking stands, and gives the refresher each read while it waits', async () => {
    const world = avow({ activeAfter: 3 })
    const seen: string[] = []
    let sent: unknown = null
    await setUpAvow({
      proposal,
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
      refreshBooking: async (request, send) => {
        seen.push(request.status.state)
        // A deployment from before refreshes has no route for one, which ends nothing.
        sent = await send({ revision: 0, booking: {} as never }).catch((e: Error) => e.message)
        return null
      },
    })
    expect(seen).toEqual(['waiting', 'waiting', 'waiting'])
    expect(sent).toMatch(/no such route/)
    expect(world.refreshes).toHaveLength(3)
    // Every setup route the agent calls asks, the ask and each read among them.
    expect(world.heardRefresh.length).toBeGreaterThan(4)
    expect(world.heardRefresh.every((h) => h === SETUP_BOOKING_REFRESH_READ)).toBe(true)
  })

  it('keeps waiting when the refresher fails, and tells a refresh Avow took', async () => {
    const world = avow({ activeAfter: 2 })
    const events: string[] = []
    let calls = 0
    const item = await setUpAvow({
      proposal,
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) =>
        events.push(e.type === 'booking_refreshed' ? `refreshed ${e.revision}` : e.type),
      refreshBooking: async (request) => {
        calls += 1
        if (calls === 1) throw new Error('The seller is away')
        return {
          ...request,
          terms: { ...request.terms, booking: { reserve: 1n } as never },
          bookingRefresh: { revision: 1, wanted: false },
        }
      },
    })
    expect(item.business.businessId).toBe(BUSINESS)
    expect(events).toEqual([
      'asked',
      'waiting',
      'waiting',
      'refreshed 1',
      'active',
      'approved',
      'enrolled',
    ])
  })
})

describe('telling a refresh of one option', () => {
  it("names the option the page asked about, and not the setup's own booking", async () => {
    const OWN = `0x${'c1'.repeat(32)}`
    const OPTION = `0x${'c2'.repeat(32)}`
    const world = avow({ activeAfter: 2, refreshes: OPTION })
    const told: string[] = []
    let calls = 0
    // Only a setup that approves a booking says where one stands for refreshing.
    const { chainId: _, ...booking } = wantSetup(undefined).terms
    await setUpAvow({
      proposal: booking as SetupProposal,
      store: memoryStore(),
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => {
        if (e.type === 'booking_refreshed') told.push(e.booking.commitmentId)
      },
      refreshBooking: async (request) => {
        calls += 1
        if (calls > 1) return null
        const alternative = { booking: { commitmentId: OPTION }, buyer: {}, reasons: {} }
        return {
          ...request,
          terms: {
            ...request.terms,
            booking: { commitmentId: OWN },
            alternatives: [alternative],
          } as never,
          bookingRefresh: { revision: 1, wanted: false },
        }
      },
    })
    expect(told).toEqual([OPTION])
  })
})

describe('the words for a setup that ended without being carried out', () => {
  const ended = async (status: Record<string, unknown>) => {
    const { setupEndedSentence } = await import('./setup-request.js')
    return setupEndedSentence({ status } as never)
  }

  it('says plainly when the person cancelled it from its page while it was carried out', async () => {
    const words = await ended({ state: 'cancelled', at: NOW, reason: 'setup.cancelled_by_person' })
    expect(words).toContain('Your person cancelled the setup from its page before it finished')
    expect(words).toContain('nothing was set up')
    expect(await ended({ state: 'cancelled', at: NOW })).toBe(
      'The setup was cancelled, so nothing was set up. Start it again to ask afresh.',
    )
  })

  it.each(['setup.proof_reverted', 'setup.join_lapsed'])(
    'names no business and leaves no doubt about the key after %s, which can end a setup for a business the person has',
    async (reason) => {
      const words = await ended({ state: 'failed', at: NOW, reason })
      expect(words).toMatch(/^The setup didn't finish, so nothing was set up/)
      expect(words).toMatch(/start it again/i)
      expect(words).not.toMatch(/made no business|may still/)
    },
  )

  it("says the key may still be on the account after a failure that doesn't rule it out", async () => {
    const words = await ended({ state: 'failed', at: NOW, reason: 'service.unavailable' })
    expect(words).toContain('Its key may still have landed on the account it named')
  })

  it('says nothing ended once its person moved it to a business they have, since it can still lead to authority', async () => {
    expect(
      await ended({ state: 'cancelled', at: NOW, reason: 'setup.moved_to_connect' }),
    ).toBeNull()
  })
})

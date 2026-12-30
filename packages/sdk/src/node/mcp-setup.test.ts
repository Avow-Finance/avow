import {
  DEMO_GPU_SUPPLIER,
  encodeApiBody,
  NO_SETUP_CEILINGS,
  SANDBOX_PATHS,
  SUGGESTED_FIELDS,
  SUGGESTED_REASON,
  suggestedBuyer,
  suggestedFields,
  TRIAL_BUYER_REASONS,
  trialProposal,
  verifyApiRequest,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../sandbox/store.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { SELLER, testPing, testSellersList } from '../test/test-sellers.js'
import { approvalOpener, PAIRING_LEADS } from './open-approval.js'
import { cancelledLine, readSetUpArgs } from './set-up.js'
import { readSetupInput } from './setup-input.js'

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK, getCode: async () => '0x6080' }),
}))

const { mcpSetup, setupAnswer, setupTools, SETUP_TOOL_DEFS, testSellerCategoryProblem } =
  await import('./mcp-setup.js')
const { onceConnected, SETUP_BOOKS_NOTHING, WANT_FIRST } = await import('./want-first.js')

const NOW = Math.floor(Date.now() / 1000)
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const input = {
  businessName: 'Acme Robotics',
  country: 'JP',
  name: 'Research agent',
  buyer: {
    suppliers: ['sandbox-gpu'],
    perCommitment: 40.5,
    atOnce: 200,
    ends: '2099-12-31',
    reasons: {
      suppliers: 'The task books GPUs from this supplier',
      perCommitment: 'One run costs about $40',
      atOnce: 'Four runs at once at most',
      ends: 'The project ends this year',
    },
  },
}

/** Avow holding one setup that waits, as long as the test runs. */
function waitingAvow(o: { businessOptional?: true } = {}) {
  const asks: unknown[] = []
  let request: Record<string, unknown> | null = null
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') {
      return json(JSON.parse(new TextDecoder().decode(encodeApiBody(deployment))))
    }
    if (o.businessOptional && path === SANDBOX_PATHS.setupChoices) {
      return json({ budget: false, businessOptional: true })
    }
    if (new URL(String(input)).origin === new URL(supplier.url).origin && path === '/profile') {
      const someone = () => privateKeyToAccount(generatePrivateKey()).address
      return json({
        businessId: supplier.id,
        account: someone(),
        payee: someone(),
        signingKey: someone(),
      })
    }
    // A deployment with no setup choices or ceilings of its own.
    if (!init?.body) return json({ error: { reason: 'request.invalid' } }, 404)
    const checked = verifyApiRequest({
      audience: deployment.apiUrl,
      chainId: deployment.chainId,
      method: 'POST',
      path,
      body: init?.body as Uint8Array,
      authorization: new Headers(init?.headers).get('authorization'),
    })
    if (!checked.ok) return json({ error: { reason: checked.reason } }, 401)
    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))
    if (path === SANDBOX_PATHS.setupRequests) {
      asks.push(body)
      // An ask after a cancelled setup is a new one, under a request of its own.
      const ended = (request?.status as { state: string } | undefined)?.state === 'cancelled'
      if (ended) request = null
      request ??= {
        id: (ended ? 'cd' : 'ab').repeat(16),
        kind: 'setup',
        businessId: null,
        agentKey: checked.value.credentials.signer.toLowerCase(),
        terms: body.terms,
        reason: 'new_business',
        basis: { mandate: null },
        requestedAt: String(NOW),
        expiresAt: String(NOW + 1800),
        status: { state: 'waiting' },
      }
      return json(request)
    }
    if (request && path === SANDBOX_PATHS.setupRequest(request.id as string)) return json(request)
    if (request && path === SANDBOX_PATHS.setupCancel(request.id as string)) {
      request = { ...request, status: { state: 'cancelled', at: String(NOW) } }
      return json(request)
    }
    return json({ error: { reason: 'request.invalid' } }, 404)
  }) as typeof globalThis.fetch
  /** Ends the setup Avow holds as `status` says, as Avow would on its own. */
  const end = (status: Record<string, unknown>) => {
    if (request) request = { ...request, status }
  }
  return { fetch, asks, end }
}

describe("a setup's input", () => {
  it('reads dollars and days into the limits, and each reason beside its limit', () => {
    const p = readSetupInput(input)
    expect(p.buyer?.capPerCommitment).toBe(40_500_000n)
    expect(p.buyer?.capOpenReserves).toBe(200_000_000n)
    expect(p.buyer?.expiry).toBe(BigInt(Date.parse('2099-12-31T23:59:59Z') / 1000))
    expect(p.buyer?.pricePeriodLimit).toBeNull()
    expect(p.reasons.buyer?.capPerCommitment).toBe('One run costs about $40')
    expect(p.seller).toBeNull()
  })

  it('names what is missing and chooses nothing, a limit or a reason alike', () => {
    expect(() =>
      readSetupInput({ ...input, buyer: { ...input.buyer, atOnce: undefined } }),
    ).toThrow('buyer.atOnce')
    const reasons = { ...input.buyer.reasons, ends: '' }
    expect(() => readSetupInput({ ...input, buyer: { ...input.buyer, reasons } })).toThrow(
      'buyer.reasons.ends',
    )
    const period = { ...input.buyer, inPeriod: 500, periodDays: 7 }
    expect(() => readSetupInput({ ...input, buyer: period })).toThrow('buyer.reasons.inPeriod')
    expect(() => readSetupInput({ ...input, buyer: undefined })).toThrow(
      "A buyer's mandate is required for now",
    )
    expect(() => readSetupInput({ ...input, country: 'Japan' })).toThrow('country')
    // Letters that name no country are refused with the code to send in place of the common mistake.
    for (const country of ['UK', 'ZZ']) {
      expect(() => readSetupInput({ ...input, country })).toThrow('GB for the United Kingdom')
    }
  })

  it('takes a buyer with no business name or country, and leaves out what nobody gave', () => {
    const { businessName: _, country: __, ...unnamed } = input
    expect(readSetupInput(unnamed).business).toEqual({})
    expect(readSetupInput({ ...unnamed, country: 'JP' }).business).toEqual({ country: 'JP' })
    expect(readSetupInput(input).business).toEqual({ legalName: 'Acme Robotics', country: 'JP' })
    // A model fills a field it has nothing for with nothing, which says no more than leaving it out.
    for (const nothing of ['', ' ', null]) {
      const blank = { ...input, businessName: nothing, country: nothing }
      expect(readSetupInput(blank).business).toEqual({})
    }
  })

  it('refuses a buyer naming no supplier, and says where to find a test seller', () => {
    const none = { ...input, buyer: { ...input.buyer, suppliers: [] } }
    expect(() => readSetupInput(none)).toThrow(
      "buyer.suppliers has to list at least one business id. For a test service, use a test seller's businessId from test_sellers",
    )
    expect(() => readSetupInput(none)).toThrow('npx avow-sandbox test-sellers')
  })

  it("refuses a seller's mandate alone, since a buyer's is required for now", () => {
    const seller = { terms: {}, reason: 'It sells evaluation runs' }
    expect(() => readSetupInput({ ...input, buyer: undefined, seller })).toThrow(
      "This deployment doesn't take a setup without a buyer's mandate",
    )
  })

  it('refuses a signing key in seller terms, since the agent makes its own', () => {
    expect(() =>
      readSetupInput({ ...input, seller: { terms: { signingKey: '0x00' }, reason: 'x' } }),
    ).toThrow('signingKey')
  })
})

describe("a setup's categories and trial", () => {
  it('reads the categories a buyer commits to, each with its reason', () => {
    const p = readSetupInput({
      ...input,
      buyer: {
        ...input.buyer,
        categories: ['compute', 'service'],
        reasons: { ...input.buyer.reasons, categories: 'GPUs and test services' },
      },
    })
    expect(p.buyer?.categories).toEqual(['compute', 'service'])
    expect(p.reasons.buyer?.categories).toBe('GPUs and test services')
    // Left out, the proposal names none and carries no reason for them.
    const plain = readSetupInput(input)
    expect(plain.buyer).not.toHaveProperty('categories')
    expect(plain.reasons.buyer && 'categories' in plain.reasons.buyer).toBe(false)
  })

  it('refuses categories it does not know, out of order or without a reason', () => {
    for (const categories of [['gpu'], ['service', 'compute'], [], 'service']) {
      expect(() =>
        readSetupInput({
          ...input,
          buyer: {
            ...input.buyer,
            categories,
            reasons: { ...input.buyer.reasons, categories: 'x' },
          },
        }),
      ).toThrow('buyer.categories')
    }
    expect(() =>
      readSetupInput({ ...input, buyer: { ...input.buyer, categories: ['service'] } }),
    ).toThrow('buyer.reasons.categories')
  })

  it("proposes Avow's trial in place of a buyer only when the tool built it", () => {
    const trial = trialProposal(['sandbox-gpu'], BigInt(NOW))
    const { buyer: _buyer, ...rest } = input
    const p = readSetupInput({ ...rest, try: true }, trial)
    expect(p.buyer).toEqual(trial.buyer)
    expect(p.reasons.buyer).toEqual(TRIAL_BUYER_REASONS)
    expect(() => readSetupInput({ ...rest, try: true })).toThrow('set_up_avow')
    expect(() => readSetupInput({ ...input, try: true }, trial)).toThrow('not both')
    expect(() => readSetupInput({ ...rest, try: 'yes' }, trial)).toThrow('true or false')
  })

  it("sends Avow's trial from set_up_avow with try, naming the deployment's test businesses", async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const { buyer: _buyer, ...rest } = input
    const started = await setupTools({ store, fetch: avow.fetch }).call('set_up_avow', {
      ...rest,
      try: true,
    })
    expect(started.isError).toBe(false)
    const sent = avow.asks[0] as {
      terms: { buyer: { suppliers: string[]; categories: string[] }; reasons: { buyer: unknown } }
    }
    expect(sent.terms.buyer.suppliers).toEqual([supplier.id])
    expect(sent.terms.buyer.categories).toEqual(['compute', 'service'])
    expect(sent.terms.reasons.buyer).toEqual(TRIAL_BUYER_REASONS)
  })
})

describe('a setup set_up_avow proposes, beside want', () => {
  it('says it approves no booking, which want would have, only where it proposed one', async () => {
    const avow = waitingAvow()
    const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
    const started = await tools.call('set_up_avow', input)
    expect(started.isError).toBe(false)
    expect(started.text.endsWith(SETUP_BOOKS_NOTHING)).toBe(true)
    // Reading where it stands proposes nothing, so it adds nothing.
    const read = await tools.call('setup_status', {})
    expect(read.structured).toMatchObject({ at: 'waiting' })
    expect(read.text).not.toContain(SETUP_BOOKS_NOTHING)
  })

  it("names book for Avow's demo GPU supplier when the setup names it, and want for the rest", async () => {
    const avow = waitingAvow()
    const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
    const started = await tools.call('set_up_avow', {
      ...input,
      buyer: { ...input.buyer, suppliers: [DEMO_GPU_SUPPLIER] },
    })
    expect(started.structured).toMatchObject({ at: 'waiting', demoGpu: true })
    expect(started.text).toContain(onceConnected(true))
    // The quickstart's setup books the demo supplier with book, so want isn't offered in its place.
    expect(started.text).not.toContain(SETUP_BOOKS_NOTHING)
    const read = await tools.call('setup_status', {})
    expect(read.text).toContain(onceConnected(true))
  })

  it('refuses categories that hold none of what a named test seller sells, and only those', () => {
    const service = testSellersList[0]
    if (!service) throw new Error('no test seller')
    const sellers = [{ ...service, offers: [testPing] }]
    const problem = testSellerCategoryProblem(
      { suppliers: [SELLER], categories: ['compute'] },
      sellers,
    )
    expect(problem).toContain('sells only service')
    expect(problem).toContain(WANT_FIRST)
    // A category it sells, no categories at all, or a supplier the sandbox doesn't list, pass.
    expect(
      testSellerCategoryProblem(
        { suppliers: [SELLER], categories: ['compute', 'service'] },
        sellers,
      ),
    ).toBeNull()
    expect(testSellerCategoryProblem({ suppliers: [SELLER] }, sellers)).toBeNull()
    expect(
      testSellerCategoryProblem({ suppliers: ['sandbox-gpu'], categories: ['compute'] }, sellers),
    ).toBeNull()
  })
})

describe('the setup tools', () => {
  it('are three, one to start or resume, one to read and one to cancel', () => {
    expect(SETUP_TOOL_DEFS.map((t) => t.name)).toEqual([
      'set_up_avow',
      'setup_status',
      'cancel_setup',
    ])
  })

  it('name no business for a budget whose person gave none, and say where they choose it', async () => {
    const { businessName: _, country: __, ...unnamed } = input
    const avow = waitingAvow({ businessOptional: true })
    const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
    const started = await tools.call('set_up_avow', unnamed)
    const read = await tools.call('setup_status', {})
    for (const answer of [started, read]) {
      expect(answer.structured).toMatchObject({ at: 'waiting', businessName: null })
      expect(answer.text).toContain('Proposed setting up a new business, with this agent as')
      expect(answer.text).toContain('Your person can choose its name on the setup page.')
      expect(answer.text).not.toMatch(/Test business/)
    }
    await tools.call('cancel_setup', {})
  })

  it('answer with one link and the pairing code, keep waiting, and never hand out the key', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const tools = setupTools({ store, fetch: avow.fetch })
    const started = await tools.call('set_up_avow', input)
    expect(started.isError).toBe(false)
    expect(started.structured).toMatchObject({ at: 'waiting', businessName: 'Acme Robotics' })
    expect(started.text).toContain(`#setup-${'ab'.repeat(16)}`)
    expect(started.text).toContain('pairing code')
    const kept = JSON.parse((await store.read('setup')) ?? '{}') as { agentKey: string }
    const secret = kept.agentKey.slice(2).toLowerCase()
    expect(JSON.stringify(started).toLowerCase()).not.toContain(secret)
    // Calling again while it runs answers the same setup and asks nothing new.
    const again = await tools.call('set_up_avow', {})
    expect(again.structured).toMatchObject({ at: 'waiting', requestId: 'ab'.repeat(16) })
    // A different proposal while one runs is refused until the agent cancels.
    await expect(tools.call('set_up_avow', { ...input, name: 'Other agent' })).rejects.toThrow(
      'cancel_setup',
    )
    const read = await tools.call('setup_status', {})
    expect(read.structured).toMatchObject({ at: 'waiting' })
    const cancelled = await tools.call('cancel_setup', {})
    expect(cancelled.structured).toMatchObject({ at: 'ended', failed: false })
    // A cancel that worked is where the setup stands, so it isn't an error.
    expect(cancelled.isError).toBe(false)
    expect(cancelled.text).toContain('cancelled')
  })

  it('keeps a setup Avow failed, or one that can never apply, an error', async () => {
    for (const status of [
      { state: 'failed', at: String(NOW), reason: 'setup.proof_reverted' },
      { state: 'stale', at: String(NOW) },
    ]) {
      const avow = waitingAvow()
      const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
      await tools.call('set_up_avow', input)
      avow.end(status)
      const read = await tools.call('setup_status', { wait_seconds: 5 })
      expect(read.structured).toMatchObject({ at: 'ended', failed: true })
      expect(read.isError).toBe(true)
    }
  })

  it('reads a setup started before a restart from the folder alone', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    await setupTools({ store, fetch: avow.fetch }).call('set_up_avow', input)
    const fresh = setupTools({ store, fetch: avow.fetch })
    const read = await fresh.call('setup_status', {})
    expect(read.structured).toMatchObject({ at: 'waiting', businessName: 'Acme Robotics' })
    expect(avow.asks).toHaveLength(1)
    // Reading it resumes it with the same key, so the approval reaches this agent.
    expect(fresh.setup.running()).toBe(true)
  })

  it('picks up a setup another server in the folder started, with its key and no new ask', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const first = mcpSetup({ store, fetch: avow.fetch, pollEvery: 20 })
    await first.start(readSetupInput(input))
    const keyBefore = (JSON.parse((await store.read('setup')) ?? '{}') as { agentKey: string })
      .agentKey
    const second = mcpSetup({ store, fetch: avow.fetch, pollEvery: 20 })
    const read = await second.status()
    expect(read).toMatchObject({ at: 'waiting', businessName: 'Acme Robotics' })
    expect(second.running()).toBe(true)
    expect(avow.asks).toHaveLength(1)
    const keyAfter = (JSON.parse((await store.read('setup')) ?? '{}') as { agentKey: string })
      .agentKey
    expect(keyAfter).toBe(keyBefore)
    expect(JSON.stringify(read).toLowerCase()).not.toContain(keyBefore.slice(2).toLowerCase())
    // The first server cancels while the second waits, and the wait ends with the cancellation.
    const at = Date.now()
    const waited = second.status(10_000)
    await first.cancel()
    expect(await waited).toMatchObject({ at: 'ended' })
    expect(Date.now() - at).toBeLessThan(2000)
    expect(avow.asks).toHaveLength(1)
  })

  it('tells the model whether the link its person was given before still works', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const first = await setupTools({ store, fetch: avow.fetch }).call('set_up_avow', input)
    expect(first.text).not.toContain('earlier link')
    expect(first.structured).toMatchObject({ earlierLink: 'none' })
    // A server started afresh resumes the same request, so the link it gave still works.
    const resumed = await setupTools({ store, fetch: avow.fetch }).call('set_up_avow', {})
    expect(resumed.text).toContain('Your earlier link still works.')
    expect(resumed.text).toContain(`#setup-${'ab'.repeat(16)}`)
    expect(resumed.structured).toMatchObject({ earlierLink: 'unchanged' })
    // Once that request is cancelled, a new proposal waits under a new link, and the old one no
    // longer works.
    const cancelling = setupTools({ store, fetch: avow.fetch })
    await cancelling.call('cancel_setup', {})
    const renewed = await setupTools({ store, fetch: avow.fetch }).call('set_up_avow', input)
    expect(renewed.text).toContain(`#setup-${'cd'.repeat(16)}`)
    expect(renewed.text).toContain(
      "This setup's earlier link no longer works. Use this one, which waits until",
    )
    expect(renewed.structured).toMatchObject({ earlierLink: 'replaced' })
  })

  it('opens the page on this computer only for a setup the call just made, and only once', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const launched: (readonly string[])[] = []
    const opener = approvalOpener({
      place: () => ({ platform: 'darwin', env: {}, client: 'claude-ai' }),
      launch: async (_command, args) => {
        launched.push(args)
        return true
      },
    })
    const first = await setupTools({ store, fetch: avow.fetch, opener }).call('set_up_avow', input)
    expect(launched).toEqual([[`https://testnet.avow.finance/#setup-${'ab'.repeat(16)}`]])
    expect(first.structured).toMatchObject({ at: 'waiting', opened: true })
    expect(first.text).toContain('Opened the approval page in the default browser on this computer')
    // The person's eyes are on the page, so the code leads, on a line of its own.
    const code = (first.structured as { pairingCode: string }).pairingCode
    expect(first.text.split('\n\n')[0]).toBe(
      `Pairing code: ${code}. Check the page shows the same code.`,
    )
    expect(first.structured).toMatchObject({ sayFirst: first.text.split('\n\n')[0] })
    expect(first.text.split('\n\n')[1]).toBe(PAIRING_LEADS)
    // A server started afresh resumes the same request, which it didn't make, so nothing opens.
    const resumed = await setupTools({ store, fetch: avow.fetch, opener }).call('set_up_avow', {})
    expect(resumed.structured).toMatchObject({ opened: false })
    expect(resumed.text).toContain('Send your person this link')
    expect(launched).toHaveLength(1)
    // A new proposal after a cancel is a new request this call made, so its page opens.
    await setupTools({ store, fetch: avow.fetch }).call('cancel_setup', {})
    const renewed = await setupTools({ store, fetch: avow.fetch, opener }).call(
      'set_up_avow',
      input,
    )
    expect(renewed.structured).toMatchObject({ opened: true })
    expect(launched.at(-1)).toEqual([`https://testnet.avow.finance/#setup-${'cd'.repeat(16)}`])
  })

  it('sends the link and code as before when the page could not be opened', async () => {
    const avow = waitingAvow()
    const opener = approvalOpener({
      place: () => ({ platform: 'darwin', env: { AVOW_NO_BROWSER: '1' }, client: 'claude-code' }),
      launch: async () => {
        throw new Error('never launched')
      },
    })
    const started = await setupTools({ store: memoryStore(), fetch: avow.fetch, opener }).call(
      'set_up_avow',
      input,
    )
    expect(started.structured).toMatchObject({ opened: false })
    expect(started.structured).not.toHaveProperty('sayFirst')
    expect(started.text).not.toMatch(/^Pairing code/)
    expect(started.text).toContain('Send your person this link')
    expect(started.text).toContain(`#setup-${'ab'.repeat(16)}`)
  })

  it('waits for the approval in one status call, answering when the time runs out', async () => {
    const store = memoryStore()
    const avow = waitingAvow()
    const tools = setupTools({ store, fetch: avow.fetch })
    const started = await tools.call('set_up_avow', input)
    expect(started.text).toContain('call setup_status with wait_seconds 50')
    const at = Date.now()
    const read = await tools.call('setup_status', { wait_seconds: 1 })
    expect(read.structured).toMatchObject({ at: 'waiting' })
    expect(Date.now() - at).toBeGreaterThanOrEqual(1000)
    await expect(tools.call('setup_status', { wait_seconds: 51 })).rejects.toThrow('wait_seconds')
  })

  it('says a setup joined a business its person has only where it did', () => {
    const at = {
      at: 'connected',
      businessId: 'sandbox-acme',
      agentId: 'agt_1',
      expiry: NOW,
    } as const
    expect(setupAnswer(at).text).toMatch(/^Set up and connected to sandbox-acme/)
    const joined = setupAnswer({ ...at, joined: true }).text
    expect(joined).toMatch(/nothing was set up/)
    expect(joined).not.toMatch(/Set up and connected/)
  })

  it('tells the model to carry on once connected, within the limits its person signed', () => {
    const told = setupAnswer({
      at: 'connected',
      businessId: 'sandbox-acme',
      agentId: 'agt_research',
      expiry: 4_102_444_799,
    })
    expect(told.isError).toBe(false)
    expect(told.text).toContain('carry on with the task they gave you now')
    expect(told.text).toContain('only within the limits they signed')
  })

  it('tells the model a moved setup waits for the business its person has, with the link again', () => {
    const link = `https://testnet.avow.finance/#approve-0x${'ab'.repeat(20)}`
    const told = setupAnswer({
      at: 'moved',
      requestId: 'ab'.repeat(16),
      pairingCode: 'ABCD1234',
      link,
    })
    expect(told.isError).toBe(false)
    expect(told.text).toContain('nothing is set up')
    expect(told.text).toContain('ABCD1234')
    expect(told.text).toContain(link)
    expect(told.text).toContain('setup_status')
  })
})

describe('the set-up command', () => {
  it('starts from a proposal file, resumes with nothing, and reads or cancels', () => {
    const file = () => JSON.stringify(input)
    expect(readSetUpArgs(['--proposal', 'p.json'], file)).toMatchObject({ action: 'start' })
    expect(readSetUpArgs([])).toEqual({ action: 'start', proposal: null })
    expect(readSetUpArgs(['status'])).toEqual({ action: 'status' })
    expect(readSetUpArgs(['cancel'])).toEqual({ action: 'cancel' })
    expect(readSetUpArgs(['--proposal'])).toHaveProperty('error')
    expect(readSetUpArgs(['--proposal', 'p.json'], () => '[1]')).toHaveProperty('error')
    expect(readSetUpArgs(['--proposal', 'p.json'], () => '{}')).toHaveProperty('error')
  })

  it('says to run want again after cancelling a setup that want started', () => {
    expect(cancelledLine(true)).toBe(
      'Cancelled the setup, so its link approves nothing. Run want again to ask afresh.',
    )
    expect(cancelledLine(false)).toMatch(/Run set-up --proposal again to ask afresh\.$/)
  })
})

describe("a setup that starts from Avow's figures", () => {
  const suggested = {
    askAbovePrice: 400_000_000n,
    pricePeriodLimit: { amount: 1_200_000_000n, period: 604_800n },
    days: 30n,
    sellers: [SELLER],
  }
  const now = BigInt(NOW)
  const context = { suggested, now, ceilings: NO_SETUP_CEILINGS }
  const { buyer: whole, ...unsaid } = input

  it("fills in every limit the person didn't give, under Avow's words", () => {
    const p = readSetupInput(unsaid, undefined, context)
    expect(p.buyer).toEqual(suggestedBuyer({}, context))
    expect(
      suggestedFields({ buyer: p.buyer as never, reasons: p.reasons.buyer as never }, context),
    ).toEqual([...SUGGESTED_FIELDS])
  })

  it("keeps every limit the person gave under the agent's own reason", () => {
    const buyer = { askAbove: 50, reasons: { askAbove: 'You said to ask above $50' } }
    const p = readSetupInput({ ...unsaid, buyer }, undefined, context)
    expect(p.buyer).toMatchObject({
      suppliers: [SELLER],
      approvalAbovePrice: 50_000_000n,
      pricePeriodLimit: suggested.pricePeriodLimit,
    })
    expect(p.reasons.buyer?.approvalAbovePrice).toBe('You said to ask above $50')
    expect(p.reasons.buyer?.pricePeriodLimit).toBe(SUGGESTED_REASON)
    const all = readSetupInput({ ...unsaid, buyer: whole }, undefined, context)
    expect(all.buyer).toMatchObject({ suppliers: ['sandbox-gpu'], capPerCommitment: 40_500_000n })
    expect(all.reasons.buyer?.capPerCommitment).toBe('One run costs about $40')
  })

  it("asks for a reason for each limit given, and takes none in Avow's words", () => {
    const given = (reasons?: object) => ({ ...unsaid, buyer: { askAbove: 50, reasons } })
    expect(() => readSetupInput(given(), undefined, context)).toThrow('buyer.reasons.askAbove')
    expect(() => readSetupInput(given({ askAbove: SUGGESTED_REASON }), undefined, context)).toThrow(
      'a line of your own',
    )
    const own = { ...whole.reasons, atOnce: SUGGESTED_REASON }
    expect(() => readSetupInput({ ...unsaid, buyer: { ...whole, reasons: own } })).toThrow(
      'buyer.reasons.atOnce',
    )
  })

  it('refuses a figure under a name it does not know, so none the person gave is dropped', () => {
    const reasons = { askAbove: 'You said to ask above $50' }
    for (const [args, named] of [
      [{ ...unsaid, buyer: { askAbovePrice: 50 } }, 'buyer.askAbovePrice'],
      [{ ...unsaid, askAbove: 50 }, 'askAbove'],
      [{ ...unsaid, buyer: { priceLimit: 50 } }, 'buyer.priceLimit'],
      [{ ...unsaid, buyer: { reasons: { weekly: 'You said $50' } } }, 'buyer.reasons.weekly'],
      // With every limit given and nothing suggested, one more under another name is refused too.
      [{ ...input, buyer: { ...whole, askAbovePrice: 50 } }, 'buyer.askAbovePrice'],
    ] as const) {
      for (const c of [context, undefined]) {
        if (!('buyer' in args) && !c) continue
        expect(() => readSetupInput(args, undefined, c)).toThrow(
          `${named} isn't a field set_up_avow knows`,
        )
      }
    }
    expect(() =>
      readSetupInput({ ...unsaid, buyer: { periodDays: 30 } }, undefined, context),
    ).toThrow('buyer.periodDays needs buyer.inPeriod')
    // A field filled with nothing says nothing, whatever its name.
    const blank = { askAbove: 50, inPeriod: null, periodDays: null, priceLimit: null, reasons }
    const p = readSetupInput({ ...unsaid, buyer: blank }, undefined, context)
    expect(p.buyer?.approvalAbovePrice).toBe(50_000_000n)
    expect(p.buyer?.pricePeriodLimit).toEqual(suggested.pricePeriodLimit)
  })

  it("asks for the period when the person's own price leaves Avow's no room", () => {
    const buyer = { askAbove: 2000, reasons: { askAbove: 'You said so' } }
    expect(() => readSetupInput({ ...unsaid, buyer }, undefined, context)).toThrow(
      'ask your person for theirs and give it as buyer.inPeriod',
    )
  })

  it('names what is missing where the deployment suggests nothing, as before', () => {
    expect(() => readSetupInput(unsaid)).toThrow("A buyer's mandate is required for now")
    expect(() => readSetupInput({ ...unsaid, buyer: { ...whole, ends: undefined } })).toThrow(
      'ends',
    )
  })

  /** Avow with test sellers, serving these setup choices, or failing to when null. */
  const avowWith = (choices: object | null) => {
    const avow = waitingAvow()
    const fetch = (async (i: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(i)).pathname
      if (path === SANDBOX_PATHS.setupChoices) {
        return choices
          ? json(JSON.parse(new TextDecoder().decode(encodeApiBody(choices))))
          : json({}, 503)
      }
      if (path === '/config.json') {
        const file = JSON.parse(new TextDecoder().decode(encodeApiBody(deployment)))
        return json({ ...file, testSellers: testSellersList })
      }
      return avow.fetch(i, init)
    }) as typeof globalThis.fetch
    return { ...avow, fetch }
  }
  const on = { budget: true, options: true, businessOptional: true, askAbovePrice: true, suggested }

  it('starts from a name alone, naming only the test sellers, and says whose figures they are', async () => {
    const avow = avowWith(on)
    const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
    const told = await tools.call('set_up_avow', { name: 'Shopping agent' })
    const [ask] = avow.asks as { terms: { buyer: Record<string, unknown> } }[]
    expect(ask?.terms.buyer).toMatchObject({
      suppliers: [SELLER],
      approvalAbovePrice: '400000000',
      pricePeriodLimit: { amount: '1200000000', period: '604800' },
    })
    expect(told.text).toContain("starts from Avow's suggestion")
    expect(told.text).toContain('ask before a booking above $400')
    expect(told.text).toContain('at most $1,200 in any 7 days')
  })

  /** The tools of a folder of its own, against Avow with the figures on unless `choices` says. */
  const folder = (choices: object | null = on) => {
    const avow = avowWith(choices)
    const store = memoryStore()
    const tools = (o: Partial<Parameters<typeof setupTools>[0]> = {}) =>
      setupTools({ store, fetch: avow.fetch, unnamed: () => 'Claude Desktop', ...o })
    return { avow, tools }
  }
  type Sent = { terms: { label: string; business: object; buyer: Record<string, unknown> } }

  it("starts from Avow's figures when it's called with nothing and there's nothing to resume", async () => {
    for (const nothing of [{}, { businessName: '', country: null, name: '' }]) {
      const { avow, tools } = folder()
      const told = await tools().call('set_up_avow', nothing)
      expect(avow.asks).toHaveLength(1)
      const [sent] = avow.asks as Sent[]
      expect(sent?.terms).toMatchObject({
        label: 'Claude Desktop',
        business: {},
        buyer: { suppliers: [SELLER], approvalAbovePrice: '400000000' },
      })
      expect(told.text).toContain('Proposed setting up')
      expect(told.text).toContain("starts from Avow's suggestion")
    }
  })

  it('names only the sellers the deployment starts with, whatever test sellers it lists', async () => {
    const { avow, tools } = folder({ ...on, suggested: { ...suggested, sellers: ['sandbox-gpu'] } })
    await tools().call('set_up_avow', {})
    expect((avow.asks as Sent[])[0]?.terms.buyer.suppliers).toEqual(['sandbox-gpu'])
  })

  it('still resumes a setup that waits when called with nothing, in this server or another', async () => {
    const { avow, tools } = folder()
    const first = tools()
    const started = await first.call('set_up_avow', { ...input, name: 'Research agent' })
    for (const server of [first, tools()]) {
      const told = await server.call('set_up_avow', {})
      expect(told.structured).toMatchObject({
        requestId: (started.structured as { requestId: string }).requestId,
      })
      expect(told.text).toContain('"Research agent"')
      expect(told.text).not.toContain("Avow's suggestion")
    }
    // Each ask Avow heard is the first one's, so nothing new was proposed.
    expect(new Set((avow.asks as Sent[]).map((a) => a.terms.label))).toEqual(
      new Set(['Research agent']),
    )
  })

  it("starts afresh with nothing once the folder's setup was cancelled", async () => {
    const { avow, tools } = folder()
    const server = tools()
    await server.call('set_up_avow', input)
    await server.call('cancel_setup', {})
    const told = await server.call('set_up_avow', {})
    expect(told.text).toContain('Proposed setting up')
    expect((avow.asks as Sent[]).at(-1)?.terms.label).toBe('Claude Desktop')
    // What followed the cancelled one says nothing over the new one once it hears.
    await new Promise((done) => setTimeout(done, 6_000))
    expect(server.setup.running()).toBe(true)
    expect((await server.call('setup_status', {})).structured).toMatchObject({ at: 'waiting' })
  }, 20_000)

  it('answers two calls with nothing at once with the one setup they started', async () => {
    const { avow, tools } = folder()
    const server = tools()
    const told = await Promise.all([1, 2].map(() => server.call('set_up_avow', {})))
    for (const { structured } of told) expect(structured).toMatchObject({ at: 'waiting' })
    expect(avow.asks).toHaveLength(1)
  })

  it("leaves a want's setup that ended to its own answer, and starts nothing in its place", async () => {
    const { avow, tools } = folder()
    const proposal = readSetupInput({ ...input, name: 'Research agent' })
    await tools().setup.start(proposal, { forWant: true })
    avow.end({ state: 'cancelled', at: String(NOW) })
    await tools()
      .call('set_up_avow', {})
      .catch(() => null)
    expect((avow.asks as Sent[]).every((a) => a.terms.label === 'Research agent')).toBe(true)
  })

  it("never starts beside a setup it can't read", async () => {
    const { avow, tools } = folder()
    await tools().call('set_up_avow', input)
    let choicesRead = 0
    const down = (async (i: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(String(i))
      if (pathname === SANDBOX_PATHS.setupChoices) choicesRead += 1
      return pathname.startsWith(`${SANDBOX_PATHS.setupRequests}/`)
        ? json({ error: { reason: 'request.invalid' } }, 404)
        : avow.fetch(i, init)
    }) as typeof globalThis.fetch
    // It keeps trying to read the one it knows of, so this waits long enough for a new ask to show.
    const resuming = tools({ fetch: down })
      .call('set_up_avow', {})
      .catch(() => null)
    await Promise.race([resuming, new Promise((done) => setTimeout(done, 1_500))])
    // It drafts nothing either, so Avow's figures are never read.
    expect(choicesRead).toBe(0)
    expect((avow.asks as Sent[]).every((a) => a.terms.label === 'Research agent')).toBe(true)
  })

  it('says what a setup needs when called with nothing and no figures are suggested', async () => {
    const { avow, tools } = folder({ ...on, suggested: undefined })
    await expect(tools().call('set_up_avow', {})).rejects.toThrow(
      "A buyer's mandate is required for now",
    )
    expect(avow.asks).toEqual([])
  })

  it('asks for the limits where the figures are off, and sends nothing', async () => {
    for (const off of [
      { ...on, askAbovePrice: false },
      { ...on, suggested: undefined },
    ]) {
      const avow = avowWith(off)
      const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
      await expect(tools.call('set_up_avow', { name: 'Shopping agent' })).rejects.toThrow(
        "A buyer's mandate is required for now",
      )
      expect(avow.asks).toEqual([])
    }
  })

  it("stops when it can't read the figures, unless the call gives every limit", async () => {
    const avow = avowWith(null)
    const tools = setupTools({ store: memoryStore(), fetch: avow.fetch })
    await expect(tools.call('set_up_avow', { name: 'Shopping agent' })).rejects.toThrow(
      "couldn't read which setups Avow takes",
    )
    const told = await tools.call('set_up_avow', input)
    expect(told.text).toContain('Proposed setting up')
    expect(told.text).not.toContain("Avow's suggestion")
  }, 15_000)
})

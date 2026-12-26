import {
  type Approval,
  approvalTypedData,
  BOUND_SIGNATURE,
  budgetBuyer,
  chainedJobTerms,
  chainedTerms,
  digestOf,
  discloseSection,
  dollars,
  gpuReservationTerms,
  type HumanApproval,
  JOB_CATEGORY,
  type Mandate,
  MESSAGE_VERSIONS,
  PRODUCTION_PROFILE,
  parseTerms,
  type ReasonCode,
  type Signed,
  TESTNET_DEMO_PROFILE,
  type Terms,
  type TermsAgreement,
  termsAgreementTypedData,
  termsHash,
  termsPrice,
  testnetDemoJobTerms,
  testnetDemoTerms,
  testnetDemoTermsV1,
  toWire,
  verifyApiRequest,
} from '@avow-finance/spec'
import { type DependencyRecord, LOCK_ABI, type PinnedLockReader } from '@avow-finance/verifier'
import {
  type Address,
  createClient,
  custom,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  type Hex,
  recoverAddress,
  toHex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { tempoModerato } from 'viem/chains'
import { Abis, Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  type AgentConfig,
  BookingError,
  type CommittedTerms,
  createAgent,
  type PreparedBooking,
} from './agent.js'
import type { AvowApi } from './avow-api.js'
import { agentRequestKey, httpAvowApi } from './http.js'
import { type Call, RESERVE_ABI } from './lock.js'
import { SendError } from './send.js'
import {
  ARBITER,
  bookingFixture,
  D,
  gpuBooking,
  id,
  LOCK,
  lockRecord,
  NOW,
  START,
  startReceipt,
  TOKEN,
} from './test/fixture.js'

const LANDED_IN = 7n
const quick = { prepareTries: 1, sendTries: 1, signings: 1, wait: 1, receiptTimeout: 50 }

/**
 * A chain that answers reads of the lock with what it holds once the agent's reserve landed, the
 * finalized block at the time a test sets, and receipts for the hashes a test says landed. It
 * records the block every read of the lock named.
 */
function lockChain() {
  const state = {
    holds: null as Approval | null,
    /** What a read as of a past block shows, when a test makes it differ from the latest. */
    heldBefore: undefined as Approval | null | undefined,
    readAt: [] as unknown[],
    /** How many reads of the lock fail before one answers. */
    readErrors: 0,
    /** The finalized block's time, past every approval's expiry unless a test moves it. */
    finalTime: START + 86_400n,
    landed: new Set<string>(),
    /** Hashes whose receipts show a reverted transaction. */
    reverted: new Set<string>(),
  }
  const client = createClient({
    chain: tempoModerato,
    transport: custom(
      {
        async request({ method, params }) {
          if (method === 'eth_getBlockByNumber') {
            return {
              number: toHex(LANDED_IN + 10n),
              timestamp: toHex(state.finalTime),
              hash: id('a block'),
              parentHash: id('its parent'),
              transactions: [],
            }
          }
          if (method === 'eth_getTransactionReceipt') {
            const [hash] = params as [Hex]
            if (!state.landed.has(hash) && !state.reverted.has(hash)) return null
            return {
              status: state.reverted.has(hash) ? '0x0' : '0x1',
              transactionHash: hash,
              blockNumber: toHex(LANDED_IN),
              blockHash: id('a block'),
              logs: [{ address: LOCK, topics: [], data: '0x', logIndex: '0x0' }],
            }
          }
          if (method !== 'eth_call') throw new Error(`the test reached the chain with ${method}`)
          const [call, block] = params as [{ to: Address; data: Hex }, unknown]
          state.readAt.push(block)
          if (state.readErrors > 0) {
            state.readErrors--
            throw new Error('429 Too Many Requests')
          }
          if (call.to.toLowerCase() !== LOCK) throw new Error(`a read of ${call.to}`)
          const { functionName } = decodeFunctionData({ abi: LOCK_ABI, data: call.data })
          if (functionName === 'token') {
            return encodeFunctionResult({
              abi: LOCK_ABI,
              functionName: 'token',
              result: TOKEN.token,
            })
          }
          if (functionName === 'commitment') {
            const past = block !== 'latest' && state.heldBefore !== undefined
            return encodeFunctionResult({
              abi: LOCK_ABI,
              functionName: 'commitment',
              result: lockRecord(past ? (state.heldBefore ?? null) : state.holds) as never,
            })
          }
          throw new Error(`a read of ${functionName}`)
        },
      },
      { retryCount: 0 },
    ),
  })
  return { state, client }
}

async function setup(options: Parameters<typeof bookingFixture>[0] = {}) {
  const f = await bookingFixture(options)
  const chain = lockChain()
  const sent: Call[][] = []
  const clock = { now: NOW }
  const sending = {
    /** What the lock holds after the transaction lands, the approval it carried by default. */
    holds: (approval: Approval): Approval | null => approval,
    fail: null as Error | null,
    /** Whether the lock holds the approval when the send fails anyway. */
    landsAnyway: false,
  }
  const send: NonNullable<AgentConfig['send']> = async (c) => {
    f.calls.push('send')
    sent.push(c)
    const last = f.approvals.at(-1)
    if (sending.fail) {
      if (sending.landsAnyway && last) chain.state.holds = last.message
      throw sending.fail
    }
    chain.state.holds = last ? sending.holds(last.message) : null
    return { transactionHash: id('the reserve transaction'), blockNumber: LANDED_IN }
  }
  const config: AgentConfig<typeof f.avow> = {
    client: chain.client,
    key: f.key,
    mandate: f.signedMandate,
    token: TOKEN,
    profile: TESTNET_DEMO_PROFILE,
    avow: f.avow,
    now: () => clock.now,
    send,
    limits: quick,
  }
  return { ...f, chain, sent, clock, sending, config, agent: createAgent(config) }
}

const book = (
  s: Awaited<ReturnType<typeof setup>>,
  change: Parameters<typeof gpuBooking>[0] = {},
) =>
  s.agent.book({
    supplier: s.connection,
    terms: gpuReservationTerms(gpuBooking(change)),
    category: 'compute',
  })

/** Version 3 terms relying on a booking in a lock that doesn't exist, typed as a booking's. */
const relyingOnAnother = () =>
  chainedTerms(gpuReservationTerms(gpuBooking()), [
    {
      on: {
        kind: 'commitment',
        chainId: 42431,
        lock: '0x000000000000000000000000000000000000dead',
        commitmentId: id('no such booking'),
        side: 'buyer',
        termsHash: id('no such terms'),
      },
      condition: 'accepted',
      disclosed: 'subject',
    },
  ]) as never

/** Books, and returns the commitment's id, with the lock holding its reserve. */
async function booked(s: Awaited<ReturnType<typeof setup>>): Promise<Hex> {
  const result = await book(s)
  if (!result.ok) throw new Error(result.reason)
  s.calls.length = 0
  return result.commitment.commitmentId
}

describe('booking with a supplier', () => {
  it('agrees the terms, has Avow approve, checks the approval and funds the reserve', async () => {
    const s = await setup()
    const result = await book(s)
    if (!result.ok) throw new Error(result.reason)
    expect(s.calls).toEqual(['signAgreement', 'approveReserve', 'send'])
    const c = result.commitment
    expect(c.termsHash).toBe(termsHash(c.terms, c.salt))
    expect(c.reservedIn).toBe(id('the reserve transaction'))

    // The agreement both sides signed names the commitment, both businesses and the mandate.
    const agreement = c.agreement
    expect(agreement.message).toMatchObject({
      commitmentId: c.commitmentId,
      termsHash: c.termsHash,
      category: 'compute',
      buyerBusinessId: 'biz_buyer',
      supplierBusinessId: 'biz_supplier',
      mandateHash: s.mHash,
      expiry: NOW + 600n,
    })
    const digest = digestOf(termsAgreementTypedData(agreement.message, D))
    const buyer = await recoverAddress({ hash: digest, signature: agreement.buyerSignature })
    expect(buyer.toLowerCase()).toBe(s.key.accessKeyAddress.toLowerCase())

    // Avow got the agreement, the salt and the request as the agent's key funds it.
    const [request] = s.requests
    expect(request).toMatchObject({ salt: c.salt, fundedBy: 'agent' })
    expect(request?.request).toMatchObject({
      commitmentId: c.commitmentId,
      agentKey: s.key.accessKeyAddress,
      supplier: 'biz_supplier',
      payee: s.supplier.payee,
    })

    // One transaction approves the lock to pull the reserve, then calls reserve with the approval.
    const [calls] = s.sent
    if (!calls) throw new Error('nothing was sent')
    const [approve, reserve] = calls
    expect(approve?.to).toBe(TOKEN.token)
    const [spender, amount] = decodeFunctionData({ abi: Abis.tip20, data: approve?.data ?? '0x' })
      .args as [Address, bigint]
    expect(spender.toLowerCase()).toBe(LOCK)
    expect(amount).toBe(500_000_000n)
    expect(reserve?.to).toBe(LOCK)
    expect(reserve?.data).toBe(
      encodeFunctionData({
        abi: RESERVE_ABI,
        functionName: 'reserve',
        args: [approvalTypedData(c.approval.message, D).message, c.approval.signature],
      }),
    )

    // It read the lock as of the block the reserve landed in, never an older one.
    expect(s.chain.state.readAt).toEqual(['0x7', '0x7'])
  })

  it('refuses terms that break their rules before asking anyone', async () => {
    const s = await setup()
    const production = createAgent({ ...s.config, profile: PRODUCTION_PROFILE })
    // A 10-minute contest window is the testnet profile's, and production refuses it.
    expect(
      await production.book({
        supplier: s.connection,
        terms: gpuReservationTerms(gpuBooking()),
        category: 'compute',
      }),
    ).toEqual({ ok: false, reason: 'terms.contest_window_short' })
    expect(s.calls).toEqual([])
  })

  it('books terms built outside the SDK, such as ones read from JSON, and carries them unchanged', async () => {
    const s = await setup()
    // Terms as another service would send them, read with the spec's own parser.
    const parsed = parseTerms(JSON.parse(JSON.stringify(toWire(gpuReservationTerms(gpuBooking())))))
    if (!parsed.ok) throw new Error(parsed.reason)
    const result = await s.agent.book({
      supplier: s.connection,
      terms: parsed.value,
      category: 'compute',
    })
    if (!result.ok) throw new Error(result.reason)
    expect(result.commitment.terms).toBe(parsed.value)
    expect(s.requests[0]?.request.terms).toBe(parsed.value)
    expect(result.commitment.termsHash).toBe(termsHash(parsed.value, result.commitment.salt))
  })

  it("refuses terms built outside the SDK that break their template's rules or aren't version 2, before asking anyone", async () => {
    const s = await setup()
    const terms = gpuReservationTerms(gpuBooking())
    const larger = { ...terms, backing: { ...terms.backing, amount: terms.backing.amount + 1n } }
    expect(
      await s.agent.book({ supplier: s.connection, terms: larger, category: 'compute' }),
    ).toEqual({ ok: false, reason: 'terms.reserve_mismatch' })
    // Version 1 terms stay readable for commitments made under them, and no new commitment takes them.
    const older = testnetDemoTermsV1(START, '0x000000000000000000000000000000000000a4b1')
    expect(
      await s.agent.book({ supplier: s.connection, terms: older as never, category: 'compute' }),
    ).toEqual({ ok: false, reason: 'terms.version_unknown' })
    expect(s.calls).toEqual([])
  })

  it('refuses a booking that relies on another before anything is signed or sent to Avow', async () => {
    // Until the agent checks the bookings it relies on, a version 3 booking never reaches its key,
    // the supplier or Avow, even one that names a lock that doesn't exist.
    const s = await setup()
    expect(
      await s.agent.book({
        supplier: s.connection,
        terms: relyingOnAnother(),
        category: 'compute',
      }),
    ).toEqual({ ok: false, reason: 'terms.version_unknown' })
    expect(s.calls).toEqual([])
    expect(s.sent).toEqual([])
  })

  it('refuses version 3 itself, before the mandate check runs', async () => {
    // With the mandate expired, the mandate check refuses a plain booking with its own reason, so
    // only the agent's own refusal gives this one.
    const s = await setup()
    s.clock.now = NOW + 86_400n
    expect(await book(s)).toEqual({ ok: false, reason: 'mandate.expired' })
    expect(
      await s.agent.book({
        supplier: s.connection,
        terms: relyingOnAnother(),
        category: 'compute',
      }),
    ).toEqual({ ok: false, reason: 'terms.version_unknown' })
    expect(s.calls).toEqual([])
    expect(s.sent).toEqual([])
  })

  it("refuses a booking the mandate doesn't allow before asking anyone, as Avow and the verifier do", async () => {
    const other = await setup()
    const elsewhere = await other.agent.book({
      supplier: { ...other.connection, profile: { ...other.supplier, businessId: 'biz_other' } },
      terms: gpuReservationTerms(gpuBooking()),
      category: 'compute',
    })
    expect(elsewhere).toEqual({ ok: false, reason: 'mandate.supplier_not_allowed' })

    const s = await setup({ mandate: { categories: ['service'] } })
    expect(
      await s.agent.book({
        supplier: s.connection,
        terms: gpuReservationTerms(gpuBooking()),
        category: 'compute',
      }),
    ).toEqual({ ok: false, reason: 'mandate.category_not_allowed' })
    // A GPU reservation filed as a service is refused, so a services-only mandate books no GPUs.
    expect(
      await s.agent.book({
        supplier: s.connection,
        terms: gpuReservationTerms(gpuBooking()),
        category: 'service',
      }),
    ).toEqual({ ok: false, reason: 'terms.category_mismatch' })
    const short = await setup({ mandate: { expiry: START + 60n } })
    expect(await book(short)).toEqual({ ok: false, reason: 'mandate.ends_before_window' })
    const capped = await setup({ mandate: { capPerCommitment: dollars(400) } })
    expect(await book(capped)).toEqual({ ok: false, reason: 'mandate.over_commitment_cap' })
    for (const x of [other, s, short, capped]) expect(x.calls).toEqual([])
  })

  it('refuses to book a reserve the mandate sends to the administrator without their approval', async () => {
    const s = await setup({ mandate: { approvalRule: { kind: 'always' } } })
    expect(await book(s)).toEqual({ ok: false, reason: 'approval.human_required' })
    expect(s.calls).toEqual([])
  })

  it("refuses to book when the mandate doesn't permit reserves", async () => {
    const s = await setup({ mandate: { actions: ['start'] } })
    expect(await book(s)).toEqual({ ok: false, reason: 'mandate.action_not_permitted' })
    expect(s.calls).toEqual([])
  })

  it('refuses a supplier signature from another key, before Avow sees the agreement', async () => {
    const s = await setup()
    s.hooks.signAgreementWith = privateKeyToAccount(generatePrivateKey())
    expect(await book(s)).toEqual({ ok: false, reason: 'message.signature_invalid' })
    expect(s.calls).toEqual(['signAgreement'])
  })

  it("passes on Avow's refusal with its decision, and sends nothing", async () => {
    const s = await setup()
    s.hooks.refusal = 'mandate.over_open_reserves_cap'
    expect(await book(s)).toEqual({
      ok: false,
      reason: 'mandate.over_open_reserves_cap',
      decisionId: 'dec_1',
    })
    expect(s.sent).toEqual([])
  })

  it('funds only an approval that says exactly what the terms and the mandate say', async () => {
    const other: Address = '0x000000000000000000000000000000000000dead'
    const cases: [Partial<Approval>, string][] = [
      [{ commitmentId: id('another commitment') }, 'approval.commitment_mismatch'],
      [{ supplier: other }, 'approval.parties_mismatch'],
      [{ supplierSigner: other }, 'approval.parties_mismatch'],
      [{ payee: other }, 'approval.parties_mismatch'],
      [{ token: '0x20c0000000000000000000000000000000000002' }, 'approval.terms_mismatch'],
      [{ side: 'supplier' }, 'approval.terms_mismatch'],
      [{ amount: 500_000_001n }, 'approval.terms_mismatch'],
      [{ releaseDate: START + 1801n }, 'approval.terms_mismatch'],
      [{ termsHash: id('other terms') }, 'approval.terms_mismatch'],
      [{ charges: [] }, 'approval.charges_mismatch'],
      [{ arbiter: other }, 'approval.dispute_mismatch'],
      [{ mandateHash: id('another mandate') }, 'approval.mandate_mismatch'],
      [{ capPerCommitment: 500_000_001n }, 'approval.mandate_mismatch'],
      [{ capOpenReserves: 1_500_000_001n }, 'approval.mandate_mismatch'],
      [{ fundingKey: other }, 'approval.mandate_mismatch'],
      [{ expiry: NOW }, 'message.expired'],
      [{ expiry: NOW + 301n }, 'message.validity_too_long'],
    ]
    for (const [change, reason] of cases) {
      const s = await setup()
      s.hooks.approvalChange = change
      expect(await book(s), JSON.stringify(Object.keys(change))).toEqual({
        ok: false,
        reason,
        decisionId: 'dec_1',
      })
      expect(s.sent).toEqual([])
    }
  })

  it('funds no approval the lock would refuse as past its acceptance deadline', async () => {
    const s = await setup()
    // Avow answers late, after the window opened, with an approval that hasn't itself expired.
    s.hooks.approvalChange = { expiry: START + 60n }
    s.hooks.afterApproval = () => {
      s.clock.now = START
    }
    expect(await book(s)).toEqual({
      ok: false,
      reason: 'authorization.accept_by_passed',
      decisionId: 'dec_1',
    })
    expect(s.sent).toEqual([])
  })

  it('funds only an approval signed for this chain and lock', async () => {
    const cases: [Partial<Signed<Approval>>, string][] = [
      [{ chainId: 1 }, 'message.wrong_chain'],
      [{ lock: '0x00000000000000000000000000000000000010c5' }, 'message.wrong_contract'],
      [{ schemaVersion: '9' }, 'message.schema_unknown'],
    ]
    for (const [change, reason] of cases) {
      const s = await setup()
      s.hooks.envelopeChange = change
      expect(await book(s)).toEqual({ ok: false, reason, decisionId: 'dec_1' })
      expect(s.sent).toEqual([])
    }
  })
})

/** The supplier's compute booking a job relies on, in the supplier's own lock. */
const SUPPLIER_LOCK: Address = '0x00000000000000000000000000000000000010c6'
const FACTORY: Address = '0x00000000000000000000000000000000000fac01'
const UPSTREAM = testnetDemoTerms(START, ARBITER)
const UPSTREAM_SALT = `0x${'77'.repeat(32)}` as const
const COMPUTE = {
  kind: 'commitment',
  chainId: 42431,
  lock: SUPPLIER_LOCK,
  commitmentId: id('the compute'),
  side: 'buyer',
  termsHash: termsHash(UPSTREAM, UPSTREAM_SALT),
} as const
const SHOWN = JSON.parse(
  JSON.stringify(toWire(discloseSection(UPSTREAM, UPSTREAM_SALT, 'subject'))),
)
const READ_AT = { number: 99n, hash: id('block 99'), timestamp: NOW - 1n }

/** A reader of the supplier's lock, holding the compute booking as the GPU cloud accepted it. */
function computeReader(account: Address, record: Partial<DependencyRecord> = {}): PinnedLockReader {
  return {
    chainId: 42431,
    factory: FACTORY,
    head: async () => READ_AT,
    blockHash: async () => READ_AT.hash,
    isLock: async () => true,
    lockFields: async () => ({ factory: FACTORY, account }),
    commitment: async () => ({
      state: 'accepted',
      hasReport: false,
      termsHash: COMPUTE.termsHash,
      supplier: '0x00000000000000000000000000000000000c10ad',
      freeCancelBy: NOW - 60n,
      ...record,
    }),
  }
}

/** The supplier's signed quote for a job relying on its compute, as the customer receives it. */
async function quoteFor(
  s: Awaited<ReturnType<typeof setup>>,
  change: { terms?: CommittedTerms; agreement?: Partial<TermsAgreement> } = {},
) {
  const terms =
    change.terms ??
    chainedJobTerms(testnetDemoJobTerms(START, ARBITER), [
      { on: COMPUTE, condition: 'accepted', disclosed: 'subject' },
    ])
  const salt = `0x${'42'.repeat(32)}` as const
  const agreement: TermsAgreement = {
    commitmentId: id('the job'),
    termsHash: termsHash(terms, salt),
    // A job falls under the job category, and anything else under the buyer's own.
    category: terms.template === 'job/1' ? JOB_CATEGORY : 'compute',
    buyerBusinessId: 'biz_buyer',
    supplierBusinessId: 'biz_supplier',
    mandateHash: s.mHash,
    nonce: 9n,
    expiry: NOW + 300n,
    ...change.agreement,
  }
  // The supplier's signing key signs the agreement as sent, whatever it names.
  const supplierSignature = await s.supplierKey.sign({
    hash: digestOf(termsAgreementTypedData(agreement, D)),
  })
  return { supplier: s.supplier, terms, salt, agreement, supplierSignature, disclosed: [SHOWN] }
}

/** An agent that reads the supplier's lock through the reader given. */
async function quoting(record: Partial<DependencyRecord> = {}) {
  const s = await setup({ mandate: { categories: ['compute', JOB_CATEGORY] } })
  const reader = computeReader(s.supplier.account, record)
  return { ...s, agent: createAgent({ ...s.config, dependencies: { readers: [reader] } }) }
}

/** The limits of the mandate a setup's budget of $1,500 lands, as budgetBuyer builds them. */
const budgetMandate = (() => {
  const b = budgetBuyer(
    {
      amount: dollars(1500),
      weeklyTotal: dollars(4500),
      suppliers: ['biz_supplier'],
      expiry: NOW + 7n * 86_400n,
    },
    { amount: dollars(1500), weeklyTotal: dollars(4500) },
  )
  return {
    categories: [...(b.categories ?? [])],
    capPerCommitment: b.capPerCommitment,
    capOpenReserves: b.capOpenReserves,
    ...(b.priceLimit === undefined ? {} : { priceCapPerCommitment: b.priceLimit }),
    ...(b.pricePeriodLimit ? { pricePeriodLimit: b.pricePeriodLimit } : {}),
    approvalRule: { kind: 'never' as const },
  }
})()

describe('committing to a quote the supplier signed', () => {
  it('checks the compute on Avow’s approval, then funds, and says which block it read', async () => {
    const s = await quoting()
    const quote = await quoteFor(s)
    const result = await s.agent.commitToQuote(quote)
    if (!result.ok) throw new Error(result.reason)
    expect(s.calls).toEqual(['approveReserve', 'send'])
    expect(result.dependencies).toEqual([{ on: COMPUTE, block: READ_AT }])
    expect(result.commitment).toMatchObject({
      commitmentId: id('the job'),
      terms: quote.terms,
      termsHash: quote.agreement.termsHash,
      reservedIn: id('the reserve transaction'),
    })
    // Avow got the terms in full, and both sides signed the agreement the supplier sent.
    expect(s.requests[0]?.request.terms).toEqual(quote.terms)
    const signed = result.commitment.agreement
    expect(signed.supplierSignature).toBe(quote.supplierSignature)
    const digest = digestOf(termsAgreementTypedData(quote.agreement, D))
    const buyer = await recoverAddress({ hash: digest, signature: signed.buyerSignature })
    expect(buyer.toLowerCase()).toBe(s.key.accessKeyAddress.toLowerCase())
  })

  it('refuses compute the check refuses, with the block, after Avow decided and before any money moves', async () => {
    const s = await quoting({ freeCancelBy: NOW + 30n })
    const result = await s.agent.commitToQuote(await quoteFor(s))
    expect(result).toEqual({
      ok: false,
      reason: 'dependency.cancellable',
      layer: 'sdk',
      index: 0,
      block: READ_AT,
      decisionId: 'dec_1',
    })
    expect(s.calls).toEqual(['approveReserve'])
  })

  it('names Avow when Avow refuses, and the SDK when its own check refuses what Avow approved', async () => {
    const s = await quoting()
    s.hooks.refusal = 'mandate.over_commitment_cap'
    expect(await s.agent.commitToQuote(await quoteFor(s))).toEqual({
      ok: false,
      reason: 'mandate.over_commitment_cap',
      layer: 'avow',
      decisionId: 'dec_1',
    })
    s.hooks.refusal = null
    s.hooks.approvalChange = { amount: 1n }
    expect(await s.agent.commitToQuote(await quoteFor(s))).toMatchObject({
      ok: false,
      layer: 'sdk',
      decisionId: 'dec_1',
    })
    expect(s.calls).toEqual(['approveReserve', 'approveReserve'])
  })

  it('refuses a job its own mandate check refuses after Avow approved, before any money moves', async () => {
    // Avow's stand-in approves whatever it's asked, so only the SDK's check of the checked terms
    // stands between the approval and the reserve here.
    const s = await quoting()
    const wrongCategory = await s.agent.commitToQuote(
      await quoteFor(s, { agreement: { category: 'compute' } }),
    )
    expect(wrongCategory).toEqual({
      ok: false,
      reason: 'terms.category_mismatch',
      layer: 'sdk',
      decisionId: 'dec_1',
    })
    const capped = await setup({
      mandate: { categories: ['compute', JOB_CATEGORY], capPerCommitment: dollars(5) },
    })
    const agent = createAgent({
      ...capped.config,
      dependencies: { readers: [computeReader(capped.supplier.account)] },
    })
    // The job's reserve is its largest charge, $10, over the mandate's $5 for one commitment.
    expect(await agent.commitToQuote(await quoteFor(capped))).toEqual({
      ok: false,
      reason: 'mandate.over_commitment_cap',
      layer: 'sdk',
      decisionId: 'dec_1',
    })
    expect(s.calls).toEqual(['approveReserve'])
    expect(capped.calls).toEqual(['approveReserve'])
  })

  it("refuses a job priced over the mandate's price limit before it signs or asks Avow", async () => {
    // The job's price is $40, paid on delivery, a dollar over the limit.
    const priced = await setup({
      mandate: { categories: ['compute', JOB_CATEGORY], priceCapPerCommitment: dollars(39) },
    })
    const agent = createAgent({
      ...priced.config,
      dependencies: { readers: [computeReader(priced.supplier.account)] },
    })
    expect(await agent.commitToQuote(await quoteFor(priced))).toEqual({
      ok: false,
      reason: 'mandate.over_price_limit',
      layer: 'sdk',
    })
    expect(priced.calls).toEqual([])
    const fits = await setup({
      mandate: { categories: ['compute', JOB_CATEGORY], priceCapPerCommitment: dollars(40) },
    })
    const roomy = createAgent({
      ...fits.config,
      dependencies: { readers: [computeReader(fits.supplier.account)] },
    })
    expect((await roomy.commitToQuote(await quoteFor(fits))).ok).toBe(true)
  })

  it('signs a quote a person decides without asking Avow, and marks it as theirs', async () => {
    const s = await setup({ mandate: { approvalRule: { kind: 'always' } } })
    const quote = await quoteFor(s, { terms: gpuReservationTerms(gpuBooking()) })
    const ready = await s.agent.prepareQuote(quote)
    if (!ready.ok) throw new Error(ready.reason)
    expect(ready.needsPerson).toBe(true)
    expect(ready.prepared.terms).toEqual(quote.terms)
    const digest = digestOf(termsAgreementTypedData(quote.agreement, D))
    const buyer = await recoverAddress({
      hash: digest,
      signature: ready.prepared.agreement.buyerSignature,
    })
    expect(buyer.toLowerCase()).toBe(s.key.accessKeyAddress.toLowerCase())
    // The quote alone books nothing under that mandate.
    expect(await s.agent.commitToQuote(quote)).toEqual({
      ok: false,
      reason: 'approval.human_required',
      layer: 'sdk',
    })
    expect(s.calls).toEqual([])
  })

  it('prepares no quote past a limit, from another signer or that relies on another booking', async () => {
    const capped = await setup({
      mandate: { approvalRule: { kind: 'always' }, capPerCommitment: 1n },
    })
    const plain = { terms: gpuReservationTerms(gpuBooking()) }
    expect(await capped.agent.prepareQuote(await quoteFor(capped, plain))).toEqual({
      ok: false,
      reason: 'mandate.over_commitment_cap',
    })
    const s = await setup({ mandate: { approvalRule: { kind: 'always' } } })
    const quote = await quoteFor(s, plain)
    const forged = { ...quote, supplierSignature: `0x${'11'.repeat(65)}` as const }
    expect(await s.agent.prepareQuote(forged)).toEqual({
      ok: false,
      reason: 'message.signature_invalid',
    })
    expect(await s.agent.prepareQuote(await quoteFor(s))).toMatchObject({ ok: false })
    expect([...capped.calls, ...s.calls]).toEqual([])
  })

  it("refuses a reseller's GPU booking under a setup's weekly budget before it signs or asks Avow", async () => {
    const budget = budgetMandate
    const b = await setup({ mandate: budget })
    const agent = createAgent({
      ...b.config,
      dependencies: { readers: [computeReader(b.supplier.account)] },
    })
    const resold = chainedTerms(gpuReservationTerms(gpuBooking()), [
      { on: COMPUTE, condition: 'accepted', disclosed: 'subject' },
    ])
    expect(await agent.commitToQuote(await quoteFor(b, { terms: resold }))).toEqual({
      ok: false,
      reason: 'mandate.budget_dependencies',
      layer: 'sdk',
    })
    expect(b.calls).toEqual([])
    // A plain GPU booking under the same budget goes ahead.
    const plain = await quoteFor(b, { terms: gpuReservationTerms(gpuBooking()) })
    expect((await agent.commitToQuote(plain)).ok).toBe(true)
    // The same booking relying on another commitment passes this rule under any other mandate.
    const other = await setup({
      mandate: { ...budget, approvalRule: { kind: 'above', amount: dollars(1500) } },
    })
    const reseller = createAgent({
      ...other.config,
      dependencies: { readers: [computeReader(other.supplier.account)] },
    })
    const tried = await reseller.commitToQuote(await quoteFor(other, { terms: resold }))
    expect(tried.ok || tried.reason !== 'mandate.budget_dependencies').toBe(true)
  })

  it('keeps the rule once a mandate replaces the budget the key began under', async () => {
    // The administrator replaced the budget with a mandate that no longer has its shape, such as
    // after a harmless change. The key began under the budget, so the rule still holds.
    const now = await setup({
      mandate: {
        categories: ['compute', 'service'],
        approvalRule: { kind: 'above', amount: dollars(1500) },
      },
    })
    const first = {
      ...now.config.mandate.message,
      ...budgetMandate,
    }
    const resold = chainedTerms(gpuReservationTerms(gpuBooking()), [
      { on: COMPUTE, condition: 'accepted', disclosed: 'subject' },
    ])
    const deps = { readers: [computeReader(now.supplier.account)] }
    const began = createAgent({ ...now.config, keyMandate: first, dependencies: deps })
    expect(await began.commitToQuote(await quoteFor(now, { terms: resold }))).toEqual({
      ok: false,
      reason: 'mandate.budget_dependencies',
      layer: 'sdk',
    })
    expect(now.calls).toEqual([])
    // The same replacement for a key that began some other way books it.
    const other = createAgent({ ...now.config, dependencies: deps })
    const tried = await other.commitToQuote(await quoteFor(now, { terms: resold }))
    expect(tried.ok || tried.reason !== 'mandate.budget_dependencies').toBe(true)
  })

  it('refuses a job that would pass the limit over a period before it signs, counting what it was told', async () => {
    // The job's price is $40, and the agent has committed $61 of its $100 in the window.
    const limited = await setup({
      mandate: {
        categories: ['compute', JOB_CATEGORY],
        pricePeriodLimit: { amount: dollars(100), period: 86_400n },
      },
    })
    const counted: bigint[] = []
    const agent = createAgent({
      ...limited.config,
      dependencies: { readers: [computeReader(limited.supplier.account)] },
      committedInPeriod: async (period) => {
        counted.push(period)
        return dollars(61)
      },
    })
    expect(await agent.commitToQuote(await quoteFor(limited))).toEqual({
      ok: false,
      reason: 'mandate.over_price_period_limit',
      layer: 'sdk',
    })
    expect(limited.calls).toEqual([])
    expect(counted).toEqual([86_400n])
  })

  it('refuses a booking it has no reader for', async () => {
    const s = await setup({ mandate: { categories: ['compute', JOB_CATEGORY] } })
    const result = await s.agent.commitToQuote(await quoteFor(s))
    expect(result).toMatchObject({ ok: false, reason: 'dependency.lock_unknown', layer: 'sdk' })
    expect(s.calls).toEqual(['approveReserve'])
  })

  it('refuses a job that names no compute before anything is signed, as Avow would', async () => {
    const s = await quoting()
    const result = await s.agent.commitToQuote(
      await quoteFor(s, { terms: testnetDemoJobTerms(START, ARBITER) }),
    )
    expect(result).toEqual({ ok: false, reason: 'dependency.required', layer: 'sdk' })
    expect(s.calls).toEqual([])
  })

  it('refuses an agreement that names another buyer, mandate, supplier or terms, or the wrong time', async () => {
    const s = await quoting()
    const cases: [Partial<TermsAgreement>, string][] = [
      [{ buyerBusinessId: 'biz_other' }, 'agreement.parties_mismatch'],
      [{ mandateHash: id('another mandate') }, 'agreement.parties_mismatch'],
      [{ supplierBusinessId: 'biz_other' }, 'agreement.parties_mismatch'],
      [{ termsHash: id('other terms') }, 'terms.hash_mismatch'],
      [{ expiry: NOW }, 'message.expired'],
      [{ expiry: NOW + 601n }, 'message.validity_too_long'],
    ]
    for (const [agreement, reason] of cases) {
      const result = await s.agent.commitToQuote(await quoteFor(s, { agreement }))
      expect(result, reason).toEqual({ ok: false, reason, layer: 'sdk' })
    }
    expect(s.calls).toEqual([])
  })

  it('refuses a supplier signature from another key, before Avow sees the agreement', async () => {
    const s = await quoting()
    const quote = await quoteFor(s)
    const other = await privateKeyToAccount(generatePrivateKey()).sign({
      hash: digestOf(termsAgreementTypedData(quote.agreement, D)),
    })
    const result = await s.agent.commitToQuote({ ...quote, supplierSignature: other })
    expect(result).toEqual({ ok: false, reason: 'message.signature_invalid', layer: 'sdk' })
    expect(s.calls).toEqual([])
  })

  it('funds a version 2 quote after the mandate check, as book does', async () => {
    const s = await quoting()
    const terms = gpuReservationTerms(gpuBooking())
    const result = await s.agent.commitToQuote({ ...(await quoteFor(s, { terms })), disclosed: [] })
    if (!result.ok) throw new Error(result.reason)
    expect(result.dependencies).toEqual([])
    expect(s.calls).toEqual(['approveReserve', 'send'])
  })
})

describe('when funding the reserve goes wrong', () => {
  const sendError = (outcome: 'failed' | 'unknown', signings = 1) =>
    new SendError(`the send ended ${outcome}`, outcome, { hashes: [id('a hash')], signings })

  it('reads the lock once the approval stops working, and says no reserve was funded', async () => {
    for (const fail of [sendError('failed'), sendError('unknown'), new Error('socket hang up')]) {
      const s = await setup()
      s.sending.fail = fail
      const error = await book(s).catch((e: unknown) => e)
      if (!(error instanceof BookingError)) throw new Error('expected a BookingError')
      expect(error.outcome).toBe('failed')
      // It read the lock as of the finalized block, past the approval's expiry.
      expect(s.chain.state.readAt).toContain(toHex(LANDED_IN + 10n))
      const [request] = s.requests
      expect(error.commitment.commitmentId).toBe(request?.request.commitmentId)
      expect(error.commitment.salt).toBe(request?.salt)
      expect(error.commitment.approval.message.commitmentId).toBe(request?.request.commitmentId)
    }
  })

  it('carries every hash sent, and settles a send that failed before signing without reading', async () => {
    const s = await setup()
    s.sending.fail = sendError('failed', 0)
    const error = await book(s).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BookingError)
    expect((error as BookingError).outcome).toBe('failed')
    expect((error as BookingError).hashes).toEqual([id('a hash')])
    expect(s.chain.state.readAt).toEqual([])
  })

  it('returns the commitment when the reserve landed anyway, with the hash that funded it', async () => {
    const s = await setup()
    s.sending.fail = sendError('unknown')
    s.sending.landsAnyway = true
    s.chain.state.landed.add(id('a hash'))
    const result = await book(s)
    if (!result.ok) throw new Error(result.reason)
    expect(result.commitment.reservedIn).toBe(id('a hash'))

    // Landed in a transaction the agent never sent, such as the relay sending what it co-signed.
    const t = await setup()
    t.sending.fail = sendError('failed')
    t.sending.landsAnyway = true
    const other = await book(t)
    if (!other.ok) throw new Error(other.reason)
    expect(other.commitment.reservedIn).toBeNull()
  })

  it("says the outcome is unknown when the chain doesn't pass the approval's expiry in time", async () => {
    const s = await setup()
    s.sending.fail = sendError('unknown')
    s.chain.state.finalTime = NOW
    const error = await book(s).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BookingError)
    expect((error as BookingError).outcome).toBe('unknown')

    // Later the agent reconciles the same booking from the error, without booking again.
    const e = error as BookingError
    s.chain.state.finalTime = START
    expect(await s.agent.reconcile(e.commitment, e.hashes)).toEqual({ outcome: 'failed' })
    s.chain.state.holds = e.commitment.approval.message
    s.chain.state.landed.add(id('a hash'))
    expect(await s.agent.reconcile(e.commitment, e.hashes)).toEqual({
      outcome: 'funded',
      reservedIn: id('a hash'),
    })
    expect(s.calls.filter((c) => c === 'approveReserve')).toHaveLength(1)
  })

  it('never takes a failed read of the lock for an empty one', async () => {
    const s = await setup()
    s.sending.fail = sendError('unknown')
    s.sending.landsAnyway = true
    s.chain.state.readErrors = 3
    const result = await book(s)
    if (!result.ok) throw new Error(result.reason)
    expect(result.commitment.reservedIn).toBeNull()
  })

  it("waits for a finalized block at the approval's expiry, and reads the lock from that one", async () => {
    // Avow's approval in these tests expires 120 seconds after the clock's now.
    const s = await setup()
    s.sending.fail = sendError('failed')
    s.chain.state.finalTime = NOW + 119n
    const early = await book(s).catch((e: unknown) => e)
    expect((early as BookingError).outcome).toBe('unknown')
    s.chain.state.finalTime = NOW + 120n
    const e = early as BookingError
    expect(await s.agent.reconcile(e.commitment, e.hashes)).toEqual({ outcome: 'failed' })
  })

  it("says the outcome is unknown when the latest block doesn't agree the lock is empty", async () => {
    const s = await setup()
    s.sending.fail = sendError('failed')
    s.sending.landsAnyway = true
    s.chain.state.heldBefore = null
    const error = await book(s).catch((e: unknown) => e)
    expect((error as BookingError).outcome).toBe('unknown')
  })

  it("names only the agent's own transaction that succeeded on the lock as the one that funded it", async () => {
    const s = await setup()
    s.sending.fail = new SendError('the send ended unknown', 'unknown', {
      hashes: [id('reverted'), id('funded')],
      signings: 2,
    })
    s.sending.landsAnyway = true
    s.chain.state.reverted.add(id('reverted'))
    s.chain.state.landed.add(id('funded'))
    const result = await book(s)
    if (!result.ok) throw new Error(result.reason)
    expect(result.commitment.reservedIn).toBe(id('funded'))
  })

  it("settles a transaction that landed when the lock doesn't show the reserve under the approval", async () => {
    const s = await setup()
    s.sending.holds = () => null
    const error = await book(s).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BookingError)
    expect((error as BookingError).outcome).toBe('failed')
    expect((error as BookingError).hashes).toEqual([id('the reserve transaction')])

    // A lock holding the commitment under another approval isn't this booking funded.
    const t = await setup()
    t.sending.holds = (a) => ({ ...a, nonce: a.nonce + 1n })
    const other = await book(t).catch((e: unknown) => e)
    expect(other).toBeInstanceOf(BookingError)
    expect((other as BookingError).outcome).toBe('unknown')
  })
})

describe('cancelling and starting', () => {
  it('tells Avow the business cancels, when the mandate permits it', async () => {
    const s = await setup()
    expect(await s.agent.cancel(id('commitment'))).toEqual({ ok: true, cancelledAt: NOW + 60n })
    const reservesOnly = await setup({ mandate: { actions: ['reserve'] } })
    expect(await reservesOnly.agent.cancel(id('commitment'))).toEqual({
      ok: false,
      reason: 'mandate.action_not_permitted',
    })
    expect(reservesOnly.calls).toEqual([])
  })

  it('has Avow timestamp the request, the supplier sign its receipt and Avow record it, in order', async () => {
    const s = await setup()
    const id_ = await booked(s)
    const started = await s.agent.start(id_, s.connection)
    if (!started.ok) throw new Error(started.reason)
    expect(s.calls).toEqual(['requestStart', 'startJob', 'recordStart'])
    expect(started.receipt.message.startRequestHash).toBe(id(`start ${id_}`))
  })

  it("starts only a commitment the lock holds, with the connection's supplier", async () => {
    const s = await setup()
    expect(await s.agent.start(id('commitment'), s.connection)).toEqual({
      ok: false,
      reason: 'chain.reserve_missing',
    })
    const id_ = await booked(s)
    const stranger = privateKeyToAccount(generatePrivateKey())
    const elsewhere = { ...s.connection, profile: { ...s.supplier, signingKey: stranger.address } }
    expect(await s.agent.start(id_, elsewhere)).toEqual({
      ok: false,
      reason: 'chain.supplier_mismatch',
    })
    expect(s.calls).not.toContain('requestStart')
  })

  it("records no receipt that doesn't answer the request or isn't the supplier's", async () => {
    const stranger = privateKeyToAccount(generatePrivateKey())
    type Request = { commitmentId: Hex; startRequestHash: Hex; requestedAt: bigint }
    const cases: [(r: Request, key: typeof stranger) => Promise<Signed<never>>, string][] = [
      [(r) => startReceipt(stranger, r) as never, 'message.signature_invalid'],
      [(r, k) => startReceipt(k, r, { commitmentId: id('another') }) as never, 'message.invalid'],
      [(r, k) => startReceipt(k, r, { startRequestHash: id('other') }) as never, 'message.invalid'],
      [(r, k) => startReceipt(k, r, { startedAt: r.requestedAt - 1n }) as never, 'message.invalid'],
      [(r, k) => startReceipt(k, r, { side: 'supplier' }) as never, 'message.invalid'],
      [(r, k) => startReceipt(k, r, { expiry: NOW }) as never, 'message.expired'],
      [
        (r, k) =>
          startReceipt(k, r, {}, { lock: '0x00000000000000000000000000000000000010c5' }) as never,
        'message.wrong_contract',
      ],
    ]
    for (const [receipt, reason] of cases) {
      const s = await setup()
      const id_ = await booked(s)
      s.calls.length = 0
      s.hooks.receipt = (r) => receipt(r, s.supplierKey) as never
      expect(await s.agent.start(id_, s.connection)).toEqual({ ok: false, reason })
      expect(s.calls).toEqual(['requestStart', 'startJob'])
    }
  })

  it("passes on Avow's refusal of the receipt", async () => {
    const s = await setup()
    s.hooks.startRefusal = 'message.replayed'
    expect(await s.agent.start(await booked(s), s.connection)).toEqual({
      ok: false,
      reason: 'message.replayed',
    })
  })

  it("refuses to start when the mandate doesn't permit it", async () => {
    const s = await setup({ mandate: { actions: ['reserve'] } })
    expect(await s.agent.start(id('commitment'), s.connection)).toEqual({
      ok: false,
      reason: 'mandate.action_not_permitted',
    })
    expect(s.calls).toEqual([])
  })

  it('tells a JavaScript caller whose AvowApi lacks its records what is missing, and reads nothing', async () => {
    const s = await setup()
    const { approveReserve, sponsor, records } = s.avow
    // JavaScript checks no types, so its agent has cancel and start whatever AvowApi it passed.
    const untyped = (avow: object) => createAgent({ ...s.config, avow: avow as typeof s.avow })
    const none = untyped({ approveReserve, sponsor })
    await expect(none.cancel(id('commitment'))).rejects.toThrow(
      "The AvowApi this agent uses has no records, so it can't record a cancellation. httpAvowApi serves them.",
    )
    await expect(none.start(id('commitment'), s.connection)).rejects.toThrow(
      "has no records, so it can't start the job",
    )
    // The three calls loose beside the others, outside the group they belong to.
    const loose = untyped({ approveReserve, sponsor, ...records })
    await expect(loose.cancel(id('commitment'))).rejects.toThrow('has no records')
    const withoutRecord = { cancel: records.cancel, requestStart: records.requestStart }
    // @ts-expect-error An AvowApi serves all three records or none, so TypeScript refuses this.
    const partialApi: AvowApi = { approveReserve, sponsor, records: withoutRecord }
    // A partial group is refused when the agent is made, before any call could need it.
    expect(() => untyped(partialApi)).toThrow(
      "The AvowApi's records lack recordStart. An AvowApi serves all of Avow's record calls or none.",
    )
    expect(s.calls).toEqual([])
    expect(s.chain.state.readAt).toEqual([])
  })

  it("cancels through Avow's hosted API, signed by the agent's own key", async () => {
    const s = await setup()
    const sent: { url: string; authorization: string; body: Uint8Array }[] = []
    const avow = httpAvowApi({
      baseUrl: 'https://api.testnet.avow.finance',
      key: agentRequestKey(s.key),
      domain: D,
      fetch: (async (url: unknown, init: RequestInit = {}) => {
        const request = {
          url: String(url),
          authorization: new Headers(init.headers).get('authorization') ?? '',
          body: init.body as Uint8Array,
        }
        sent.push(request)
        const read = verifyApiRequest({
          audience: 'https://api.testnet.avow.finance',
          chainId: D.chainId,
          method: 'POST',
          path: new URL(request.url).pathname,
          body: request.body,
          authorization: request.authorization,
        })
        if (!read.ok) throw new Error(`the request doesn't verify: ${read.reason}`)
        const timestamp = {
          type: 'Timestamp',
          schemaVersion: '1',
          chainId: D.chainId,
          lock: D.verifyingContract,
          message: { requestHash: read.value.digest, receivedAt: '1800000000' },
          signature: `0x${'ab'.repeat(65)}`,
        }
        return new Response(JSON.stringify({ cancelledAt: '1800000000', timestamp }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch,
    })
    const agent = createAgent({ ...s.config, avow })
    expect(await agent.cancel(id('commitment'))).toEqual({ ok: true, cancelledAt: 1_800_000_000n })
    expect(sent.map((r) => new URL(r.url).pathname)).toEqual([
      `/v1/commitments/${id('commitment')}/cancellations`,
    ])
  })
})

describe('setting up an agent', () => {
  it('refuses a mandate for another key, another account or another chain, and a token it can’t use', async () => {
    const s = await setup()
    const strangerKey = Account.fromSecp256k1(generatePrivateKey(), { access: s.root })
    expect(() => createAgent({ ...s.config, key: strangerKey })).toThrow('another agent key')
    // The same key on another account has the same address, so only the account tells them apart.
    const elsewhere = Account.fromSecp256k1(s.agentKey, {
      access: Account.fromSecp256k1(generatePrivateKey()),
    })
    expect(() => createAgent({ ...s.config, key: elsewhere })).toThrow('another business account')
    expect(() => createAgent({ ...s.config, mandate: { ...s.signedMandate, chainId: 1 } })).toThrow(
      "can't be used on this chain",
    )
    expect(() => createAgent({ ...s.config, token: { ...TOKEN, chainId: 1 } })).toThrow(
      "isn't on the mandate's chain",
    )
    expect(() =>
      createAgent({ ...s.config, token: { ...TOKEN, currency: 'EUR' as never } }),
    ).toThrow('or in its currency')
  })
})

/** A person's approval of one prepared booking, as the business account would sign it. */
function personApproves(
  s: Awaited<ReturnType<typeof setup>>,
  p: PreparedBooking,
  change: Partial<HumanApproval> = {},
): Signed<HumanApproval> {
  const a = p.agreement.message
  return {
    type: 'HumanApproval',
    schemaVersion: MESSAGE_VERSIONS.HumanApproval,
    chainId: D.chainId,
    lock: D.verifyingContract,
    message: {
      mandateHash: s.mHash,
      commitmentId: a.commitmentId,
      termsHash: a.termsHash,
      supplier: p.supplier.businessId,
      payee: p.supplier.payee,
      amount: p.terms.backing.amount,
      nonce: 1n,
      expiry: NOW + 600n,
      ...change,
    },
    signature: `0x${'ab'.repeat(65)}`,
  }
}

/**
 * A booking both sides signed for these terms, as `prepare` would leave it, signed by the
 * supplier's key and the agent's own whatever the mandate says.
 */
async function signedFor(
  s: Awaited<ReturnType<typeof setup>>,
  terms: Terms,
  o: { category?: string } = {},
) {
  const salt = id('a salt')
  const category = o.category ?? 'compute'
  const agreement: TermsAgreement = {
    commitmentId: id('a booking over the cap'),
    termsHash: termsHash(terms, salt),
    category,
    buyerBusinessId: 'biz_buyer',
    supplierBusinessId: 'biz_supplier',
    mandateHash: s.mHash,
    nonce: 1n,
    expiry: NOW + 600n,
  }
  const digest = digestOf(termsAgreementTypedData(agreement, D))
  const prepared: PreparedBooking = {
    supplier: s.supplier,
    category,
    terms,
    salt,
    agreement: {
      type: 'TermsAgreement',
      schemaVersion: MESSAGE_VERSIONS.TermsAgreement,
      chainId: D.chainId,
      lock: D.verifyingContract,
      message: agreement,
      buyerSignature: await s.key.sign({ hash: digest, raw: true }),
      supplierSignature: await s.hooks.signAgreementWith.sign({ hash: digest }),
    },
  }
  return prepared
}

describe('a booking the mandate hands to a person', () => {
  const always = { mandate: { approvalRule: { kind: 'always' as const } } }

  it('is prepared with both signatures and put to nobody else, so a person can read its terms', async () => {
    const s = await setup(always)
    const ready = await s.agent.prepare({
      supplier: s.connection,
      terms: gpuReservationTerms(gpuBooking()),
      category: 'compute',
    })
    if (!ready.ok) throw new Error(ready.reason)
    expect(ready.needsPerson).toBe(true)
    expect(s.calls).toEqual(['signAgreement'])
    const { agreement, terms, salt } = ready.prepared
    expect(agreement.message.termsHash).toBe(termsHash(terms, salt))
    const digest = digestOf(termsAgreementTypedData(agreement.message, D))
    const buyer = await recoverAddress({ hash: digest, signature: agreement.buyerSignature })
    expect(buyer.toLowerCase()).toBe(s.key.accessKeyAddress.toLowerCase())
  })

  it('is funded with the approval of exactly it, which goes to Avow beside the reserve request', async () => {
    const s = await setup(always)
    const ready = await s.agent.prepare({
      supplier: s.connection,
      terms: gpuReservationTerms(gpuBooking()),
      category: 'compute',
    })
    if (!ready.ok) throw new Error(ready.reason)
    expect(await s.agent.commitPrepared(ready.prepared)).toEqual({
      ok: false,
      reason: 'approval.human_required',
    })
    const approval = personApproves(s, ready.prepared)
    const done = await s.agent.commitPrepared(ready.prepared, approval)
    if (!done.ok) throw new Error(done.reason)
    expect(s.calls).toEqual(['signAgreement', 'approveReserve', 'send'])
    expect(s.requests.at(-1)?.humanApproval).toEqual(approval)
    expect(done.commitment.commitmentId).toBe(ready.prepared.agreement.message.commitmentId)
  })

  it('refuses an approval of anything else, or one that lasts over an hour, before Avow is asked', async () => {
    const s = await setup(always)
    const ready = await s.agent.prepare({
      supplier: s.connection,
      terms: gpuReservationTerms(gpuBooking()),
      category: 'compute',
    })
    if (!ready.ok) throw new Error(ready.reason)
    for (const change of [
      { amount: ready.prepared.terms.backing.amount - 1n },
      { termsHash: id('other terms') },
      { mandateHash: id('another mandate') },
      { expiry: NOW + 3_601n },
      { expiry: NOW },
    ]) {
      const approval = personApproves(s, ready.prepared, change)
      expect(await s.agent.commitPrepared(ready.prepared, approval)).toEqual({
        ok: false,
        reason: 'approval.human_invalid',
      })
    }
    expect(s.calls).toEqual(['signAgreement'])
  })

  it("funds a signed quote with the person's approval of exactly it, as a setup's one booking is", async () => {
    const s = await setup(always)
    const quote = await quoteFor(s, { terms: gpuReservationTerms(gpuBooking()) })
    expect(await s.agent.commitToQuote(quote)).toMatchObject({
      ok: false,
      reason: 'approval.human_required',
    })
    const approved = (change: Partial<HumanApproval> = {}) =>
      personApproves(
        s,
        {
          agreement: { message: quote.agreement },
          supplier: quote.supplier,
          terms: quote.terms,
        } as unknown as PreparedBooking,
        change,
      )
    // Swapped terms, another reserve or another mandate are refused before Avow is asked.
    for (const change of [
      { termsHash: id('swapped terms') },
      { amount: 1n },
      { mandateHash: id('a different agent') },
    ]) {
      expect(
        await s.agent.commitToQuote({ ...quote, humanApproval: approved(change) }),
      ).toMatchObject({ ok: false, reason: 'approval.human_invalid', layer: 'sdk' })
    }
    expect(s.calls).toEqual([])
    const approval = approved()
    const done = await s.agent.commitToQuote({ ...quote, humanApproval: approval })
    if (!done.ok) throw new Error(done.reason)
    expect(s.calls).toEqual(['approveReserve', 'send'])
    expect(s.requests.at(-1)?.humanApproval).toEqual(approval)
  })

  it("funds a setup's one booking with the approval its setup bound, sent back unchanged", async () => {
    const s = await setup(always)
    const quote = await quoteFor(s, { terms: gpuReservationTerms(gpuBooking()) })
    const signed = personApproves(s, {
      agreement: { message: quote.agreement },
      supplier: quote.supplier,
      terms: quote.terms,
    } as unknown as PreparedBooking)
    const bound = { ...signed, signature: BOUND_SIGNATURE }
    // A bound approval for other terms is refused before Avow is asked, as a signed one is.
    const swapped = { ...bound, message: { ...bound.message, termsHash: id('swapped terms') } }
    expect(await s.agent.commitToQuote({ ...quote, humanApproval: swapped })).toMatchObject({
      ok: false,
      reason: 'approval.human_invalid',
      layer: 'sdk',
    })
    expect(s.calls).toEqual([])
    const done = await s.agent.commitToQuote({ ...quote, humanApproval: bound })
    if (!done.ok) throw new Error(done.reason)
    // Avow gets exactly the envelope it served, empty signature and all.
    expect(s.requests.at(-1)?.humanApproval).toEqual(bound)
    expect(s.requests.at(-1)?.humanApproval?.signature).toBe('0x')
  })

  // Every limit the mandate check reads before the approval rule, each broken by a booking the
  // supplier and the agent signed and a person approved exactly. The SDK refuses each before
  // anything reaches Avow, so an approval never gets a booking past one.
  const terms = gpuReservationTerms(gpuBooking())
  const overLimit: [ReasonCode, Partial<Mandate>, { category?: string; terms?: Terms }][] = [
    ['mandate.supplier_not_allowed', { suppliers: ['biz_other'] }, {}],
    ['mandate.category_not_allowed', { categories: ['storage'] }, {}],
    [
      'mandate.over_payment_limit',
      { paymentLimits: [{ token: TOKEN.token, amount: dollars(400), period: 86_400n }] },
      {},
    ],
    [
      'mandate.over_commitment_cap',
      {},
      { terms: gpuReservationTerms(gpuBooking({ noShow: dollars(600) })) },
    ],
    ['mandate.ends_before_window', { expiry: START + 60n }, {}],
    ['mandate.action_not_permitted', { actions: ['cancel'] }, {}],
    ['mandate.over_price_limit', { priceCapPerCommitment: termsPrice(terms) - 1n }, {}],
  ]
  for (const [reason, mandate, booking] of overLimit) {
    it(`refuses a booking with ${reason} however exactly a person approved it`, async () => {
      const s = await setup({ mandate: { ...always.mandate, ...mandate } })
      const p = await signedFor(s, booking.terms ?? terms, booking)
      expect(await s.agent.commitPrepared(p, personApproves(s, p))).toEqual({ ok: false, reason })
      expect(s.calls).toEqual([])
      expect(s.sent).toEqual([])
    })
  }

  it('refuses a booking past the limit over a period however exactly a person approved it', async () => {
    // The window already holds all but a micro of the limit, so this booking's price passes it.
    const limit = { amount: termsPrice(terms) * 2n, period: 86_400n }
    const s = await setup({ mandate: { ...always.mandate, pricePeriodLimit: limit } })
    const agent = createAgent({
      ...s.config,
      committedInPeriod: async () => limit.amount - termsPrice(terms) + 1n,
    })
    const p = await signedFor(s, terms)
    expect(await agent.commitPrepared(p, personApproves(s, p))).toEqual({
      ok: false,
      reason: 'mandate.over_price_period_limit',
    })
    expect(s.calls).toEqual([])
    expect(s.sent).toEqual([])
  })

  it('refuses a booking prepared in time once the mandate has ended, approval or not', async () => {
    const s = await setup(always)
    const ready = await s.agent.prepare({ supplier: s.connection, terms, category: 'compute' })
    if (!ready.ok) throw new Error(ready.reason)
    const approval = personApproves(s, ready.prepared)
    s.clock.now = NOW + 86_400n
    expect((await s.agent.commitPrepared(ready.prepared, approval)).ok).toBe(false)
    expect(s.calls).toEqual(['signAgreement'])
    expect(s.sent).toEqual([])
  })
})

describe('a worker booking through the agent that started it', () => {
  type Refusing = {
    at: 'sign' | 'fund'
    reason: 'mandate.over_commitment_cap' | 'slice.revoked'
    sent?: boolean
  }
  async function worker(refusing: Refusing | null = null, blockNumber: bigint | null = LANDED_IN) {
    const s = await setup()
    const asked: string[] = []
    const buyer = {
      async signAgreement({ agreement }: { agreement: TermsAgreement }) {
        asked.push('sign')
        if (refusing?.at === 'sign') return { ok: false as const, reason: refusing.reason }
        const hash = digestOf(termsAgreementTypedData(agreement, D))
        return { ok: true as const, signature: await s.key.sign({ hash, raw: true }) }
      },
      async fund(approval: Signed<Approval>) {
        asked.push('fund')
        if (refusing?.at === 'fund') {
          return { ok: false as const, reason: refusing.reason, sent: refusing.sent ?? false }
        }
        s.chain.state.holds = approval.message
        return { ok: true as const, transactionHash: id('worker reserve'), blockNumber }
      },
    }
    const { key: _key, send: _send, ...rest } = s.config
    const agent = createAgent({
      ...rest,
      key: { address: s.key.address, accessKeyAddress: s.key.accessKeyAddress },
      buyer,
    })
    return { s, agent, asked }
  }
  const booking = (s: Awaited<ReturnType<typeof setup>>) => ({
    supplier: s.connection,
    terms: gpuReservationTerms(gpuBooking()),
    category: 'compute',
  })

  it('signs and funds through its buyer, and never with a key of its own', async () => {
    const { s, agent, asked } = await worker()
    const booked = await agent.book(booking(s))
    expect(booked).toMatchObject({ ok: true, commitment: { reservedIn: id('worker reserve') } })
    expect(asked).toEqual(['sign', 'fund'])
    expect(s.sent).toEqual([])
  })

  it('reads the lock for a reserve the agent funded without saying where it landed', async () => {
    const { s, agent } = await worker(null, null)
    expect(await agent.book(booking(s))).toMatchObject({ ok: true })
  })

  it("answers the agent's refusal of the agreement, with nothing asked of Avow or funded", async () => {
    const { s, agent, asked } = await worker({ at: 'sign', reason: 'mandate.over_commitment_cap' })
    expect(await agent.book(booking(s))).toEqual({
      ok: false,
      reason: 'mandate.over_commitment_cap',
    })
    expect(asked).toEqual(['sign'])
    expect(s.calls).not.toContain('approveReserve')
  })

  it('settles at once a funding the agent refused before sending anything', async () => {
    const { s, agent } = await worker({ at: 'fund', reason: 'slice.revoked' })
    const error = await agent.book(booking(s)).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BookingError)
    expect((error as BookingError).outcome).toBe('failed')
  })
})

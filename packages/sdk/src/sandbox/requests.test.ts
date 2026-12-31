import {
  API_AUTH_SCHEME,
  BOOKING_APPROVAL_WORDS,
  type Mandate,
  NO_SETUP_CEILINGS,
  SANDBOX_PATHS,
  type SetupBooking,
  termsHash,
  termsRows,
  testnetDemoTerms,
  toWire,
} from '@avow-finance/spec'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  askForChange,
  type ChangeRow,
  changeWords,
  hasSettled,
  isUsable,
  MandateChangeRefused,
  mandateChangeAsk,
  namedChange,
  openModeAsk,
  raiseAsk,
  readOwnRequest,
  supplierAsk,
} from './requests.js'

/** A row's new value and its value now, for a row that sets one beside the other. */
const afterOf = (r: ChangeRow) => ('after' in r ? r.after : null)
const beforeOf = (r: ChangeRow) => ('before' in r ? r.before : null)

const current = { capPerCommitment: 250_000_000n, capOpenReserves: 1_000_000_000n } as Mandate
const ID = 'ab'.repeat(16)
const DOMAIN = { chainId: 42431, verifyingContract: `0x${'22'.repeat(20)}` } as const

describe('asking to raise a limit', () => {
  it("starts from the agent's current mandate, with the fixed reason for that limit", () => {
    expect(raiseAsk(current, 'per_commitment', 400_000_000n)).toEqual({
      kind: 'raise_limit',
      terms: { limit: 'per_commitment', from: 250_000_000n, to: 400_000_000n },
      reason: 'over_commitment_limit',
    })
    expect(raiseAsk(current, 'open_reserves', 2_000_000_000n).reason).toBe('reserves_limit_full')
  })

  it('refuses to ask for a limit that holds no more than now', () => {
    expect(() => raiseAsk(current, 'per_commitment', 250_000_000n)).toThrow(RangeError)
    expect(() => raiseAsk(current, 'open_reserves', 1n)).toThrow(RangeError)
  })

  it('asks as the agent, and answers with the link that opens its signing page', async () => {
    const agentKey = Account.fromSecp256k1(generatePrivateKey(), {
      access: Account.fromSecp256k1(generatePrivateKey()).address,
    })
    const ask = raiseAsk(current, 'per_commitment', 400_000_000n)
    const record = {
      id: ID,
      ...ask,
      businessId: 'sandbox-test',
      agentKey: agentKey.accessKeyAddress,
      basis: { mandate: `0x${'33'.repeat(32)}` },
      requestedAt: 1_800_000_000n,
      expiresAt: 1_800_086_400n,
      status: { state: 'waiting' },
    }
    const seen: { path: string; body: unknown; signed: boolean }[] = []
    const send = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      seen.push({
        path: url.pathname,
        body: JSON.parse(
          typeof init?.body === 'string'
            ? init.body
            : new TextDecoder().decode(init?.body as Uint8Array),
        ),
        signed:
          new Headers(init?.headers).get('authorization')?.startsWith(`${API_AUTH_SCHEME} `) ??
          false,
      })
      return Response.json(toWire(record), { status: 201 })
    }) as typeof fetch
    const context = { apiUrl: 'https://api.test', agentKey, domain: DOMAIN, send }
    const asked = await askForChange(context, ask)
    expect(asked.link).toBe(`https://testnet.avow.finance/#sign-${ID}`)
    expect(asked.request.status.state).toBe('waiting')
    expect(seen[0]).toMatchObject({ path: SANDBOX_PATHS.approvalRequests, signed: true })
    expect(seen[0]?.body).toEqual(toWire(ask))
    const read = await readOwnRequest(context, ID)
    expect(seen[1]?.path).toBe(SANDBOX_PATHS.approvalRequest(ID))
    expect(isUsable(read.request)).toBe(false)
    expect(hasSettled(read.request)).toBe(false)
  })
})

describe('asking for a supplier or open mode', () => {
  it('carries the fixed reason for each, and refuses open mode at no cap', () => {
    expect(supplierAsk('sandbox-cd34')).toEqual({
      kind: 'name_supplier',
      terms: { supplier: 'sandbox-cd34' },
      reason: 'new_supplier',
    })
    expect(openModeAsk(500_000_000n).reason).toBe('listed_suppliers')
    expect(() => openModeAsk(0n)).toThrow(RangeError)
  })
})

describe("a request's words", () => {
  const base = {
    id: ID,
    businessId: 'sandbox-test',
    agentKey: `0x${'11'.repeat(20)}`,
    requestedAt: 1_800_000_000n,
    expiresAt: 1_800_086_400n,
    status: { state: 'waiting' },
  } as const

  it('puts each value now beside the value asked for, for every kind', () => {
    expect(
      changeWords({
        ...base,
        kind: 'raise_limit',
        terms: { limit: 'per_commitment', from: 250_000_000n, to: 400_000_000n },
        reason: 'over_commitment_limit',
        basis: { mandate: `0x${'33'.repeat(32)}` },
      }),
    ).toEqual({
      title: 'Raise a limit',
      rows: [{ label: 'Most per commitment', before: '$250', after: '$400' }],
    })
    expect(
      changeWords({
        ...base,
        kind: 'open_mode',
        terms: { cap: 500_000_000n },
        reason: 'listed_suppliers',
        basis: { openCap: 0n, openCapChanges: 0n },
      }).rows,
    ).toEqual([
      { label: 'Most held with listed suppliers at once', before: 'Closed', after: '$500' },
    ])
    expect(
      changeWords({
        ...base,
        kind: 'name_supplier',
        terms: { supplier: 'sandbox-cd34' },
        reason: 'new_supplier',
        basis: {
          mandate: `0x${'33'.repeat(32)}`,
          supplier: `0x${'77'.repeat(20)}`,
          supplierChanges: 0n,
        },
      }).rows,
    ).toEqual([{ label: 'Supplier', before: 'Not named', after: 'sandbox-cd34' }])
  })

  it("quotes an agent's name, and shows each hidden mark in a name held from before as its code point", () => {
    const authority = (label: string) =>
      changeWords({
        ...base,
        kind: 'agent_authority',
        businessId: 'sandbox-ab12',
        terms: { label, signingKey: null },
        reason: 'new_agent',
        basis: { mandate: null },
      }).title
    expect(authority('Research agent')).toBe('Connect "Research agent"')
    expect(authority('Agent \u202etcennoc')).toBe('Connect "Agent [U+202E]tcennoc"')
    expect(authority('Agent "approved"')).toBe('Connect "Agent [U+0022]approved[U+0022]"')
  })

  it('shows one sale a person is asked to approve, whole, and says it changes no limit', () => {
    const sale = {
      ...base,
      businessId: 'biz_supplier',
      kind: 'sale',
      terms: {
        signingKey: `0x${'5e'.repeat(20)}`,
        buyer: 'sandbox-ab12',
        offer: {
          supplier: 'biz_supplier',
          // A service named as a row of the card still reads as a service's name.
          item: { name: 'Total', summary: 'One fine-tuning run on the dataset sent' },
          currency: 'USD',
          unitPrice: 100_000_000n,
          rules: {
            evidence: 'The tuned weights are delivered to the buyer',
            leadTime: 172_800n,
            maxPerBooking: 4,
            dailyCapacity: 5,
            freeCancelWindow: 7_200n,
            lateCancellationBps: 2_000,
            noShowBps: 5_000,
            payment: { route: 'transfer', dueAfterDelivery: 604_800n },
          },
        },
        units: 4,
      },
      reason: 'sale_needs_person',
      basis: { sellerMandate: `0x${'33'.repeat(32)}` },
    } as const
    const words = changeWords(sale)
    expect(words.title).toBe('Approve one sale')
    // Nothing stood before, so each row states one fact and none sets a value beside another.
    expect(words.rows.map((r) => ('value' in r ? [r.label, r.value] : r))).toEqual([
      ['Approves', 'This one sale, once, within 1 day. No limit changes.'],
      ['Sold by the key', `0x${'5e'.repeat(20)}`],
      ['Buyer', 'sandbox-ab12'],
      ['Sold by', 'biz_supplier'],
      ['Sells', '4 of the service "Total"'],
      ['Described as', '"One fine-tuning run on the dataset sent"'],
      ['Price for each', '$100 USD'],
      ['Total', '$400 USD'],
      ['Counts as delivered when', '"The tuned weights are delivered to the buyer"'],
      ['Delivered within', '2 days'],
      ['Buyer cancels at no charge for', '2 hours'],
      ['Late-cancellation charge', '20%'],
      ['No-show charge', '50%'],
      ['Paid', 'By transfer, within 7 days of delivery'],
    ])
    const due = { ...sale.terms.offer.rules, payment: { route: 'transfer', dueAfterDelivery: 0n } }
    const atDelivery = changeWords({
      ...sale,
      terms: { ...sale.terms, offer: { ...sale.terms.offer, rules: due } },
    } as never)
    expect(atDelivery.rows.at(-1)).toEqual({ label: 'Paid', value: 'By transfer, at delivery' })
    // A sale can be made while its request is approved. A change waits until it's active.
    const at = base.requestedAt
    expect(isUsable({ ...sale, status: { state: 'approved', at } })).toBe(true)
    expect(isUsable({ ...sale, status: { state: 'active', at, transaction: null } })).toBe(false)
  })

  it('shows one booking a person is asked to approve from its terms, and says it changes no limit', () => {
    const terms = testnetDemoTerms(1_800_000_000n, `0x${'a4'.repeat(20)}`)
    const salt = `0x${'55'.repeat(32)}` as const
    const booking = {
      ...base,
      kind: 'booking',
      terms: {
        supplier: 'biz_supplier',
        payee: `0x${'be'.repeat(20)}`,
        category: 'compute',
        commitmentId: `0x${'c1'.repeat(32)}`,
        salt,
        terms,
        termsHash: termsHash(terms, salt),
        reserve: terms.backing.amount,
        agreementExpiry: base.requestedAt + 3_600n,
      },
      reason: 'booking_needs_person',
      basis: { mandate: `0x${'33'.repeat(32)}` },
      humanApproval: null,
    } as const
    const words = changeWords(booking)
    expect(words.title).toBe('Approve one booking')
    expect(words.rows[0]).toEqual({ label: 'Approves', value: BOOKING_APPROVAL_WORDS })
    expect(words.rows.slice(1)).toEqual(
      termsRows(terms, 'UTC', { supplier: 'biz_supplier', now: base.requestedAt }),
    )
    // A booking can be funded while its request is approved, and an active one was funded.
    const at = base.requestedAt
    expect(isUsable({ ...booking, status: { state: 'approved', at } } as never)).toBe(true)
    expect(isUsable({ ...booking, status: { state: 'active', at, transaction: null } })).toBe(false)
  })

  it("shows every limit a seller's mandate would set, and what on testnet is self-declared or simulated", () => {
    const terms = {
      signingKey: `0x${'5e'.repeat(20)}`,
      currency: 'USD',
      limits: [
        {
          category: 'compute-job',
          item: 'fine-tuning',
          minUnitPrice: 100_000_000n,
          maxUnitsPerOrder: 1,
          maxUnitsPerDay: 3,
        },
        {
          category: 'service',
          item: null,
          minUnitPrice: 40_000_000n,
          maxUnitsPerOrder: 4,
          maxUnitsPerDay: 10,
        },
        {
          category: 'service',
          item: 'Bulk eval',
          minUnitPrice: 0n,
          maxUnitsPerOrder: 8,
          maxUnitsPerDay: 20,
        },
      ],
      maxOrderValue: 500_000_000n,
      maxOutstanding: 2_000_000_000n,
      maxDeliveryHorizon: 604_800n,
      minLateCancellationBps: 2000,
      minNoShowBps: 5000,
      maxFreeCancelWindow: 5_400n,
      buyers: [],
      excludedBuyers: ['sandbox-blocked'],
      excludedCountries: ['IR', 'KP'],
      requiresBusinessCheck: true,
      negotiable: [],
      approvalRule: { kind: 'above', amount: 300_000_000n },
      expiry: 1_802_592_000n,
    } as const
    const asked = {
      ...base,
      kind: 'seller_mandate',
      terms,
      reason: 'new_seller',
      basis: { sellerMandate: null },
    } as const
    const words = changeWords(asked)
    expect(words.title).toBe('Let the agent sell')
    expect(words.rows.map((r) => [r.label, afterOf(r)])).toEqual([
      ['Signing key', `0x${'5e'.repeat(20)}`],
      // An agent names what it sells, so each name shows in quotes after a label the card wrote.
      ['The job "fine-tuning"', 'From $100 a job, up to 3 a day'],
      ['Any other service', 'From $40 a unit, up to 4 an order and 10 a day'],
      ['The service "Bulk eval"', 'Any price a unit, up to 8 an order and 20 a day'],
      ['Sells in', 'USD'],
      ['Most for one order', '$500'],
      ['Most promised and not yet delivered', '$2,000'],
      ['Longest until delivery', '7 days'],
      ['Lowest late-cancellation charge', '20%'],
      ['Lowest no-show charge', '50%'],
      ['Longest free cancellation for a service', '90 minutes'],
      [
        'Buyers',
        "Any business except sandbox-blocked, with a self-declared country other than IR, KP, that passed Avow's simulated business check",
      ],
      ['Terms it may bargain over', 'None'],
      ['A person decides', 'Sales over $300'],
      ['Ends', '2027-02-14T08:00:00.000Z'],
    ])
    expect(new Set(words.rows.map(beforeOf))).toEqual(new Set(['Not set']))
    const replacing = changeWords({
      ...asked,
      reason: 'seller_limits',
      basis: { sellerMandate: `0x${'33'.repeat(32)}` },
    })
    expect(replacing.title).toBe('Change what the agent may sell')
    expect(replacing.rows.map(beforeOf)[0]).toBe('Set by the mandate this replaces')

    // Every other way the terms can read, with amounts written exactly however large they are.
    const after = (change: object) =>
      Object.fromEntries(
        changeWords({ ...asked, terms: { ...terms, ...change } }).rows.map((r) => [
          r.label,
          afterOf(r),
        ]),
      )
    const big = 10n ** 22n + 1n
    const other = after({
      limits: [
        { ...terms.limits[0], item: null },
        { ...terms.limits[2], item: 'Most for one order' },
      ],
      maxOrderValue: big,
      maxOutstanding: big,
      maxFreeCancelWindow: 0n,
      buyers: ['biz_a', 'biz_b'],
      excludedBuyers: [],
      excludedCountries: [],
      requiresBusinessCheck: false,
      approvalRule: { kind: 'above', amount: big - 1n },
      expiry: 253_402_300_799n,
    })
    expect(other['Any other job']).toBe('From $100 a job, up to 3 a day')
    // A service named as a row of the card is still read as a service's name.
    expect(other['The service "Most for one order"']).toBeDefined()
    expect(other['Most for one order']).toBe('$10,000,000,000,000,000.000001')
    expect(other['A person decides']).toBe('Sales over $10,000,000,000,000,000')
    expect(other['Longest free cancellation for a service']).toBe('None')
    expect(other.Buyers).toBe('Only biz_a, biz_b')
    const anyone = { buyers: [], excludedBuyers: [], excludedCountries: [] }
    expect(after({ ...anyone, requiresBusinessCheck: true }).Buyers).toBe(
      "Any business that passed Avow's simulated business check",
    )
    expect(after({ ...anyone, buyers: ['biz_a'], requiresBusinessCheck: true }).Buyers).toBe(
      "Only biz_a, that passed Avow's simulated business check",
    )
    expect(
      after({ ...anyone, excludedCountries: ['KP'], requiresBusinessCheck: true }).Buyers,
    ).toBe(
      "Any business, with a self-declared country other than KP, that passed Avow's simulated business check",
    )
    expect(after({ ...anyone, requiresBusinessCheck: false }).Buyers).toBe('Any business')
    expect(other.Ends).toBe('9999-12-31T23:59:59.000Z')
    expect(after({ approvalRule: { kind: 'always' } })['A person decides']).toBe('Every sale')
    expect(after({ approvalRule: { kind: 'never' } })['A person decides']).toBe('No sale')
  })
})

describe('asking for several changes to a mandate at once', () => {
  const held = {
    suppliers: ['sandbox-gpu'],
    categories: ['compute'],
    capPerCommitment: 10_000_000n,
    capOpenReserves: 30_000_000n,
    expiry: 1_900_000_000n,
    actions: ['reserve'],
    approvalRule: { kind: 'never' },
    paymentLimits: [
      { token: '0x20c0000000000000000000000000000000000001', amount: 1n, period: 1n },
    ],
  } as unknown as Mandate
  const at = { now: 1_800_000_000n, ceilings: NO_SETUP_CEILINGS }
  const reasons = {
    suppliers: 'The task moves to the test sellers',
    categories: 'It orders test services as well',
    capPerCommitment: 'One order costs about $20',
  }

  it('reads each value it replaces from the mandate held now, with a reason for each change', () => {
    const ask = mandateChangeAsk(
      held,
      {
        suppliers: { add: ['sandbox-aa', 'sandbox-gpu'], remove: [] },
        categories: ['compute', 'service'],
        capPerCommitment: 20_000_000n,
        capOpenReserves: 30_000_000n,
        reasons: { ...reasons, capOpenReserves: 'Unchanged, so left out' },
      },
      at,
    )
    expect(ask.kind).toBe('mandate_change')
    expect(ask.reason).toBe('other_limits')
    // A supplier already named and a limit that already stands are left out, with their reasons.
    expect(ask.terms).toEqual({
      suppliers: { add: ['sandbox-aa'], remove: [] },
      categories: { from: ['compute'], to: ['compute', 'service'] },
      capPerCommitment: { from: 10_000_000n, to: 20_000_000n },
      reasons,
    })
  })

  it('refuses before sending a change that can not apply or misses a reason', () => {
    const now = at
    expect(() =>
      mandateChangeAsk(
        held,
        { capPerCommitment: 40_000_000n, reasons: { capPerCommitment: 'x' } },
        now,
      ),
    ).toThrow('more for one commitment than at once')
    expect(() =>
      mandateChangeAsk(
        held,
        { suppliers: { add: [], remove: ['sandbox-zz'] }, reasons: { suppliers: 'x' } },
        now,
      ),
    ).toThrow('does not name')
    expect(() =>
      mandateChangeAsk(held, { capOpenReserves: 50_000_000n, reasons: {} }, now),
    ).toThrow(RangeError)
    expect(() =>
      mandateChangeAsk(held, { capOpenReserves: 30_000_000n, reasons: {} }, now),
    ).toThrow('changes something')
  })

  it('refuses before sending a change that widens a limit past the setup ceilings, naming the ceiling', () => {
    const ceilings = {
      ...NO_SETUP_CEILINGS,
      capPerCommitment: 3_000_000_000n,
      capOpenReserves: 10_000_000_000n,
      lifetime: 90n * 86_400n,
    }
    const big = { ...held, capOpenReserves: 20_000_000_000n } as Mandate
    const asked = (c: Parameters<typeof mandateChangeAsk>[1]) => () =>
      mandateChangeAsk(big, c, { now: at.now, ceilings })
    expect(
      asked({ capPerCommitment: 3_000_000_000n, reasons: { capPerCommitment: 'Bigger orders' } }),
    ).not.toThrow()
    expect(
      asked({ capPerCommitment: 3_000_000_001n, reasons: { capPerCommitment: 'Bigger orders' } }),
    ).toThrow(MandateChangeRefused)
    expect(() =>
      mandateChangeAsk(
        held,
        { capOpenReserves: 10_000_000_001n, reasons: { capOpenReserves: 'More at once' } },
        { now: at.now, ceilings },
      ),
    ).toThrow('above the $10,000 a change may allow here')
    // Narrowing a limit the console signed above a ceiling is always allowed, as is moving a long
    // end earlier while it's still past the ceiling.
    expect(
      asked({ capOpenReserves: 15_000_000_000n, reasons: { capOpenReserves: 'Less at once' } }),
    ).not.toThrow()
    expect(
      asked({ expiry: at.now + 100n * 86_400n, reasons: { expiry: 'Ends sooner' } }),
    ).not.toThrow()
    expect(
      asked({ capOpenReserves: 25_000_000_000n, reasons: { capOpenReserves: 'More at once' } }),
    ).toThrow(MandateChangeRefused)
    const refusal = (() => {
      try {
        asked({ capPerCommitment: 3_000_000_001n, reasons: { capPerCommitment: 'x' } })()
        return null
      } catch (e) {
        return e
      }
    })()
    expect(refusal).toMatchObject({ reason: 'mandate_change.over_ceiling' })
  })

  it('sets, moves and drops the price it asks above, naming who holds it', () => {
    const rows = (current: Mandate, approvalAbovePrice: bigint | null) => {
      const reasons = { approvalAbovePrice: 'You asked for it' }
      const ask = mandateChangeAsk(current, { approvalAbovePrice, reasons }, at)
      return changeWords({ kind: 'mandate_change', terms: ask.terms } as never).rows[0]
    }
    const label = 'Asks you before a booking'
    const above = (usd: string) => `Price or reserve above ${usd}, held by the SDK and Avow`
    const asking = {
      ...held,
      approvalAbovePrice: 400_000_000n,
      approvalRule: { kind: 'above', amount: 400_000_000n },
    } as Mandate
    expect(rows(held, 400_000_000n)).toEqual({ label, before: 'Never', after: above('$400') })
    expect(rows(asking, 250_000_000n)).toEqual({
      label,
      before: above('$400'),
      after: above('$250'),
    })
    expect(rows(asking, null)).toEqual({ label, before: above('$400'), after: 'Never' })
  })

  it('expands all test sellers from the sandbox list, and refuses where it lists none', () => {
    const sellers = {
      listed: true as const,
      sellers: [{ businessId: 'sandbox-aa' }, { businessId: 'sandbox-bb' }] as never[],
    }
    const change = {
      suppliers: { add: 'test_sellers' as const, remove: [] },
      reasons: { suppliers: 'x' },
    }
    expect(namedChange(change, sellers).suppliers?.add).toEqual(['sandbox-aa', 'sandbox-bb'])
    expect(() => namedChange(change, { listed: false })).toThrow('no test sellers')
    expect(namedChange({ capOpenReserves: 1n, reasons: {} }, null)).toEqual({
      capOpenReserves: 1n,
      reasons: {},
    })
  })

  it('shows each change beside the value it replaces, and the agent’s reason in quotes', () => {
    const ask = mandateChangeAsk(
      held,
      {
        categories: ['compute', 'service'],
        capPerCommitment: 20_000_000n,
        reasons: { categories: 'Services too', capPerCommitment: 'Bigger orders' },
      },
      at,
    )
    const words = changeWords({ kind: 'mandate_change', terms: ask.terms } as never)
    expect(words.title).toBe("Change the agent's mandate")
    expect(words.rows).toEqual([
      { label: 'Commits to', before: 'compute', after: 'compute, service' },
      { label: "The agent's reason", value: '"Services too"' },
      { label: 'Most per commitment', before: '$10', after: '$20' },
      { label: "The agent's reason", value: '"Bigger orders"' },
    ])
  })
})

describe('the card of a setup', () => {
  const setup = (business: { legalName?: string; country?: string }, booking?: SetupBooking) =>
    changeWords({
      id: ID,
      kind: 'setup',
      businessId: null,
      agentKey: `0x${'11'.repeat(20)}`,
      terms: {
        business,
        ...(booking ? { booking } : {}),
        label: 'Research agent',
        chainId: 42431,
        buyer: {
          suppliers: ['sandbox-gpu'],
          capPerCommitment: 50_000_000n,
          capOpenReserves: 50_000_000n,
          pricePeriodLimit: null,
          expiry: 1_800_000_000n,
        },
        seller: null,
        reasons: {
          buyer: {
            suppliers: 'It books GPUs',
            capPerCommitment: 'One run',
            capOpenReserves: 'One run at once',
            expiry: 'The project ends then',
          },
          seller: null,
        },
      },
      reason: 'new_business',
      basis: { mandate: null },
      requestedAt: 1_790_000_000n,
      expiresAt: 1_790_001_800n,
      status: { state: 'waiting' },
    })

  it('shows the name and country the person gave', () => {
    const words = setup({ legalName: 'Zushi Labs', country: 'JP' })
    expect(words.title).toBe('Set up "Zushi Labs"')
    expect(words.rows.slice(0, 2)).toEqual([
      { label: "Business's name", value: '"Zushi Labs"' },
      { label: 'Country', value: 'JP' },
    ])
  })

  it("never shows a name or country the person didn't give as theirs", () => {
    // Only the name differs, so the booking's own terms aren't read here.
    const words = setup({}, {} as SetupBooking)
    expect(words.title).toBe('Set up "Test business ABAB"')
    expect(words.rows.slice(0, 2)).toEqual([
      {
        label: "Business's name",
        value: 'Not given, so the setup page offers "Test business ABAB"',
      },
      { label: 'Country', value: 'Not given, so the setup page reads it from the browser' },
    ])
  })

  it('names no business for a setup with no booking, whose person chooses the name on its page', () => {
    const words = setup({})
    expect(words.title).toBe('Set up a new business')
    expect(words.rows[0]).toEqual({
      label: "Business's name",
      value: "Not given, so it's chosen on the setup page",
    })
    expect(JSON.stringify(words)).not.toContain('Test business')
  })
})

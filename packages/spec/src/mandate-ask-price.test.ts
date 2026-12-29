import { hashTypedData } from 'viem'
import { describe, expect, it } from 'vitest'
import { fromAp2IntentMandate, toAp2IntentMandate } from './ap2.js'
import { buyerApprovalWords } from './approval-rule.js'
import { dollars } from './demo.js'
import {
  MANDATE_ASK_PRICE_TYPES,
  MANDATE_TYPES,
  mandateHash,
  mandateTypedData,
  mandateVersion,
} from './eip712.js'
import {
  asksAbovePrice,
  checkMandate,
  type MandateCheckInput,
  neverAsksProblem,
  validateMandate,
} from './mandate.js'
import {
  applyMandateChange,
  mandateChangeCeilingProblem,
  mandateChangeProblem,
  mandateChangeTermsJson,
} from './mandate-change.js'
import { parseMandateProof } from './mandate-proof.js'
import {
  agentReadsAskPrice,
  MANDATE_VERSIONS_SAID,
  mandateVersionsSaid,
} from './mandate-reading.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import { type ServiceOfferVersion, serviceOfferTerms } from './service.js'
import { mandateCarriesSetupBuyer } from './setup-approval.js'
import { parseSetupChoices } from './setup-budget.js'
import type { SetupBuyer } from './setup-proposal.js'
import {
  NO_SETUP_CEILINGS,
  type SetupTerms,
  setupApprovedHash,
  setupApprovedProblem,
  setupTermsJson,
  setupTermsProblem,
} from './setup-request.js'
import { sliceAsMandate } from './slice.js'
import {
  ARBITER,
  CHAIN_ID,
  DOMAIN,
  demoMandate,
  demoRequest,
  demoSlice,
  id,
  LOCK,
  NOW,
  newKey,
  PAYEE,
  TOKEN,
} from './test-helpers.js'
import type { Mandate } from './types.js'
import { MANDATE_ASK_PRICE_VERSION } from './version.js'
import { mandateJson, toWire } from './wire.js'

const DAY = 86_400n
const HOUR = 3_600n
const WEEK = 7n * DAY
const ZERO = `0x${'00'.repeat(32)}` as const
const agent = newKey()
const account = newKey()

/**
 * The rules a person approves as "ask me above $400, $1,200 in any 7 days", with room in every held
 * limit for a seller that holds the whole price.
 */
const rules: Mandate = {
  ...demoMandate(account.address, agent.address),
  capPerCommitment: dollars(1200),
  capOpenReserves: dollars(3000),
  categories: ['service'],
  approvalRule: { kind: 'above', amount: dollars(400) },
  pricePeriodLimit: { amount: dollars(1200), period: WEEK },
  approvalAbovePrice: dollars(400),
}
const { approvalAbovePrice: _ask, ...unasked } = rules
const quiet: Mandate = { ...unasked, approvalRule: { kind: 'never' } }

/** One unit at `price`, whose seller holds `heldBps` of it. */
const booking = (price: bigint, heldBps = 10_000) => {
  const offer: ServiceOfferVersion = {
    supplier: 'biz_supplier',
    item: { name: 'Eval run', summary: 'One run of an eval suite' },
    currency: 'USD',
    unitPrice: price,
    rules: {
      evidence: 'The report is delivered as a file',
      leadTime: 24n * HOUR,
      maxPerBooking: 10,
      dailyCapacity: 20,
      freeCancelWindow: 2n * HOUR,
      lateCancellationBps: 0,
      noShowBps: heldBps,
      payment: { route: 'transfer', dueAfterDelivery: DAY },
    },
  }
  return serviceOfferTerms(offer, 1, NOW, { arbiter: ARBITER, day90SupplierShareBps: 5_000 })
}

const check = (
  mandate: Mandate,
  terms: ReturnType<typeof booking>,
  committedInPeriod: MandateCheckInput['committedInPeriod'] = 0n,
) =>
  checkMandate({
    mandate,
    request: {
      commitmentId: id('ask above a price'),
      agentKey: agent.address,
      supplier: 'biz_supplier',
      payee: PAYEE,
      category: 'service',
      terms,
    },
    token: TOKEN,
    openReserves: 0n,
    committedInPeriod,
    sameItem: 'not_read',
    beganAsBudget: false,
    revoked: false,
    now: NOW,
    profile: TESTNET_DEMO_PROFILE,
  }).reason

const APPROVED = 'approved'
const ASKS = 'approval.human_required'

const envelope = (message: Mandate, version = mandateVersion(message)) =>
  JSON.parse(
    JSON.stringify(
      toWire({
        type: 'Mandate',
        schemaVersion: version,
        chainId: CHAIN_ID,
        lock: LOCK,
        message,
        signature: `0x${'11'.repeat(65)}`,
      }),
    ),
  )
const expected = { chainId: CHAIN_ID, lock: LOCK }

describe('a mandate that asks above a price', () => {
  it('signs at version 5, with a zero for each limit it leaves out', () => {
    expect(mandateVersion(rules)).toBe(MANDATE_ASK_PRICE_VERSION)
    expect(MANDATE_ASK_PRICE_VERSION).toBe('5')
    expect(MANDATE_ASK_PRICE_TYPES.Mandate).toEqual([
      ...MANDATE_TYPES.Mandate,
      { name: 'priceCapPerCommitment', type: 'uint256' },
      { name: 'pricePeriodLimit', type: 'PricePeriodLimit' },
      { name: 'approvalAbovePrice', type: 'uint256' },
      { name: 'replaces', type: 'bytes32' },
    ])
    const { pricePeriodLimit: _period, ...alone } = rules
    expect(mandateTypedData(alone, DOMAIN).message).toMatchObject({
      priceCapPerCommitment: 0n,
      pricePeriodLimit: { amount: 0n, period: 0n },
      approvalAbovePrice: dollars(400),
      replaces: ZERO,
    })
  })

  it('leaves a mandate without the rule on its version, typed data and hash', () => {
    const { pricePeriodLimit: _period, ...plain } = quiet
    const versions = [
      [plain, '1'],
      [{ ...plain, replaces: id('first') }, '2'],
      [{ ...plain, priceCapPerCommitment: dollars(500) }, '3'],
      [quiet, '4'],
    ] as const
    for (const [m, version] of versions) {
      expect(mandateVersion(m)).toBe(version)
      const data = mandateTypedData(m, DOMAIN)
      expect(data.domain.version).toBe(version)
      expect(data.message).not.toHaveProperty('approvalAbovePrice')
    }
  })

  it('hashes apart for each value, and keeps its hash', () => {
    const golden: Mandate = {
      mandateId: `0x${'0a'.repeat(32)}`,
      businessId: 'biz_golden',
      agentId: 'agent-golden',
      account: '0x00000000000000000000000000000000000000a1',
      agentKey: '0x00000000000000000000000000000000000000b2',
      actions: ['reserve', 'start', 'cancel'],
      currency: 'USD',
      capPerCommitment: 1_200_000_000n,
      capOpenReserves: 3_000_000_000n,
      pricePeriodLimit: { amount: 1_200_000_000n, period: WEEK },
      suppliers: ['biz_supplier'],
      categories: ['service'],
      paymentLimits: [
        {
          token: '0x20C0000000000000000000000000000000000001',
          amount: 1_200_000_000n,
          period: 86_400n,
        },
      ],
      approvalRule: { kind: 'never' },
      approvalAbovePrice: 400_000_000n,
      expiry: 1_900_000_000n,
      nonce: 1n,
    }
    expect(mandateHash(golden, DOMAIN)).toBe(
      '0x78ac912814ffeafcc279d55f4e67904387f21d0c646dbf27745f9c22da48c5e0',
    )
    // The same digest from the raw table, so the hash is the one any EIP-712 signer gives.
    const td = mandateTypedData(golden, DOMAIN)
    expect(
      hashTypedData({
        domain: td.domain,
        types: MANDATE_ASK_PRICE_TYPES,
        primaryType: 'Mandate',
        message: td.message as never,
      }),
    ).toBe(mandateHash(golden, DOMAIN))
    const others: Mandate[] = [
      golden,
      { ...golden, approvalAbovePrice: 400_000_001n },
      { ...golden, priceCapPerCommitment: 500_000_000n },
      { ...golden, replaces: `0x${'0b'.repeat(32)}` },
    ]
    expect(new Set(others.map((m) => mandateHash(m, DOMAIN))).size).toBe(others.length)
  })

  it('refuses to sign a zero that would read as a limit left out', () => {
    for (const zero of [
      { approvalAbovePrice: 0n },
      { priceCapPerCommitment: 0n },
      { pricePeriodLimit: { amount: 0n, period: WEEK } },
      { pricePeriodLimit: { amount: dollars(1), period: 0n } },
    ]) {
      expect(() => mandateTypedData({ ...rules, ...zero }, DOMAIN)).toThrow(RangeError)
    }
  })

  it('reads at version 5 and no other, so no older version carries the rule unread', () => {
    const read = parseMandateProof(envelope(rules), expected)
    expect(read.ok && read.value.message.approvalAbovePrice).toBe(dollars(400))
    for (const version of ['1', '2', '3', '4']) {
      expect(parseMandateProof(envelope(rules, version), expected).ok, version).toBe(false)
    }
    expect(parseMandateProof(envelope(quiet, '5'), expected).ok).toBe(false)
  })

  it('is malformed at zero, and with no rule on the reserve at the same amount or less', () => {
    expect(validateMandate(rules)).toBeNull()
    expect(validateMandate({ ...rules, approvalAbovePrice: 0n })).toBe('mandate.invalid')
    const beside = (approvalRule: Mandate['approvalRule']) =>
      validateMandate({ ...rules, approvalRule })
    expect(beside({ kind: 'above', amount: dollars(80) })).toBeNull()
    expect(beside({ kind: 'above', amount: dollars(400) + 1n })).toBe('mandate.invalid')
    expect(beside({ kind: 'never' })).toBe('mandate.invalid')
    expect(beside({ kind: 'always' })).toBe('mandate.invalid')
    // Without the price, every rule stands as it did.
    expect(validateMandate(quiet)).toBeNull()
    expect(mandateJson.safeParse(toWire({ ...rules, approvalAbovePrice: 0n })).success).toBe(false)
  })

  it('goes through AP2 and back', () => {
    const pair = toAp2IntentMandate(rules, 'Eval runs')
    if (!pair.ok) throw new Error(pair.reason)
    const back = fromAp2IntentMandate(JSON.parse(JSON.stringify(pair.value)))
    expect(back.ok && back.value.approvalAbovePrice).toBe(dollars(400))
  })

  it('says which figure it asks above', () => {
    expect(buyerApprovalWords({ kind: 'above', amount: dollars(400) }, dollars(400))).toBe(
      'Price or reserve above $400',
    )
    expect(buyerApprovalWords({ kind: 'above', amount: dollars(80) }, dollars(400))).toBe(
      'Reserve above $80 or price above $400',
    )
  })
})

describe('$400 a booking and $1,200 in any 7 days', () => {
  it('books alone at exactly $400 and asks one micro above, whatever the seller holds', () => {
    for (const held of [2_000, 10_000]) {
      expect(check(rules, booking(dollars(400), held))).toBe(APPROVED)
      expect(check(rules, booking(dollars(400) + 1n, held))).toBe(ASKS)
    }
    expect(asksAbovePrice(quiet, booking(dollars(5000)))).toBe(false)
  })

  it('asks up to the 7 days and refuses past it, so an approval never lifts it', () => {
    expect(check(rules, booking(dollars(1200)))).toBe(ASKS)
    expect(check(rules, booking(dollars(1200) + 1n, 2_000))).toBe('mandate.over_price_period_limit')
    // What a person approved counts like any other booking, so the week's room is one figure.
    expect(check(rules, booking(dollars(500)), dollars(700))).toBe(ASKS)
    expect(check(rules, booking(dollars(500)), dollars(700) + 1n)).toBe(
      'mandate.over_price_period_limit',
    )
  })

  it('is never asked past a held limit, so $400 as the most held stops a seller that holds it all', () => {
    const tight = { ...rules, capPerCommitment: dollars(400) }
    expect(check(tight, booking(dollars(500)))).toBe('mandate.over_commitment_cap')
    expect(check(tight, booking(dollars(500), 2_000))).toBe(ASKS)
  })

  it('is never asked when $400 is signed as the most for one booking', () => {
    const capped = { ...rules, priceCapPerCommitment: dollars(400) }
    expect(check(capped, booking(dollars(500)))).toBe('mandate.over_price_limit')
  })

  it('asks about a small price that holds more than $400, which the seller could charge', () => {
    // The demo's GPU booking is priced at $12 and reserves $500.
    const request = demoRequest(agent.address)
    const decide = (mandate: Mandate) =>
      checkMandate({
        mandate: { ...mandate, categories: ['compute'] },
        request,
        token: TOKEN,
        openReserves: 0n,
        committedInPeriod: 0n,
        sameItem: 'not_read',
        beganAsBudget: false,
        revoked: false,
        now: NOW,
        profile: TESTNET_DEMO_PROFILE,
      }).reason
    expect(decide(rules)).toBe(ASKS)
    // The price alone would let it through, so a mandate with no rule on the reserve doesn't stand.
    expect(asksAbovePrice(rules, request.terms)).toBe(false)
    expect(decide({ ...rules, approvalRule: { kind: 'never' } })).toBe('mandate.invalid')
  })

  it('lets two halves of a booking through alone, held together only by the 7 days', () => {
    const half = booking(dollars(250))
    expect(check(rules, half)).toBe(APPROVED)
    expect(check(rules, half, dollars(250))).toBe(APPROVED)
    expect(check(rules, half, dollars(1000))).toBe('mandate.over_price_period_limit')
  })

  it('asks when either the reserve or the price is above its own amount', () => {
    const either: Mandate = { ...rules, approvalRule: { kind: 'above', amount: dollars(80) } }
    expect(check(either, booking(dollars(100)))).toBe(ASKS)
    expect(check(either, booking(dollars(500), 1_000))).toBe(ASKS)
    expect(check(either, booking(dollars(400), 2_000))).toBe(APPROVED)
  })

  it('stays on the mandate and off a slice, which has no such rule of its own', () => {
    const slice = demoSlice(rules, mandateHash(rules, DOMAIN), newKey().address)
    expect(sliceAsMandate(rules, slice)).not.toHaveProperty('approvalAbovePrice')
  })
})

describe('a setup that asks above a price', () => {
  const buyer: SetupBuyer = {
    suppliers: ['biz-supplier'],
    categories: ['service'],
    capPerCommitment: dollars(1200),
    capOpenReserves: dollars(3000),
    pricePeriodLimit: { amount: dollars(1200), period: WEEK },
    approvalAbovePrice: dollars(400),
    expiry: NOW + 30n * DAY,
  }
  const ceilings = {
    ...NO_SETUP_CEILINGS,
    capPerCommitment: dollars(3000),
    capOpenReserves: dollars(10_000),
    dailyLimit: dollars(5000),
  }
  const c = { agentKey: agent.address, now: NOW, ceilings }
  const problem = (b: Partial<SetupBuyer>) =>
    setupTermsProblem({ buyer: { ...buyer, ...b }, seller: null }, c)
  const reads = ['1', '2', '3', '4', '5']
  const mandate: Mandate = {
    ...rules,
    suppliers: buyer.suppliers,
    expiry: buyer.expiry,
  }

  it('fits the ceilings, and has none of its own', () => {
    expect(problem({})).toBeNull()
    expect(problem({ pricePeriodLimit: null, approvalAbovePrice: dollars(50_000) })).toBeNull()
  })

  it('is refused where it could never ask, in words a page can show', () => {
    for (const amount of [dollars(400), dollars(300)]) {
      const words = `$${amount / 1_000_000n}`
      expect(problem({ pricePeriodLimit: { amount, period: WEEK } })).toEqual({
        code: 'setup.terms_invalid',
        detail: `Your agent can only spend ${words} in any 7 days, so it could never ask you about a booking above $400. Raise the most in any 7 days, or ask about smaller bookings`,
      })
    }
    expect(problem({ priceLimit: dollars(400) })?.detail).toBe(
      'Your agent can only spend $400 on one booking, so it could never ask you about a booking above $400. Raise the most for one booking, or ask about smaller bookings',
    )
    expect(problem({ priceLimit: dollars(401) })).toBeNull()
    expect(problem({ approvalAbovePrice: 0n })?.code).toBe('setup.terms_invalid')
    expect(neverAsksProblem({ pricePeriodLimit: null })).toBeNull()
  })

  it('needs a reason exactly when proposed, and hashes as before when left out', () => {
    const { approvalAbovePrice: _none, ...before } = buyer
    const why = {
      suppliers: 'a',
      categories: 'b',
      capPerCommitment: 'c',
      capOpenReserves: 'd',
      pricePeriodLimit: 'e',
      expiry: 'f',
    }
    const terms = (b: SetupBuyer, reasons: object) =>
      setupTermsJson.safeParse(
        toWire({
          business: { legalName: 'Acme', country: 'JP' },
          label: 'Agent',
          chainId: CHAIN_ID,
          buyer: b,
          seller: null,
          reasons: { buyer: reasons, seller: null },
        }),
      ).success
    expect(terms(buyer, { ...why, approvalAbovePrice: 'g' })).toBe(true)
    expect(terms(buyer, why)).toBe(false)
    expect(terms(before, { ...why, approvalAbovePrice: 'g' })).toBe(false)
    expect(terms(before, why)).toBe(true)
    const approved = (b: SetupBuyer) =>
      setupApprovedHash({
        business: { legalName: 'Acme', country: 'JP' },
        buyer: b,
        seller: null,
      })
    expect(approved({ ...before, approvalAbovePrice: undefined })).toBe(approved(before))
    expect(approved(buyer)).not.toBe(approved(before))
  })

  it('lets the person set, move or drop it, and lands only a mandate with exactly that figure', () => {
    const { approvalAbovePrice: _none, ...before } = buyer
    const proposed = {
      buyer: before,
      seller: null,
      readsMandateVersions: reads,
    } as unknown as SetupTerms
    const approve = (b: SetupBuyer) => ({
      business: { legalName: 'Acme', country: 'JP' },
      buyer: b,
      seller: null,
    })
    for (const b of [before, buyer, { ...buyer, approvalAbovePrice: dollars(250) }]) {
      expect(setupApprovedProblem(proposed, approve(b), c)).toBeNull()
    }
    expect(mandateCarriesSetupBuyer(mandate, buyer, {})).toBe(true)
    expect(
      mandateCarriesSetupBuyer({ ...mandate, approvalAbovePrice: dollars(500) }, buyer, {}),
    ).toBe(false)
    // The rule on the reserve is the same figure, and neither looser nor missing.
    for (const rule of [
      { kind: 'never' },
      { kind: 'above', amount: dollars(500) },
      { kind: 'above', amount: dollars(80) },
    ] as const) {
      expect(mandateCarriesSetupBuyer({ ...mandate, approvalRule: rule }, buyer, {})).toBe(false)
    }
    // Dropped from the mandate, or slipped into one whose person approved none.
    const { approvalAbovePrice: _gone, ...dropped } = mandate
    expect(mandateCarriesSetupBuyer(dropped, buyer, {})).toBe(false)
    expect(mandateCarriesSetupBuyer(mandate, before, {})).toBe(false)
  })

  it('is added only for an agent that says it reads such a mandate, or that proposed one', () => {
    const { approvalAbovePrice: _none, ...before } = buyer
    const approve = { business: { legalName: 'Acme', country: 'JP' }, buyer, seller: null }
    const added = (more: object, b: SetupBuyer = before) =>
      setupApprovedProblem({ buyer: b, seller: null, ...more } as unknown as SetupTerms, approve, c)
    expect(added({ readsMandateVersions: reads })).toBeNull()
    expect(added({}, buyer)).toBeNull()
    for (const more of [{}, { readsMandateVersions: ['1', '2', '3', '4'] }]) {
      expect(added(more)).toEqual({
        code: 'setup.approval_mismatch',
        detail:
          "The agent's software can't read a mandate that asks above a price, so it has to update first",
      })
      expect(agentReadsAskPrice({ buyer: { ...before } as SetupBuyer, ...more })).toBe(false)
    }
    expect(agentReadsAskPrice({ buyer })).toBe(true)
  })

  it('is taken only where a deployment says its pages show it', () => {
    expect(parseSetupChoices({ budget: true }).askAbovePrice).toBe(false)
    expect(parseSetupChoices({ budget: true, askAbovePrice: true }).askAbovePrice).toBe(true)
  })
})

describe('a change to the price a mandate asks above', () => {
  const change = (from: bigint | null, to: bigint | null) =>
    mandateChangeTermsJson.parse(
      toWire({ approvalAbovePrice: { from, to }, reasons: { approvalAbovePrice: 'Why' } }),
    )

  it('sets, moves and drops it, and moves nothing else', () => {
    expect(applyMandateChange(quiet, change(null, dollars(400)))).toEqual(rules)
    expect(applyMandateChange(rules, change(dollars(400), dollars(600)))).toEqual({
      ...rules,
      approvalAbovePrice: dollars(600),
      approvalRule: { kind: 'above', amount: dollars(600) },
    })
    expect(applyMandateChange(rules, change(dollars(400), null))).toEqual(quiet)
    for (const [m, t] of [
      [quiet, change(null, dollars(400))],
      [rules, change(dollars(400), dollars(600))],
      [rules, change(dollars(400), null)],
    ] as const) {
      expect(mandateChangeProblem(m, t, NOW)).toBeNull()
      expect(
        mandateChangeCeilingProblem(m, t, { now: NOW, ceilings: NO_SETUP_CEILINGS }),
      ).toBeNull()
    }
  })

  it('moves the rule on the reserve with it, and never one the administrator set tighter', () => {
    const at = (amount: bigint) => ({ kind: 'above', amount: dollars(Number(amount)) }) as const
    const after = (rule: Mandate['approvalRule'], from: bigint | null, to: bigint | null) => {
      const held: Mandate =
        from === null
          ? { ...quiet, approvalRule: rule }
          : { ...rules, approvalAbovePrice: from, approvalRule: rule }
      const next = applyMandateChange(held, change(from, to))
      expect(validateMandate(next)).toBeNull()
      return next.approvalRule
    }
    expect(after(at(80n), null, dollars(400))).toEqual(at(80n))
    expect(after(at(700n), null, dollars(400))).toEqual(at(400n))
    expect(after(at(80n), dollars(400), dollars(600))).toEqual(at(80n))
    expect(after(at(80n), dollars(400), dollars(50))).toEqual(at(50n))
    expect(after(at(80n), dollars(400), null)).toEqual(at(80n))
  })

  it('keeps it through a change to anything else', () => {
    const cap = mandateChangeTermsJson.parse(
      toWire({
        capOpenReserves: { from: dollars(3000), to: dollars(4000) },
        reasons: { capOpenReserves: 'More at once' },
      }),
    )
    expect(applyMandateChange(rules, cap).approvalAbovePrice).toBe(dollars(400))
  })

  it('is refused against another figure, a rule that asks every time, or one that could never ask', () => {
    expect(mandateChangeProblem(rules, change(null, dollars(500)), NOW)).toMatch(/not the one/)
    const always: Mandate = { ...quiet, approvalRule: { kind: 'always' } }
    expect(mandateChangeProblem(always, change(null, dollars(400)), NOW)).toMatch(/every booking/)
    expect(mandateChangeProblem(rules, change(dollars(400), dollars(1200)), NOW)).toMatch(
      /could never ask you/,
    )
    const same = {
      approvalAbovePrice: { from: '5', to: '5' },
      reasons: { approvalAbovePrice: 'W' },
    }
    expect(mandateChangeTermsJson.safeParse(same).success).toBe(false)
    const zero = { ...same, approvalAbovePrice: { from: '5', to: '0' } }
    expect(mandateChangeTermsJson.safeParse(zero).success).toBe(false)
  })

  it('never stands in the way of a lower 7-day limit', () => {
    const lower = mandateChangeTermsJson.parse(
      toWire({
        pricePeriodLimit: {
          from: { amount: dollars(1200), period: WEEK },
          to: { amount: dollars(300), period: WEEK },
        },
        reasons: { pricePeriodLimit: 'Less to do' },
      }),
    )
    expect(mandateChangeProblem(rules, lower, NOW)).toBeNull()
  })
})

describe('the versions a seller says it reads', () => {
  it('names every version this package reads, and takes silence or noise as the four before it', () => {
    expect(MANDATE_VERSIONS_SAID).toBe('1,2,3,4,5')
    expect(mandateVersionsSaid(MANDATE_VERSIONS_SAID)).toContain('5')
    for (const said of [undefined, null, '', 'all', '1,2,,5', '5;', ','.repeat(40)]) {
      expect(mandateVersionsSaid(said), String(said)).toEqual(['1', '2', '3', '4'])
    }
  })
})

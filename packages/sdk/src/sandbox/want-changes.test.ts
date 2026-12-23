import {
  applyMandateChange,
  checkMandate,
  dollars,
  type Mandate,
  type MandateChangeTerms,
  NO_SETUP_CEILINGS,
  type RailToken,
  type RefusalAmounts,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SetupCeilings,
  serviceOfferTerms,
  TESTNET_DEMO_PROFILE,
} from '@avow-finance/spec'
import { zeroAddress, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { changeInputArgs, readChangeInput } from '../node/change-input.js'
import { unsentLines, wantFacts } from '../node/want.js'
import { deployment } from '../test/sandbox-business.js'
import type { ServicePreflight } from './agent.js'
import { mandateLimitsOf } from './mandate-limits.js'
import { mandateChangeAsk, namedChange } from './requests.js'
import { chooseForWant, WANT_CHANGE_STEPS, type Want, type WantDeps } from './want.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const TOKEN: RailToken = {
  rail: 'tempo',
  chainId: deployment.chainId,
  token: '0x20c0000000000000000000000000000000000001',
  currency: 'USD',
  decimals: 6,
}
const AGENT_KEY = '0x00000000000000000000000000000000000a6e47'
const TINDERBROOK = `sandbox-${'b2'.repeat(20)}`
const BRAMBLECOTE = `sandbox-${'c3'.repeat(20)}`

/** Bramblecote's test dataset extract, whose no-show charge makes a $30 reserve for one unit. */
const extract: ServiceOfferVersion = {
  supplier: BRAMBLECOTE,
  item: {
    name: 'Test dataset extract',
    summary: 'A test extract from a test business. Nothing is delivered and nothing is billed.',
  },
  currency: 'USD',
  unitPrice: dollars(60),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 4,
    dailyCapacity: 30,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
  },
}

/** The incubator demo's mandate: Tinderbrook alone, services, at most $80 held at once. */
const demoMandate: Mandate = {
  mandateId: zeroHash,
  businessId: `sandbox-${'a1'.repeat(20)}`,
  agentId: 'agt_demo',
  account: zeroAddress,
  agentKey: AGENT_KEY,
  actions: ['reserve', 'cancel'],
  currency: 'USD',
  capPerCommitment: dollars(80),
  capOpenReserves: dollars(80),
  suppliers: [TINDERBROOK],
  categories: [SERVICE_CATEGORY],
  paymentLimits: [{ token: TOKEN.token, amount: dollars(1000), period: 86_400n }],
  approvalRule: { kind: 'never' },
  expiry: NOW + 30n * 24n * HOUR,
  nonce: 1n,
}

const want: Want = {
  what: 'dataset extract',
  quantity: 1,
  deliverBy: NOW + 24n * HOUR,
  maxTotal: dollars(100),
}

/**
 * A want's dependencies whose check is the spec's `checkMandate` over `mandate`, with what the
 * lock holds open, under the mandate as a change would leave it when the check is given one. The
 * key's daily limit refuses as the keychain does when `dailyLeft` is below the reserve.
 */
function mandateDeps(o: {
  mandate: Mandate
  open: bigint
  ceilings?: SetupCeilings
  dailyLeft?: bigint
  /** The test sellers' offers, Bramblecote's extract alone unless given. */
  sellers?: { businessId: string; name: string; offers: ServiceOfferVersion[] }[]
}) {
  const assumed: (MandateChangeTerms | undefined)[] = []
  /** The unit price of each offer the check read, in the order it read them. */
  const prices: bigint[] = []
  const d: WantDeps = {
    clock: () => NOW,
    search: async () => ({ ok: false, reason: 'offer.listing_unavailable', notice: 'none' }),
    testSellers: async () => ({
      listed: true,
      sellers: o.sellers ?? [
        { businessId: BRAMBLECOTE, name: 'Bramblecote Data (test business)', offers: [extract] },
      ],
    }),
    mandate: async () => o.mandate,
    ceilings: async () => o.ceilings ?? NO_SETUP_CEILINGS,
    agentKey: async () => AGENT_KEY,
    check: async ({ offer, quantity, builtAt, assume }): Promise<ServicePreflight> => {
      assumed.push(assume)
      prices.push(offer.unitPrice)
      const m = assume ? applyMandateChange(o.mandate, assume) : o.mandate
      const terms = serviceOfferTerms(offer, quantity, builtAt, settlement)
      const reserve = terms.backing.amount
      const amounts: RefusalAmounts = {
        needed: reserve,
        left: o.open >= m.capOpenReserves ? 0n : m.capOpenReserves - o.open,
        authority: m.capOpenReserves,
        capPerCommitment: m.capPerCommitment,
        price: terms.consideration.amount * BigInt(quantity),
        priceCapPerCommitment: null,
        pricePeriodLimit: null,
        dailyLimit: null,
        dailyLeft: o.dailyLeft ?? null,
      }
      const checked = checkMandate({
        mandate: m,
        request: {
          commitmentId: zeroHash,
          agentKey: AGENT_KEY,
          supplier: offer.supplier,
          payee: zeroAddress,
          category: SERVICE_CATEGORY,
          terms,
        },
        token: TOKEN,
        openReserves: o.open,
        committedInPeriod: 'not_counted',
        beganAsBudget: false,
        revoked: false,
        now: builtAt,
        profile: TESTNET_DEMO_PROFILE,
      })
      const price = amounts.price ?? 0n
      if (checked.result !== 'approved') {
        return { passes: false, code: checked.reason, layer: 'sdk', price, amounts, terms }
      }
      if (o.dailyLeft !== undefined && reserve > o.dailyLeft) {
        return {
          passes: false,
          code: 'keychain.over_daily_limit',
          layer: 'keychain',
          price,
          amounts,
          terms,
        }
      }
      return { passes: true, price, amounts, terms, authorized: mandateLimitsOf(m) }
    },
  }
  return { deps: d, assumed, prices }
}

describe('every change a want needs, in one request', () => {
  it('names the supplier and raises what is held at once, after $76.80 is held under an $80 cap', async () => {
    const { deps, assumed } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.best.candidate.quote.reserve).toBe(dollars(30))
    expect(choice.best.refusal.code).toBe('mandate.supplier_not_allowed')
    // $76.80 held and $30 for this booking is $106.80, rounded up to $110 as a setup rounds.
    expect(choice.lift.changes).toEqual([
      { kind: 'name_supplier', supplier: BRAMBLECOTE },
      { kind: 'raise_limit', limit: 'open_reserves', to: 110 },
    ])
    // No category change, since the mandate already commits to services.
    expect(choice.lift.request).toEqual({
      suppliers: { add: [BRAMBLECOTE], remove: [] },
      capOpenReserves: dollars(110),
      reasons: {
        suppliers:
          "This booking is with Bramblecote Data (test business), which the mandate doesn't name",
        capOpenReserves:
          '$76.80 is already held and this booking holds $30, $106.80 in all, rounded up to $110',
      },
    })
    // The first check, the one under the supplier named, and the one under both, which passes.
    expect(assumed).toHaveLength(3)
    expect(assumed[0]).toBeUndefined()

    // The arguments want gives request_change read back as the same change, and build one
    // request with both changes, which the booking passes once applied.
    const request = choice.lift.request
    if (!request) throw new Error('a request')
    const read = readChangeInput(changeInputArgs(request))
    expect(read).toEqual(request)
    const ask = mandateChangeAsk(demoMandate, namedChange(read, null), {
      now: NOW,
      ceilings: NO_SETUP_CEILINGS,
    })
    if (ask.kind !== 'mandate_change') throw new Error('a mandate change')
    expect(ask.terms).toMatchObject({
      suppliers: { add: [BRAMBLECOTE], remove: [] },
      capOpenReserves: { from: dollars(80), to: dollars(110) },
    })
    expect(ask.terms.categories).toBeUndefined()
    const after = await deps.check({ offer: extract, quantity: 1, builtAt: NOW, assume: ask.terms })
    expect(after.passes).toBe(true)
  })

  it('says every change in plain words with one reason each, and how to ask for both at once', async () => {
    const { deps } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    const text = unsentLines(choice, want).join(' ')
    expect(text).toContain(
      'Add Bramblecote Data (test business) (' +
        BRAMBLECOTE +
        ") to your agent's suppliers, which also names it on your business's lock, because this booking is with Bramblecote Data (test business), which the mandate doesn't name.",
    )
    expect(text).toContain(
      'Raise what can be held at once to $110, because $76.80 is already held and this booking holds $30, $106.80 in all, rounded up to $110.',
    )
    expect(text).toContain('these 2 changes together in one request')
    expect(text).toContain('call request_change with these arguments')
    expect(text).not.toMatch(/verified|—/)
    expect(wantFacts(choice, null, 0n)).toMatchObject({
      status: 'needs_approval',
      changes: [
        { kind: 'name_supplier', supplier: BRAMBLECOTE },
        { kind: 'raise_limit', limit: 'open_reserves', to: 110 },
      ],
      request: { kind: 'change', add_suppliers: [BRAMBLECOTE], at_once: 110 },
    })
  })

  it('stops at a refusal no change lifts, and asks for nothing', async () => {
    // Naming the supplier would leave the key's daily limit refusing, which no request lifts.
    const { deps, assumed } = mandateDeps({
      mandate: demoMandate,
      open: 0n,
      dailyLeft: dollars(10),
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked).toMatchObject({
      changes: [{ kind: 'name_supplier', supplier: BRAMBLECOTE }],
      stop: { kind: 'refusal', refusal: { code: 'keychain.over_daily_limit' } },
    })
    expect(assumed).toHaveLength(2)
    const text = unsentLines(choice, want).join(' ')
    expect(text).toMatch(/would still refuse it with keychain\.over_daily_limit/)
    expect(text).not.toMatch(/call request_change/)
  })

  it('stops at a change past the setup ceilings, and proposes nothing above them', async () => {
    const { deps } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      ceilings: { ...NO_SETUP_CEILINGS, capOpenReserves: dollars(100) },
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked?.stop).toMatchObject({
      kind: 'over_ceiling',
      detail: expect.stringContaining('$100'),
    })
  })

  it('holds a limit at the ceiling when only the rounding would pass it', async () => {
    const { deps } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      ceilings: { ...NO_SETUP_CEILINGS, capOpenReserves: dollars(108) },
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.request?.capOpenReserves).toBe(dollars(108))
    expect(choice.lift.request?.reasons.capOpenReserves).toMatch(
      /rounded up to the \$108 setup ceiling$/,
    )
  })

  it('raises what is held at once beside the most for one commitment, since one cannot pass the other', async () => {
    const { deps } = mandateDeps({
      mandate: {
        ...demoMandate,
        suppliers: [BRAMBLECOTE],
        capPerCommitment: dollars(20),
        capOpenReserves: dollars(25),
      },
      open: 0n,
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.changes).toEqual([
      { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
      { kind: 'raise_limit', limit: 'open_reserves', to: 30 },
    ])
  })

  it('names each limit once, at the figure the request holds, when a later step raises it again', async () => {
    // Raising the most for one commitment to $30 raises what is held at once to $30, and $15 is
    // already held, so the next check raises what is held at once to $45.
    const { deps } = mandateDeps({
      mandate: {
        ...demoMandate,
        suppliers: [BRAMBLECOTE],
        capPerCommitment: dollars(20),
        capOpenReserves: dollars(25),
      },
      open: dollars(15),
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.changes).toEqual([
      { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
      { kind: 'raise_limit', limit: 'open_reserves', to: 45 },
    ])
    expect(choice.lift.request).toMatchObject({
      capPerCommitment: dollars(30),
      capOpenReserves: dollars(45),
    })
    const text = unsentLines(choice, want).join(' ')
    expect(text).toContain('these 2 changes together in one request')
    expect(wantFacts(choice, null, 0n)).toMatchObject({
      changes: [
        { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
        { kind: 'raise_limit', limit: 'open_reserves', to: 45 },
      ],
    })
  })

  it(`looks for at most ${WANT_CHANGE_STEPS} changes`, async () => {
    // A check that keeps refusing for the same liftable reason never ends the loop by itself.
    const { deps } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const stuck: WantDeps = {
      ...deps,
      check: async ({ assume: _ignored, ...o }) => {
        const checked = await deps.check(o)
        return checked.passes ? checked : { ...checked, code: 'mandate.over_open_reserves_cap' }
      },
    }
    const choice = await chooseForWant(stuck, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked?.stop).toEqual({ kind: 'steps' })
  })
})

describe('the changes for a fit the agent bargains for', () => {
  /** Tinderbrook's H100 hour at $2.20, 192 for $422.40, over a $400 budget, its price open. */
  const h100: ServiceOfferVersion = {
    supplier: TINDERBROOK,
    item: {
      name: 'Test H100 hour',
      summary:
        'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
    },
    currency: 'USD',
    unitPrice: 2_200_000n,
    rules: {
      evidence: 'None. This is a test item and nothing is delivered.',
      leadTime: HOUR,
      maxPerBooking: 200,
      dailyCapacity: 400,
      freeCancelWindow: 900n,
      lateCancellationBps: 2_000,
      noShowBps: 2_000,
      payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
    },
    negotiation: { open: ['unitPrice'], leadTime: null },
  }
  const h100Want: Want = {
    what: 'H100 hour',
    quantity: 192,
    deliverBy: NOW + 24n * HOUR,
    maxTotal: dollars(400),
  }

  it('sizes the raise for the most the agent agrees within the budget, never for its opening', async () => {
    const { deps, prices } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      sellers: [
        { businessId: TINDERBROOK, name: 'Tinderbrook Compute (test business)', offers: [h100] },
      ],
    })
    const choice = await chooseForWant(deps, h100Want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.best.candidate.bargain).toBe(true)
    // The opening, $1.76 a unit, is $337.92 for 192 and reserves $67.584. A raise sized for it
    // would be $76.80 + $67.584 = $144.384, rounded up to $150, under the $153.60 an agreed $384
    // needs.
    expect(choice.best.refusal.amounts?.needed).toBe(67_584_000n)
    // The most within $400 is $2.08 a unit, $399.36, which reserves $79.872. With $76.80 held
    // that's $156.672, rounded up to $160.
    expect(choice.lift.changes).toEqual([{ kind: 'raise_limit', limit: 'open_reserves', to: 160 }])
    expect(choice.lift.request).toEqual({
      capOpenReserves: dollars(160),
      reasons: {
        capOpenReserves:
          '$76.80 is already held and this booking holds at most $79.872, $156.672 in all, rounded up to $160',
      },
    })
    // An agreed $384 reserves $76.80, and $76.80 already held makes $153.60, which the raise covers.
    expect(choice.lift.request?.capOpenReserves).toBeGreaterThanOrEqual(2n * 76_800_000n)
    // The opening first, then the budget's price, alone and under the change.
    expect(prices).toEqual([1_760_000n, 2_080_000n, 2_080_000n])
  })
})

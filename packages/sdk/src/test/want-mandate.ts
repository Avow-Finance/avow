import {
  applyMandateChange,
  checkMandate,
  dollars,
  isSetupBookingMandate,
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
import type { ServicePreflight } from '../sandbox/agent.js'
import { mandateLimitsOf, type SignedLimits, withSignedLimits } from '../sandbox/mandate-limits.js'
import type { Want, WantDeps } from '../sandbox/want.js'
import { deployment } from './sandbox-business.js'

/**
 * What a want reads and checks through, over one mandate, for a test of what a mandate refuses and
 * what would let it through. The check is the spec's own.
 */

export const HOUR = 3600n
export const NOW = 1_800_000_000n
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
export const TOKEN: RailToken = {
  rail: 'tempo',
  chainId: deployment.chainId,
  token: '0x20c0000000000000000000000000000000000001',
  currency: 'USD',
  decimals: 6,
}
export const AGENT_KEY = '0x00000000000000000000000000000000000a6e47'
export const TINDERBROOK = `sandbox-${'b2'.repeat(20)}`
export const BRAMBLECOTE = `sandbox-${'c3'.repeat(20)}`

/** Bramblecote's test dataset extract, whose no-show charge makes a $30 reserve for one unit. */
export const extract: ServiceOfferVersion = {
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
export const demoMandate: Mandate = {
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

/** What a booking of 192 H100 hours at $384 reserves. */
export const RESERVE = 76_800_000n

/** The mandate a setup lands when its person approves one booking at $384 with Tinderbrook. */
export const oneBookingMandate: Mandate = {
  ...demoMandate,
  capPerCommitment: RESERVE,
  capOpenReserves: RESERVE,
  paymentLimits: [{ token: TOKEN.token, amount: RESERVE, period: 0n }],
  approvalRule: { kind: 'always' },
}

/** The mandate a weekly budget lands, $400 a booking and $1,200 over the week. */
export const budgetMandate: Mandate = {
  ...demoMandate,
  suppliers: [TINDERBROOK, BRAMBLECOTE],
  capPerCommitment: dollars(400),
  capOpenReserves: dollars(400),
  priceCapPerCommitment: dollars(400),
  pricePeriodLimit: { amount: dollars(1200), period: 7n * 24n * HOUR },
  paymentLimits: [{ token: TOKEN.token, amount: dollars(400), period: 86_400n }],
}

/** One extract by tomorrow, for at most $100. */
export const want: Want = {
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
export function mandateDeps(o: {
  mandate: Mandate
  open: bigint
  ceilings?: SetupCeilings
  dailyLeft?: bigint
  /** When the agent's key ends, the mandate's own end unless given. */
  keyEnds?: bigint
  /** The check, counting from 1, from which Avow can't be read. */
  unreadFrom?: number
  /** What the agent committed in its mandate's period, for a mandate that limits one. */
  committed?: bigint
  /** The test sellers' offers, Bramblecote's extract alone unless given. */
  sellers?: { businessId: string; name: string; offers: ServiceOfferVersion[] }[]
}) {
  const assumed: (MandateChangeTerms | undefined)[] = []
  /** The limits only a signed mandate raises that each check assumed. */
  const signed: (SignedLimits | undefined)[] = []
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
    bargainSecret: async () => `0x${'5e'.repeat(32)}`,
    keyEnds: async () => o.keyEnds ?? o.mandate.expiry,
    beganAsOneBooking: async () => isSetupBookingMandate(o.mandate),
    check: async (asked): Promise<ServicePreflight> => {
      const { offer, quantity, builtAt, assume, assumeSigned } = asked
      assumed.push(assume)
      signed.push(assumeSigned)
      prices.push(offer.unitPrice)
      const changed = assume ? applyMandateChange(o.mandate, assume) : o.mandate
      const m = assumeSigned ? withSignedLimits(changed, assumeSigned, TOKEN.token) : changed
      const committed = o.committed ?? 0n
      const terms = serviceOfferTerms(offer, quantity, builtAt, settlement)
      const reserve = terms.backing.amount
      const amounts: RefusalAmounts = {
        needed: reserve,
        left: o.open >= m.capOpenReserves ? 0n : m.capOpenReserves - o.open,
        authority: m.capOpenReserves,
        capPerCommitment: m.capPerCommitment,
        price: terms.consideration.amount * BigInt(quantity),
        priceCapPerCommitment: m.priceCapPerCommitment ?? null,
        pricePeriodLimit: m.pricePeriodLimit
          ? {
              limit: m.pricePeriodLimit.amount,
              period: m.pricePeriodLimit.period,
              committed,
            }
          : null,
        dailyLimit: m.paymentLimits.find((l) => l.period === 86_400n)?.amount ?? null,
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
        committedInPeriod: m.pricePeriodLimit ? committed : 'not_counted',
        sameItem: 'not_read',
        beganAsBudget: false,
        revoked: false,
        now: builtAt,
        profile: TESTNET_DEMO_PROFILE,
      })
      const price = amounts.price ?? 0n
      if (o.unreadFrom !== undefined && assumed.length >= o.unreadFrom) {
        return { passes: false, code: 'service.unavailable', layer: 'avow', price, amounts, terms }
      }
      const needsPerson = checked.result === 'needs_human' && asked.forPerson === true
      if (checked.result !== 'approved' && !needsPerson) {
        return { passes: false, code: checked.reason, layer: 'sdk', price, amounts, terms }
      }
      // A higher daily limit leaves what the key moved today counted against it, as Avow counts it.
      const daily = o.mandate.paymentLimits.find((l) => l.period === 86_400n)?.amount ?? 0n
      const raised = assumeSigned?.dailyLimit
      const leftToday =
        o.dailyLeft === undefined || raised === undefined
          ? o.dailyLeft
          : raised - (daily - o.dailyLeft)
      if (leftToday !== undefined && reserve > leftToday) {
        return {
          passes: false,
          code: 'keychain.over_daily_limit',
          layer: 'keychain',
          price,
          amounts,
          terms,
        }
      }
      return {
        passes: true,
        price,
        amounts,
        terms,
        authorized: mandateLimitsOf(m),
        ...(needsPerson ? { needsAdministrator: true as const } : {}),
      }
    },
  }
  return { deps: d, assumed, signed, prices }
}

/** Tinderbrook's H100 hour at $2.20, 192 for $422.40, over a $400 budget, its price open. */
export const h100: ServiceOfferVersion = {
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

/** 8 H100s for 24 hours by tomorrow, no more than $400. */
export const h100Want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 24n * HOUR,
  maxTotal: dollars(400),
}

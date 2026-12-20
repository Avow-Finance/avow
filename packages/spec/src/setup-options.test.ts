import { type Address, type Hex, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { approvalBasisHash, approvalTermsHash } from './approval-request.js'
import { BOOKING_ACCEPT_MARGIN } from './booking-approval.js'
import { type FirmQuote, firmQuoteTypedData } from './firm-quote.js'
import { firmQuoteAskStandingJson, firmQuoteWithdrawalJson } from './firm-quote-ask.js'
import { proposedVersion } from './negotiation.js'
import { termsPrice } from './price.js'
import { SANDBOX_PATHS } from './sandbox.js'
import {
  offerVersionId,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from './service.js'
import {
  type SetupApproval,
  type SetupRequest,
  setupApprovalProblem,
  setupBookingApprovalDigest,
  setupCompletionBookingProblem,
} from './setup-approval.js'
import {
  type SetupBooking,
  setupBookingApprovalExpiry,
  setupBookingApprovalOf,
  setupBookingLapse,
} from './setup-booking.js'
import {
  setupBookingRefreshProblem,
  setupBookingRefreshStandingJson,
} from './setup-booking-refresh.js'
import {
  budgetBuyer,
  type SetupBudget,
  setupBudgetEnd,
  setupBudgetWeeklyDefault,
} from './setup-budget.js'
import {
  SETUP_OPTIONS_MAX,
  type SetupAlternative,
  setupOptionFacts,
  setupOptionFor,
  setupOptionGoodUntil,
  setupOptionStandingAt,
  setupOptionsOf,
  setupOptionsStandingJson,
} from './setup-options.js'
import type { SetupBuyer, SetupBuyerReasons } from './setup-proposal.js'
import {
  NO_SETUP_CEILINGS,
  SETUP_LIFETIME,
  type SetupApproved,
  type SetupTerms,
  setupApprovedHash,
  setupApprovedProblem,
  setupAskJson,
  setupTermsJson,
  setupTermsProblem,
} from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import { id, newKey } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

/**
 * The first end-to-end demo: a person asks for 8 H100s for 24 hours, 192 H100 hours, within $400.
 * Tinderbrook lists its H100 hour at $2.20 and agrees $2, $384. Ashgrove lists its H100 SXM hour at
 * $2.30 and agrees $2.07, $397.44, from the agent's $1.84 opening. Test Seller One lists its H100
 * PCIe hour at a fixed $2.10, $403.20, over the budget, so it never fits. Each offer here is shaped
 * like the test sellers' own.
 */

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
const FACTORY = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70' as Address,
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'
const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const ASHGROVE = `sandbox-${'a5'.repeat(20)}`
const ONE = `sandbox-${'01'.repeat(20)}`

const RULES = {
  evidence: 'None. This is a test item and nothing is delivered.',
  leadTime: HOUR,
  maxPerBooking: 192,
  dailyCapacity: 3,
  freeCancelWindow: 900n,
  lateCancellationBps: 2_000,
  noShowBps: 2_000,
  payment: { route: 'invoice' as const, dueAfterDelivery: 7n * DAY },
}
const offer = (
  supplier: string,
  name: string,
  price: number,
  open: boolean,
): ServiceOfferVersion => ({
  supplier,
  item: { name, summary: `A test hour of one ${name.slice(5, -5)} GPU from a test business.` },
  currency: 'USD',
  unitPrice: usd(price),
  rules: RULES,
  ...(open ? { negotiation: { open: ['unitPrice' as const], leadTime: null } } : {}),
})
const tinderbrook = offer(TINDERBROOK, 'Test H100 hour', 2.2, true)
const ashgrove = offer(ASHGROVE, 'Test H100 SXM hour', 2.3, true)
const one = offer(ONE, 'Test H100 PCIe hour', 2.1, false)

const seller = newKey()
const agent = newKey()

/** A seller's firm quote of 192 hours at `price`, built at `builtAt`, as a setup's booking. */
async function quoted(
  base: ServiceOfferVersion,
  price: bigint,
  o: { builtAt?: bigint; salt?: Hex; commitment?: Hex } = {},
): Promise<SetupBooking> {
  const builtAt = o.builtAt ?? NOW
  const salt = o.salt ?? id(`salt ${base.supplier}`)
  const commitmentId = o.commitment ?? id(`commitment ${base.supplier}`)
  const terms = serviceOfferTerms(
    proposedVersion(base, { unitPrice: price, leadTime: HOUR }),
    192,
    builtAt,
    SETTLEMENT,
  )
  const hash = termsHash(terms, salt)
  const message: FirmQuote = {
    seller: base.supplier,
    signingKey: seller.address,
    baseOffer: offerVersionId(base),
    buyerKey: agent.address,
    quantity: 192,
    unitPrice: price,
    leadTime: HOUR,
    builtAt,
    commitmentId,
    salt,
    termsHash: hash,
    sellerMandate: zeroHash,
    expiry: enforceableTerms(terms).acceptBy - BOOKING_ACCEPT_MARGIN,
  }
  return {
    supplier: base.supplier,
    payee: PAYEE,
    category: SERVICE_CATEGORY,
    commitmentId,
    salt,
    terms,
    termsHash: hash,
    reserve: enforceableTerms(terms).reserve,
    quote: {
      offer: base,
      signed: {
        type: 'FirmQuote',
        schemaVersion: MESSAGE_VERSIONS.FirmQuote,
        chainId: FACTORY.chainId,
        lock: FACTORY.verifyingContract,
        message,
        signature: await seller.signTypedData(firmQuoteTypedData(message, FACTORY)),
      },
    },
  }
}

/** A seller's listing at its own price, as a booking at that price. */
function listed(base: ServiceOfferVersion): SetupBooking {
  const salt = id(`salt ${base.supplier}`)
  const terms = serviceOfferTerms(base, 192, NOW, SETTLEMENT)
  return {
    supplier: base.supplier,
    payee: PAYEE,
    category: SERVICE_CATEGORY,
    commitmentId: id(`commitment ${base.supplier}`),
    salt,
    terms,
    termsHash: termsHash(terms, salt),
    reserve: enforceableTerms(terms).reserve,
  }
}

/** The narrow mandate allowing `b` once, as `want` proposes it. */
const narrow = (b: SetupBooking): SetupBuyer => ({
  suppliers: [b.supplier],
  categories: [SERVICE_CATEGORY],
  capPerCommitment: b.reserve,
  capOpenReserves: b.reserve,
  pricePeriodLimit: null,
  expiry: enforceableTerms(b.terms).releaseDate + 2n * DAY,
})
const REASONS: SetupBuyerReasons = {
  suppliers: 'The seller quoted this booking',
  categories: 'The booking is a service',
  capPerCommitment: 'The booking reserves this',
  capOpenReserves: 'This one booking is all the mandate holds',
  expiry: 'Until the reserve comes back',
}

const tinder = await quoted(tinderbrook, usd(2))
const ash = await quoted(ashgrove, usd(2.07))
const alternative = (b: SetupBooking): SetupAlternative => ({
  booking: b,
  buyer: narrow(b),
  reasons: REASONS,
})
const asked = { what: 'H100 hour', quantity: 192, deliverBy: NOW + 2n * DAY, maxTotal: usd(400) }
const budget: SetupBudget = {
  amount: usd(400),
  weeklyTotal: setupBudgetWeeklyDefault(usd(400)),
  suppliers: [TINDERBROOK, ASHGROVE, ONE],
  expiry: setupBudgetEnd(NOW),
}

const terms: SetupTerms = {
  business: { legalName: 'Zushi Labs', country: 'JP' },
  label: 'Research agent',
  chainId: FACTORY.chainId,
  buyer: narrow(tinder),
  seller: null,
  reasons: { buyer: REASONS, seller: null },
  booking: tinder,
  asked,
  budget,
  alternatives: [alternative(ash)],
}
const checks = { agentKey: agent.address, now: NOW + 60n, ceilings: NO_SETUP_CEILINGS }
const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))

describe("the demo's three sellers", () => {
  it('agree $384 and $397.44 within $400, and the fixed $2.10 hour lists over it', () => {
    expect(termsPrice(tinder.terms)).toBe(usd(384))
    expect(termsPrice(ash.terms)).toBe(usd(397.44))
    expect(termsPrice(listed(one).terms)).toBe(usd(403.2))
  })
})

describe('a setup that offers several bookings', () => {
  it('reads with its alternatives, and offers the setup booking first', () => {
    const read = setupTermsJson.parse(wire(terms))
    expect(setupOptionsOf(read).map((o) => o.booking.supplier)).toEqual([TINDERBROOK, ASHGROVE])
    expect(setupOptionFor(setupOptionsOf(read), ash.commitmentId)?.booking.termsHash).toBe(
      ash.termsHash,
    )
    expect(setupOptionFor(setupOptionsOf(read), id('none'))).toBeNull()
  })

  it('stands as proposed, each booking beside the mandate allowing it once and the budget', () => {
    expect(setupTermsProblem(terms, checks)).toBeNull()
  })

  it('offers at most three bookings, each from another seller under its own commitment', async () => {
    const third = alternative(await quoted(one, usd(2.1)))
    expect(
      setupTermsJson.safeParse(wire({ ...terms, alternatives: [alternative(ash), third] })).success,
    ).toBe(true)
    const fourth = alternative(
      await quoted(offer(`sandbox-${'0f'.repeat(20)}`, 'Test H100 hour', 2.2, true), usd(2)),
    )
    expect(SETUP_OPTIONS_MAX).toBe(3)
    expect(
      setupTermsJson.safeParse(wire({ ...terms, alternatives: [alternative(ash), third, fourth] }))
        .success,
    ).toBe(false)
    expect(setupTermsJson.safeParse(wire({ ...terms, alternatives: [] })).success).toBe(false)
    const sameSeller = alternative(await quoted(tinderbrook, usd(2), { commitment: id('another') }))
    expect(setupTermsJson.safeParse(wire({ ...terms, alternatives: [sameSeller] })).success).toBe(
      false,
    )
    const sameCommitment = alternative(
      await quoted(ashgrove, usd(2.07), { commitment: tinder.commitmentId }),
    )
    expect(
      setupTermsJson.safeParse(wire({ ...terms, alternatives: [sameCommitment] })).success,
    ).toBe(false)
    expect(setupTermsProblem({ ...terms, alternatives: [sameSeller] }, checks)?.code).toBe(
      'setup.terms_invalid',
    )
  })

  it('comes only beside a booking, in the ask an agent sends too', () => {
    const { booking: _, budget: __, ...unbooked } = terms
    expect(setupTermsJson.safeParse(wire(unbooked)).success).toBe(false)
    expect(setupTermsProblem({ ...unbooked, booking: undefined }, checks)).not.toBeNull()
    const ask = { terms: { ...terms }, reason: 'new_business', signingKeyProof: null }
    expect(setupAskJson.safeParse(wire(ask)).success).toBe(true)
    expect(setupAskJson.safeParse(wire({ ...ask, terms: unbooked })).success).toBe(false)
  })

  it("holds each alternative to the setup's own checks", async () => {
    // A mandate that doesn't hold the agent to the alternative's reserve.
    const wide = { ...alternative(ash), buyer: { ...narrow(ash), capOpenReserves: usd(1000) } }
    expect(setupTermsProblem({ ...terms, alternatives: [wide] }, checks)?.code).toBe(
      'setup.terms_invalid',
    )
    // A quote for another agent's key.
    expect(setupTermsProblem(terms, { ...checks, agentKey: newKey().address })?.code).toBe(
      'firm_quote.mismatch',
    )
    // A booking that delivers after the person asked.
    const late = { ...terms, asked: { ...asked, deliverBy: NOW + 30n * 60n } }
    expect(setupTermsProblem(late, checks)?.code).toBe('booking.delivery_late')
    // An alternative whose quote ran out.
    expect(
      setupTermsProblem(terms, { ...checks, now: setupOptionGoodUntil(ash) })?.code,
    ).not.toBeUndefined()
  })

  it('is no choice for an approval, which names the one booking picked', () => {
    expect(setupTermsProblem({ ...terms, allowed: { kind: 'once' } }, checks)?.detail).toBe(
      'An approval names the one booking the person picked',
    )
  })
})

describe('the booking the person picks', () => {
  const approvedOnce = (b: SetupBooking): SetupApproved => ({
    business: terms.business,
    buyer: narrow(b),
    seller: null,
    booking: b,
    allowed: { kind: 'once' },
  })

  it('may be any booking offered, allowed once under the mandate for it', () => {
    expect(setupApprovedProblem(terms, approvedOnce(tinder), checks)).toBeNull()
    expect(setupApprovedProblem(terms, approvedOnce(ash), checks)).toBeNull()
  })

  it('may be any booking offered under the budget', () => {
    const choice = { amount: usd(400), weeklyTotal: setupBudgetWeeklyDefault(usd(400)) }
    for (const b of [tinder, ash]) {
      const approved: SetupApproved = {
        business: terms.business,
        buyer: budgetBuyer(budget, choice),
        seller: null,
        booking: b,
        allowed: { kind: 'budget', ...choice },
      }
      expect(setupApprovedProblem(terms, approved, checks)).toBeNull()
    }
  })

  it('is refused when it was never offered, or with the mandate for another', async () => {
    const other = await quoted(ashgrove, usd(2.07), { commitment: id('never offered') })
    expect(setupApprovedProblem(terms, approvedOnce(other), checks)).toEqual({
      code: 'setup.approval_mismatch',
      detail: 'A setup approves exactly one of the bookings the agent proposed',
    })
    expect(
      setupApprovedProblem(terms, { ...approvedOnce(ash), buyer: narrow(tinder) }, checks)?.code,
    ).toBe('setup.terms_invalid')
  })

  it('hashes as what the person approved, so each pick signs its own approval', () => {
    expect(setupApprovedHash(approvedOnce(tinder))).not.toBe(setupApprovedHash(approvedOnce(ash)))
  })

  it("binds that booking's approval in the one touch, and no other option's", () => {
    const account = newKey()
    const domain = {
      chainId: FACTORY.chainId,
      verifyingContract: '0x00000000000000000000000000000000000010c4' as Address,
    }
    const request: SetupRequest = {
      id: 'cd'.repeat(16),
      kind: 'setup',
      businessId: null,
      agentKey: agent.address,
      terms,
      reason: 'new_business',
      basis: { mandate: null },
      requestedAt: NOW,
      expiresAt: NOW + SETUP_LIFETIME,
      status: { state: 'waiting' },
    }
    const mandateHash = id('mandate')
    const now = NOW + 120n
    const human = (b: SetupBooking) =>
      setupBookingApprovalOf(
        { requestId: request.id, booking: b, mandateHash },
        setupBookingApprovalExpiry(b, now),
      )
    const approved = approvedOnce(ash)
    const approval: SetupApproval = {
      requestId: `0x${request.id}`,
      agentKey: agent.address,
      account: account.address,
      legalName: 'Zushi Labs',
      country: 'JP',
      proposal: approvalTermsHash(request),
      basis: id('basis'),
      approved: setupApprovedHash(approved),
      buyerMandate: mandateHash,
      sellerMandate: zeroHash,
      challenge: id('challenge'),
      session: id('session'),
      expiry: now + 600n,
      bookingApproval: setupBookingApprovalDigest(human(ash), domain),
    }
    expect(
      setupCompletionBookingProblem(
        { approval, approved, boundBooking: human(ash) },
        { requestId: request.id, domain, now },
      ),
    ).toBeNull()
    expect(
      setupCompletionBookingProblem(
        { approval, approved, boundBooking: human(tinder) },
        { requestId: request.id, domain, now },
      )?.code,
    ).toBe('setup.approval_mismatch')
    // The approval names the proposal with every option in it.
    const { alternatives: _, ...one } = terms
    expect(approvalTermsHash(request)).not.toBe(approvalTermsHash({ ...request, terms: one }))
    const based = { ...approval, basis: approvalBasisHash(request) }
    expect(
      setupApprovalProblem(request, based, approved, { now, ceilings: NO_SETUP_CEILINGS }),
    ).toBeNull()
    // A pick the request never offered is refused when the approval is checked whole.
    const elsewhere = approvedOnce({ ...ash, commitmentId: id('elsewhere') })
    expect(
      setupApprovalProblem(
        request,
        { ...based, approved: setupApprovedHash(elsewhere) },
        elsewhere,
        { now, ceilings: NO_SETUP_CEILINGS },
      )?.code,
    ).toBe('setup.approval_mismatch')
  })
})

describe('what the page shows for each option', () => {
  it('says the total, whether it was bargained, delivery, free cancel, what is held and until when', () => {
    const t = setupOptionFacts(tinder)
    expect(t).toMatchObject({
      commitmentId: tinder.commitmentId,
      supplier: TINDERBROOK,
      total: usd(384),
      listedTotal: usd(422.4),
      bargained: true,
      held: tinder.reserve,
      deliverBy: tinder.terms.template === 'service/1' ? tinder.terms.subject.delivery.by : null,
      freeCancelBy: enforceableTerms(tinder.terms).freeCancelBy,
    })
    expect(setupOptionFacts(ash)).toMatchObject({
      total: usd(397.44),
      listedTotal: usd(441.6),
      bargained: true,
    })
    expect(setupOptionFacts(listed(one))).toMatchObject({
      total: usd(403.2),
      listedTotal: usd(403.2),
      bargained: false,
    })
  })

  it("is good until the booking can't be approved, or its quote runs out sooner", () => {
    expect(setupOptionGoodUntil(tinder)).toBe(setupBookingLapse(tinder))
    const message = tinder.quote?.signed.message as FirmQuote
    const short = {
      ...tinder,
      quote: {
        ...(tinder.quote as NonNullable<SetupBooking['quote']>),
        signed: {
          ...(tinder.quote as NonNullable<SetupBooking['quote']>).signed,
          message: { ...message, expiry: NOW + 300n },
        },
      },
    }
    expect(setupOptionGoodUntil(short)).toBe(NOW + 300n)
    expect(setupOptionGoodUntil(listed(one))).toBe(setupBookingLapse(listed(one)))
  })

  it('stands open until then and lapsed after, so a tap on a lapsed one shows a refresh', () => {
    const until = setupOptionGoodUntil(ash)
    expect(setupOptionStandingAt(ash, until - 1n)).toEqual({
      commitmentId: ash.commitmentId,
      state: 'open',
      goodUntil: until,
      refreshing: false,
    })
    expect(setupOptionStandingAt(ash, until)).toEqual({
      commitmentId: ash.commitmentId,
      state: 'lapsed',
      refreshing: false,
    })
  })

  it('reads as Avow serves it to the page, a seller with no capacity left among it', () => {
    const served = {
      options: [
        wire(setupOptionStandingAt(tinder, NOW)),
        { commitmentId: ash.commitmentId, state: 'unavailable', reason: 'capacity.exhausted' },
      ],
    }
    expect(setupOptionsStandingJson.safeParse(served).success).toBe(true)
    // A reason the buyer may not hear isn't one the page shows.
    expect(
      setupOptionsStandingJson.safeParse({
        options: [
          { commitmentId: ash.commitmentId, state: 'unavailable', reason: 'order.withdrawn' },
        ],
      }).success,
    ).toBe(false)
    expect(setupOptionsStandingJson.safeParse({ options: [] }).success).toBe(false)
    expect(SANDBOX_PATHS.setupOptions('ab'.repeat(16))).toBe(
      `/v1/sandbox/setup-requests/${'ab'.repeat(16)}/options`,
    )
  })
})

describe('refreshing one option', () => {
  const LATER = NOW + 20n * 60n
  const at = { revision: 0, agentKey: agent.address, now: LATER + 30n, ceilings: NO_SETUP_CEILINGS }

  it('refreshes one option while another has lapsed, checking the refreshed one alone', async () => {
    // Twenty minutes on, both of the setup's quotes have run out.
    expect(setupTermsProblem(terms, { ...checks, now: at.now })).not.toBeNull()
    const ashNext = await quoted(ashgrove, usd(2.07), { builtAt: LATER, salt: id('ash salt 1') })
    expect(setupBookingRefreshProblem(terms, ashNext, at)).toBeNull()
    const tinderNext = await quoted(tinderbrook, usd(2), {
      builtAt: LATER,
      salt: id('tinder salt 1'),
    })
    expect(setupBookingRefreshProblem(terms, tinderNext, at)).toBeNull()
  })

  it('holds the refreshed option to its own mandate, the budget and the ceilings', async () => {
    const next = await quoted(ashgrove, usd(2.07), { builtAt: LATER, salt: id('ash salt 1') })
    // The mandate allowing Ashgrove once has to hold the agent to its reserve, as it did before.
    const loose = {
      ...terms,
      budget: undefined,
      alternatives: [
        { ...alternative(ash), buyer: { ...narrow(ash), capOpenReserves: usd(1000) } },
      ],
    }
    expect(setupBookingRefreshProblem(loose, next, at)?.code).toBe('setup.terms_invalid')
    // The ceilings hold the refreshed option too.
    const tight = { ...NO_SETUP_CEILINGS, capPerCommitment: usd(10) }
    expect(
      setupBookingRefreshProblem({ ...terms, budget: undefined }, next, { ...at, ceilings: tight })
        ?.code,
    ).toBe('setup.over_ceiling')
    // Another price for the option is refused as any refresh's would be.
    const cheaper = await quoted(ashgrove, usd(2), { builtAt: LATER, salt: id('ash salt 1') })
    expect(setupBookingRefreshProblem({ ...terms, budget: undefined }, cheaper, at)?.code).toBe(
      'setup.refresh_mismatch',
    )
  })

  it("names the option the page asked to refresh, only while it's wanted", () => {
    expect(
      setupBookingRefreshStandingJson.safeParse({
        revision: 0,
        wanted: true,
        option: ash.commitmentId,
      }).success,
    ).toBe(true)
    expect(
      setupBookingRefreshStandingJson.safeParse({
        revision: 0,
        wanted: false,
        option: ash.commitmentId,
      }).success,
    ).toBe(false)
    expect(setupBookingRefreshStandingJson.safeParse({ revision: 0, wanted: false }).success).toBe(
      true,
    )
  })
})

describe("withdrawing an option's firm quote ask", () => {
  it('says nothing, goes to a route of its own, and reads back withdrawn', () => {
    expect(firmQuoteWithdrawalJson.safeParse({}).success).toBe(true)
    expect(firmQuoteWithdrawalJson.safeParse({ reason: 'x' }).success).toBe(false)
    const rid = 'ef'.repeat(16)
    expect(SANDBOX_PATHS.firmQuoteWithdrawal(rid)).toBe(`/v1/sandbox/firm-quotes/${rid}/withdrawal`)
    const ask = tinder.quote?.signed.message as FirmQuote
    const standing = {
      id: rid,
      buyerKey: agent.address,
      seller: TINDERBROOK,
      ask: wire({
        offer: tinderbrook,
        quantity: 192,
        unitPrice: usd(1.84),
        leadTime: HOUR,
        builtAt: NOW,
        commitmentId: ask.commitmentId,
        salt: ask.salt,
      }),
      expiresAt: String(NOW + 120n),
      answer: { kind: 'withdrawn' },
    }
    expect(firmQuoteAskStandingJson.safeParse(standing).success).toBe(true)
  })
})

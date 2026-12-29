import { zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_LIFETIMES,
  type ApprovalRequest,
  approvalBasisHash,
  approvalDecisionTypedData,
  approvalExpiresAt,
  approvalTermsHash,
  parseApprovalRequest,
} from './approval-request.js'
import { validateMandate } from './mandate.js'
import { sandboxBusinessId } from './sandbox.js'
import { sellerMandateTermsOf } from './seller-mandate.js'
import {
  type SetupApproval,
  type SetupRequest,
  setupApprovalProblem,
  setupBuyerMandateJson,
  setupHash,
  setupIdOf,
} from './setup-approval.js'
import {
  NO_SETUP_CEILINGS,
  parseSetupCeilings,
  SETUP_LIFETIME,
  type SetupApproved,
  type SetupCeilings,
  type SetupTerms,
  setupApprovedHash,
  setupApprovedJson,
  setupApprovedProblem,
  setupAskJson,
  setupBusinessName,
  setupCeilingProblem,
  setupDailyLimitProblem,
  setupKeyLimitProblem,
  setupTermsProblem,
} from './setup-request.js'
import { demoMandate, demoSellerMandate, id, NOW, newKey } from './test-helpers.js'
import { toWire } from './wire.js'

const agent = newKey()
const signer = newKey()
const account = newKey()
const DAY = 86_400n

const buyer: SetupTerms['buyer'] & object = {
  suppliers: ['sandbox-gpu'],
  capPerCommitment: 50_000_000n,
  capOpenReserves: 200_000_000n,
  pricePeriodLimit: null,
  expiry: NOW + 30n * DAY,
}
const seller = sellerMandateTermsOf({
  ...demoSellerMandate(account.address, signer.address),
  signingKey: signer.address.toLowerCase() as `0x${string}`,
  expiry: NOW + 30n * DAY,
})
const reasons = {
  buyer: {
    suppliers: 'The task books GPUs from the demo supplier',
    capPerCommitment: 'One training run costs about $40',
    capOpenReserves: 'At most four runs are open at once',
    expiry: 'The project ends within the month',
  },
  seller: null,
}
const terms = {
  business: { legalName: 'Acme Robotics', country: 'JP' },
  label: 'Research agent',
  chainId: 42431,
  buyer,
  seller: null,
  reasons,
} satisfies SetupTerms
const checks = { agentKey: agent.address, now: NOW, ceilings: NO_SETUP_CEILINGS }

const request: SetupRequest = {
  id: 'cd'.repeat(16),
  kind: 'setup',
  businessId: null,
  agentKey: agent.address.toLowerCase() as `0x${string}`,
  terms,
  reason: 'new_business',
  basis: { mandate: null },
  requestedAt: NOW,
  expiresAt: NOW + SETUP_LIFETIME,
  status: { state: 'waiting' },
}

describe("a setup's ask", () => {
  const ask = { terms: toWire(terms), reason: 'new_business', signingKeyProof: null }

  it('takes a buyer, a seller or both, each with its reasons', () => {
    expect(setupAskJson.safeParse(ask).success).toBe(true)
    const both = {
      terms: toWire({
        ...terms,
        seller,
        reasons: { ...reasons, seller: { terms: 'It sells eval runs' } },
      }),
      reason: 'new_business',
      signingKeyProof: '0x1234',
    }
    expect(setupAskJson.safeParse(both).success).toBe(true)
    const sellerOnly = {
      ...both,
      terms: toWire({
        ...terms,
        buyer: null,
        seller,
        reasons: { buyer: null, seller: { terms: 'It sells eval runs' } },
      }),
    }
    expect(setupAskJson.safeParse(sellerOnly).success).toBe(true)
  })

  it('refuses a setup that proposes no mandate', () => {
    const none = toWire({ ...terms, buyer: null, reasons: { buyer: null, seller: null } })
    expect(setupAskJson.safeParse({ ...ask, terms: none }).success).toBe(false)
  })

  it('keeps one reason for each limit, apart from the limits, and none for one not proposed', () => {
    const missing = { ...reasons.buyer, expiry: undefined }
    expect(
      setupAskJson.safeParse({
        ...ask,
        terms: toWire({ ...terms, reasons: { buyer: missing, seller: null } }),
      }).success,
    ).toBe(false)
    const extra = { ...reasons.buyer, pricePeriodLimit: 'No period limit was proposed' }
    expect(
      setupAskJson.safeParse({
        ...ask,
        terms: toWire({ ...terms, reasons: { buyer: extra, seller: null } }),
      }).success,
    ).toBe(false)
    const withPeriod = toWire({
      ...terms,
      buyer: { ...buyer, pricePeriodLimit: { amount: 100_000_000n, period: DAY } },
      reasons: { buyer: extra, seller: null },
    })
    expect(setupAskJson.safeParse({ ...ask, terms: withPeriod }).success).toBe(true)
  })

  it("holds each reason to one line of plain text, so it can't pose as the card's own words", () => {
    for (const bad of [
      '',
      ' padded',
      'two\nlines',
      'says "approve"',
      'hidden‮mark',
      'x'.repeat(161),
    ]) {
      const r = { ...reasons.buyer, suppliers: bad }
      expect(
        setupAskJson.safeParse({
          ...ask,
          terms: toWire({ ...terms, reasons: { buyer: r, seller: null } }),
        }).success,
      ).toBe(false)
    }
  })

  it("holds a new business's name and the agent's name to the rules for new ones", () => {
    const named = (legalName: string) =>
      toWire({ ...terms, business: { legalName, country: 'JP' } })
    expect(setupAskJson.safeParse({ ...ask, terms: named('Acme "Avow" Ltd') }).success).toBe(false)
    expect(setupAskJson.safeParse({ ...ask, terms: named('x'.repeat(121)) }).success).toBe(false)
    expect(
      setupAskJson.safeParse({ ...ask, terms: toWire({ ...terms, label: 'a‮b' }) }).success,
    ).toBe(false)
    expect(
      setupAskJson.safeParse({
        ...ask,
        terms: toWire({ ...terms, business: { legalName: 'Acme', country: 'jp' } }),
      }).success,
    ).toBe(false)
  })

  it("takes a setup that leaves out the business's name, its country or both", () => {
    for (const business of [{}, { legalName: 'Acme Robotics' }, { country: 'JP' }]) {
      const read = setupAskJson.safeParse({ ...ask, terms: toWire({ ...terms, business }) })
      expect(read.success).toBe(true)
      // What the agent left out stays left out, so no reader takes a default for its person's word.
      expect(read.data?.terms.business).toEqual(business)
      const held = parseApprovalRequest(toWire({ ...request, terms: { ...terms, business } }))
      expect(held.ok && held.value.kind === 'setup' && held.value.terms.business).toEqual(business)
    }
    for (const business of [{ legalName: '' }, { country: null }, { country: 'jp' }]) {
      const bad = { ...(ask.terms as object), business }
      expect(setupAskJson.safeParse({ ...ask, terms: bad }).success).toBe(false)
    }
  })

  it('hashes a setup that names both exactly as before either could be left out', () => {
    const fixed = {
      ...terms,
      buyer: { ...buyer, expiry: 1_800_000_000n },
      reasons: {
        buyer: {
          suppliers: 'It books GPUs',
          capPerCommitment: 'One run costs about $40',
          capOpenReserves: 'Four runs at once',
          expiry: 'The project ends then',
        },
        seller: null,
      },
    }
    const hashOf = (business: object) => {
      const { reason, terms: read } = setupAskJson.parse({
        ...ask,
        terms: toWire({ ...fixed, business }),
      })
      return approvalTermsHash({ kind: 'setup', reason, terms: read })
    }
    // Read from the release before this change, for the same terms.
    expect(hashOf(terms.business)).toBe(
      '0x60824ed790c0652b94ad8a3d24d4f0b9fcca2db205cc6721bed7836cb4beccf3',
    )
    expect(hashOf({})).not.toBe(hashOf(terms.business))
  })

  it('takes no country off the list, and still reads a request held from before it', () => {
    for (const country of ['ZZ', 'UK', 'EU']) {
      const business = { legalName: 'Acme Robotics', country }
      const asked = { ...ask, terms: toWire({ ...terms, business }) }
      expect(setupAskJson.safeParse(asked).success, country).toBe(false)
      const held = parseApprovalRequest(toWire({ ...request, terms: { ...terms, business } }))
      expect(held.ok, country).toBe(true)
    }
  })

  it("keeps the name and country required beside a seller's mandate", () => {
    const sells = (business: object) =>
      setupAskJson.safeParse({
        terms: toWire({
          ...terms,
          business,
          seller,
          reasons: { ...reasons, seller: { terms: 'It sells eval runs' } },
        }),
        reason: 'new_business',
        signingKeyProof: '0x1234',
      }).success
    expect(sells(terms.business)).toBe(true)
    expect(sells({ legalName: 'Acme Robotics' })).toBe(false)
    expect(sells({ country: 'JP' })).toBe(false)
    expect(sells({})).toBe(false)
  })

  it("names the business as its agent did, or by the setup page's default", () => {
    expect(setupBusinessName(request)).toBe('Acme Robotics')
    const unnamed = { ...request, terms: { ...terms, business: { country: 'JP' } } }
    expect(setupBusinessName(unnamed)).toBe('Test business CDCD')
  })

  it("asks for a signing key's proof exactly when it proposes a seller's mandate", () => {
    expect(setupAskJson.safeParse({ ...ask, signingKeyProof: '0x1234' }).success).toBe(false)
    const withSeller = toWire({
      ...terms,
      seller,
      reasons: { ...reasons, seller: { terms: 'Sells runs' } },
    })
    expect(setupAskJson.safeParse({ ...ask, terms: withSeller }).success).toBe(false)
  })
})

describe("a setup's mandates", () => {
  it('stand when each limit can', () => {
    expect(setupTermsProblem(terms, checks)).toBeNull()
    expect(setupTermsProblem({ buyer, seller }, checks)).toBeNull()
  })

  it("refuses a price for one booking above its limit over a period, as the mandate's own check does", () => {
    const priced = (priceLimit: bigint, amount: bigint) => ({
      ...buyer,
      priceLimit,
      pricePeriodLimit: { amount, period: 7n * DAY },
    })
    /** The mandate that carries these limits out, as the agent enrolls with it. */
    const enrolled = (b: ReturnType<typeof priced>) =>
      validateMandate({
        ...demoMandate(account.address, agent.address),
        capPerCommitment: b.capPerCommitment,
        capOpenReserves: b.capOpenReserves,
        priceCapPerCommitment: b.priceLimit,
        pricePeriodLimit: b.pricePeriodLimit,
      })
    const problem = (b: ReturnType<typeof priced>) =>
      setupTermsProblem({ buyer: b, seller: null }, checks)
    // $500 a booking and $400 in any 7 days: a mandate no agent could enroll with.
    const over = priced(500_000_000n, 400_000_000n)
    expect(enrolled(over)).toBe('mandate.invalid')
    expect(problem(over)).toEqual({
      code: 'setup.terms_invalid',
      detail: 'The most for one booking is no more than the limit over 7 days',
    })
    // The same figure for both stands, and so does a price limit with no limit over a period.
    const even = priced(400_000_000n, 400_000_000n)
    expect(enrolled(even)).toBeNull()
    expect(problem(even)).toBeNull()
    expect(
      setupTermsProblem({ buyer: { ...buyer, priceLimit: 500_000_000n }, seller: null }, checks),
    ).toBeNull()
  })

  it('refuse a limit of zero, more for one than at once, or an end already past', () => {
    const code = (b: typeof buyer) => setupTermsProblem({ buyer: b, seller: null }, checks)?.code
    expect(code({ ...buyer, capPerCommitment: 0n })).toBe('setup.terms_invalid')
    expect(code({ ...buyer, capPerCommitment: buyer.capOpenReserves + 1n })).toBe(
      'setup.terms_invalid',
    )
    expect(code({ ...buyer, expiry: NOW })).toBe('setup.terms_invalid')
    expect(code({ ...buyer, pricePeriodLimit: { amount: 0n, period: DAY } })).toBe(
      'setup.terms_invalid',
    )
  })

  it("refuse a seller's mandate on the agent's own key", () => {
    const own = { ...seller, signingKey: agent.address.toLowerCase() as `0x${string}` }
    expect(setupTermsProblem({ buyer: null, seller: own }, checks)?.code).toBe(
      'setup.terms_invalid',
    )
  })

  it('are held to the ceilings the deployment passes, the one hook for them', () => {
    const ceilings = { ...NO_SETUP_CEILINGS, capOpenReserves: 100_000_000n }
    expect(setupTermsProblem(terms, { ...checks, ceilings })?.code).toBe('setup.over_ceiling')
    const shortLived = { ...NO_SETUP_CEILINGS, lifetime: 7n * DAY }
    expect(setupTermsProblem(terms, { ...checks, ceilings: shortLived })?.code).toBe(
      'setup.over_ceiling',
    )
    const small = { ...NO_SETUP_CEILINGS, maxOutstanding: 1n }
    expect(setupTermsProblem({ buyer: null, seller }, { ...checks, ceilings: small })?.code).toBe(
      'setup.over_ceiling',
    )
  })

  it('name the ceiling each refusal passed, for every limit a setup carries', () => {
    const detail = (ceilings: Partial<SetupCeilings>, t = { buyer, seller }) =>
      setupCeilingProblem(t, { now: NOW, ceilings: { ...NO_SETUP_CEILINGS, ...ceilings } })?.detail
    expect(detail({ capPerCommitment: buyer.capPerCommitment - 1n })).toMatch(/one commitment/)
    expect(detail({ capPerCommitment: 1_000_000n })).toContain('$1')
    expect(detail({ capOpenReserves: 100_000_000n })).toContain('$100 a setup')
    expect(detail({ lifetime: DAY })).toContain('1 day')
    expect(detail({ maxOrderValue: 1n })).toMatch(/one order/)
    expect(detail({ maxOutstanding: 1n })).toMatch(/promised at once/)
    expect(detail({ sellerLifetime: 2n * DAY })).toContain(
      "seller's mandate runs longer than the 2 days",
    )
    // At the ceiling itself, every limit stands.
    const exact: SetupCeilings = {
      capPerCommitment: buyer.capPerCommitment,
      capOpenReserves: buyer.capOpenReserves,
      lifetime: buyer.expiry - NOW,
      dailyLimit: 1n,
      maxOrderValue: seller.maxOrderValue,
      maxOutstanding: seller.maxOutstanding,
      sellerLifetime: seller.expiry - NOW,
    }
    expect(setupCeilingProblem({ buyer, seller }, { now: NOW, ceilings: exact })).toBeNull()
  })

  it('count a lifetime to the end of the UTC day it falls on, as a setup names its end', () => {
    const ceilings = { ...NO_SETUP_CEILINGS, lifetime: 90n * DAY, sellerLifetime: 90n * DAY }
    // Ten in the morning, UTC, and an end on the ninetieth day after, at its last second.
    const now = (NOW / DAY) * DAY + 10n * 3600n
    const lastDay = (now / DAY + 91n) * DAY - 1n
    const at = (expiry: bigint) =>
      setupCeilingProblem(
        { buyer: { ...buyer, expiry }, seller: { ...seller, expiry } },
        { now, ceilings },
      )
    expect(at(lastDay)).toBeNull()
    expect(at(lastDay + 1n)?.detail).toContain('longer than the 90 days')
    const hours = { ...NO_SETUP_CEILINGS, lifetime: 36n * 3600n }
    expect(
      setupCeilingProblem({ buyer, seller: null }, { now: NOW, ceilings: hours })?.detail,
    ).toContain('the 36 hours a setup')
  })

  it('hold a daily limit the page sets to the daily ceiling, on its own', () => {
    const ceilings = { ...NO_SETUP_CEILINGS, dailyLimit: 1_000_000_000n }
    expect(setupDailyLimitProblem(1_000_000_000n, ceilings)).toBeNull()
    expect(setupDailyLimitProblem(1_000_000_001n, ceilings)?.detail).toBe(
      "The agent's key moves more in a day than the $1,000 a setup may allow here",
    )
    expect(setupDailyLimitProblem(10n ** 18n, NO_SETUP_CEILINGS)).toBeNull()
  })

  it('come after the checks of whether a mandate can stand at all', () => {
    const ceilings = { ...NO_SETUP_CEILINGS, capOpenReserves: 1n }
    const broken = { buyer: { ...buyer, capPerCommitment: 0n }, seller: null }
    expect(setupTermsProblem(broken, { ...checks, ceilings })?.code).toBe('setup.terms_invalid')
  })

  it("hold the key's payment limits to the daily ceiling over a day or more", () => {
    const ceilings = { ...NO_SETUP_CEILINGS, dailyLimit: 1_000_000_000n }
    expect(setupKeyLimitProblem([{ amount: 1_000_000_000n, period: DAY }], ceilings)).toBeNull()
    expect(setupKeyLimitProblem([{ amount: 1_000_000_001n, period: DAY }], ceilings)?.code).toBe(
      'setup.over_ceiling',
    )
    expect(setupKeyLimitProblem([{ amount: 1n, period: DAY - 1n }], ceilings)?.code).toBe(
      'setup.over_ceiling',
    )
    expect(setupKeyLimitProblem([{ amount: 10n ** 18n, period: 1n }], NO_SETUP_CEILINGS)).toBeNull()
  })

  it('read back from the form a deployment publishes them in, every field named', () => {
    const ceilings: SetupCeilings = { ...NO_SETUP_CEILINGS, capPerCommitment: 5n, lifetime: DAY }
    expect(parseSetupCeilings(toWire(ceilings))).toEqual({ ok: true, value: ceilings })
    const { lifetime: _gone, ...missing } = toWire(ceilings) as Record<string, unknown>
    expect(parseSetupCeilings(missing).ok).toBe(false)
    expect(parseSetupCeilings({ ...(toWire(ceilings) as object), extra: null }).ok).toBe(false)
  })
})

describe('what the person approves', () => {
  const approved: SetupApproved = { business: terms.business, buyer, seller: null }

  it('may change any limit, the name included, and is held to the same checks', () => {
    const changed = { ...approved, buyer: { ...buyer, capOpenReserves: 100_000_000n } }
    expect(setupApprovedProblem(terms, changed, checks)).toBeNull()
    const renamed = { ...approved, business: { legalName: 'Acme Robotics KK', country: 'JP' } }
    expect(setupApprovedProblem(terms, renamed, checks)).toBeNull()
    const broken = { ...approved, buyer: { ...buyer, capPerCommitment: 0n } }
    expect(setupApprovedProblem(terms, broken, checks)?.code).toBe('setup.terms_invalid')
  })

  it('takes no country off the list, and still reads an approval kept from before it', () => {
    for (const country of ['ZZ', 'UK', 'EU']) {
      const named = { ...approved, business: { ...approved.business, country } }
      expect(setupApprovedProblem(terms, named, checks), country).toEqual({
        code: 'setup.terms_invalid',
        detail:
          "The business's country has to be two capital letters that name a country, such as JP, or GB for the United Kingdom",
      })
      expect(setupApprovedJson.safeParse(toWire(named)).success, country).toBe(true)
    }
    const british = { ...approved, business: { ...approved.business, country: 'GB' } }
    expect(setupApprovedProblem(terms, british, checks)).toBeNull()
  })

  it('names the business and its country, whatever the agent left out', () => {
    const unnamed = { ...terms, business: {} }
    expect(setupApprovedProblem(unnamed, approved, checks)).toBeNull()
    expect(setupApprovedJson.safeParse(toWire(approved)).success).toBe(true)
    for (const business of [{}, { legalName: 'Acme Robotics' }, { country: 'JP' }]) {
      const wire = toWire({ ...approved, business })
      expect(setupApprovedJson.safeParse(wire).success).toBe(false)
    }
  })

  it('approves each mandate on its own terms, and never one nobody proposed', () => {
    const both = { ...terms, seller }
    expect(setupApprovedProblem(both, { ...approved, seller: null }, checks)).toBeNull()
    expect(setupApprovedProblem(both, { ...approved, buyer: null, seller }, checks)).toBeNull()
    expect(setupApprovedProblem(terms, { ...approved, seller }, checks)?.code).toBe(
      'setup.approval_mismatch',
    )
  })

  it('keeps the signing key the agent proved it holds', () => {
    const other = { ...seller, signingKey: newKey().address.toLowerCase() as `0x${string}` }
    expect(
      setupApprovedProblem({ ...terms, seller }, { ...approved, seller: other }, checks)?.code,
    ).toBe('setup.approval_mismatch')
  })
})

describe("a setup's record", () => {
  it('reads back from the wire, naming no business while it waits', () => {
    expect(parseApprovalRequest(toWire(request))).toEqual({ ok: true, value: request })
  })

  it('names the business it made exactly once it is active', () => {
    const wire = toWire(request) as Record<string, unknown>
    const active = { ...wire, status: { state: 'active', at: '1', transaction: null } }
    expect(parseApprovalRequest(active).ok).toBe(false)
    expect(
      parseApprovalRequest({ ...active, businessId: sandboxBusinessId(account.address) }).ok,
    ).toBe(true)
    expect(parseApprovalRequest({ ...wire, businessId: 'sandbox-x' }).ok).toBe(false)
  })

  it('is never declined, and only a setup is ever cancelled', () => {
    const wire = toWire(request) as Record<string, unknown>
    expect(parseApprovalRequest({ ...wire, status: { state: 'declined', at: '1' } }).ok).toBe(false)
    expect(parseApprovalRequest({ ...wire, status: { state: 'cancelled', at: '1' } }).ok).toBe(true)
    const raise: ApprovalRequest = {
      ...request,
      kind: 'raise_limit',
      businessId: 'sandbox-test',
      terms: { limit: 'per_commitment', from: 1n, to: 2n },
      reason: 'over_commitment_limit',
      basis: { mandate: id('mandate') },
    }
    const cancelled = { ...(toWire(raise) as object), status: { state: 'cancelled', at: '1' } }
    expect(parseApprovalRequest(cancelled).ok).toBe(false)
  })

  it('lapses within its short lifetime, and no decision approves or declines it', () => {
    expect(APPROVAL_LIFETIMES.setup).toBe(SETUP_LIFETIME)
    expect(approvalExpiresAt({ kind: 'setup' }, NOW)).toBe(NOW + SETUP_LIFETIME)
    const d = { chainId: 42431, verifyingContract: account.address }
    for (const decision of ['approve', 'decline'] as const) {
      expect(() =>
        approvalDecisionTypedData(request, { businessId: 'sandbox-x', decision }, d),
      ).toThrow()
    }
  })
})

describe("a setup's approval", () => {
  const approved: SetupApproved = { business: terms.business, buyer, seller: null }
  const approval: SetupApproval = {
    requestId: `0x${request.id}`,
    agentKey: agent.address,
    account: account.address,
    legalName: 'Acme Robotics',
    country: 'JP',
    proposal: approvalTermsHash(request),
    basis: approvalBasisHash(request),
    approved: setupApprovedHash(approved),
    buyerMandate: id('buyer mandate'),
    sellerMandate: zeroHash,
    challenge: id('challenge'),
    session: id('session'),
    expiry: NOW + 600n,
  }
  const c = { now: NOW, ceilings: NO_SETUP_CEILINGS }

  it('approves the setup as the card showed it', () => {
    expect(setupApprovalProblem(request, approval, approved, c)).toBeNull()
  })

  it('binds one request, one agent key, the proposal shown and the basis it was asked against', () => {
    const mismatch = (a: Partial<SetupApproval>) =>
      setupApprovalProblem(request, { ...approval, ...a }, approved, c)?.code
    expect(mismatch({ requestId: `0x${'ef'.repeat(16)}` })).toBe('setup.approval_mismatch')
    expect(mismatch({ agentKey: newKey().address })).toBe('setup.approval_mismatch')
    expect(mismatch({ proposal: id('another proposal') })).toBe('setup.approval_mismatch')
    expect(mismatch({ basis: id('another basis') })).toBe('setup.approval_mismatch')
    expect(mismatch({ session: zeroHash })).toBe('setup.approval_mismatch')
  })

  it('needs a fresh review when anything changes after the card was shown', () => {
    // A request whose proposal changed, even only in a reason, no longer matches the approval.
    const reworded: SetupRequest = {
      ...request,
      terms: { ...terms, reasons: { ...reasons, buyer: { ...reasons.buyer, expiry: 'Longer' } } },
    }
    expect(setupApprovalProblem(reworded, approval, approved, c)?.code).toBe(
      'setup.approval_mismatch',
    )
    // Limits other than the ones the approval names are refused, so the page can't send others.
    const wider = { ...approved, buyer: { ...buyer, capOpenReserves: 900_000_000n } }
    expect(setupApprovalProblem(request, approval, wider, c)?.code).toBe('setup.approval_mismatch')
    // The name and country are the approved ones.
    expect(
      setupApprovalProblem(request, { ...approval, legalName: 'Other' }, approved, c)?.code,
    ).toBe('setup.approval_mismatch')
  })

  it("never names the agent's own key or the seller's signing key as the account", () => {
    expect(
      setupApprovalProblem(request, { ...approval, account: agent.address }, approved, c)?.code,
    ).toBe('setup.approval_mismatch')
    const withSeller: SetupRequest = {
      ...request,
      terms: { ...terms, seller, reasons: { ...reasons, seller: { terms: 'Sells runs' } } },
    }
    const both = { ...approved, seller }
    const a = {
      ...approval,
      proposal: approvalTermsHash(withSeller),
      approved: setupApprovedHash(both),
      sellerMandate: id('seller'),
      account: signer.address,
    }
    expect(setupApprovalProblem(withSeller, a, both, c)?.code).toBe('setup.approval_mismatch')
  })

  it("names a mandate's hash exactly when that mandate was approved", () => {
    expect(
      setupApprovalProblem(request, { ...approval, buyerMandate: zeroHash }, approved, c)?.code,
    ).toBe('setup.approval_mismatch')
    expect(
      setupApprovalProblem(request, { ...approval, sellerMandate: id('seller') }, approved, c)
        ?.code,
    ).toBe('setup.approval_mismatch')
  })
})

describe("a setup's link", () => {
  it('names the request and nothing else', () => {
    expect(setupHash(request.id)).toBe(`#setup-${request.id}`)
    expect(setupIdOf(setupHash(request.id))).toBe(request.id)
    expect(setupIdOf(`#sign-${request.id}`)).toBeNull()
    expect(setupIdOf('#setup-../../x')).toBeNull()
    expect(() => setupHash('not-an-id')).toThrow()
  })
})

describe("a setup's completion, read at the boundary", () => {
  const LOCK = `0x${'10'.repeat(20)}` as const
  const TX = id('the setup transaction')
  const mandate = {
    mandateId: id('m'),
    businessId: 'sandbox-x',
    agentId: 'agt',
    account: account.address,
    agentKey: agent.address,
    actions: ['reserve'],
    currency: 'USD',
    capPerCommitment: '50000000',
    capOpenReserves: '200000000',
    suppliers: ['sandbox-gpu'],
    categories: ['compute'],
    paymentLimits: [{ token: `0x${'20'.repeat(20)}`, amount: '1', period: '86400' }],
    approvalRule: { kind: 'never' },
    expiry: String(NOW + DAY),
    nonce: '1',
  }
  const envelope = {
    type: 'Mandate',
    schemaVersion: '1',
    chainId: 42431,
    lock: LOCK,
    message: mandate,
  }
  const read = (buyer: unknown) => setupBuyerMandateJson.safeParse(buyer).success

  it('takes a first mandate the transaction that put the key on authorized', () => {
    expect(read({ mandate: { ...envelope, authorizedIn: TX }, keyAuthorizedIn: TX })).toBe(true)
  })

  it('refuses a signed mandate, since it shows no key on the chain', () => {
    expect(read({ mandate: { ...envelope, signature: '0x1234' }, keyAuthorizedIn: TX })).toBe(false)
  })

  it('refuses another transaction, a replacement, or the wrong version', () => {
    expect(read({ mandate: { ...envelope, authorizedIn: TX }, keyAuthorizedIn: id('other') })).toBe(
      false,
    )
    const replacing = { ...mandate, replaces: id('older') }
    expect(
      read({
        mandate: { ...envelope, schemaVersion: '2', message: replacing, authorizedIn: TX },
        keyAuthorizedIn: TX,
      }),
    ).toBe(false)
    expect(
      read({ mandate: { ...envelope, schemaVersion: '9', authorizedIn: TX }, keyAuthorizedIn: TX }),
    ).toBe(false)
  })
})

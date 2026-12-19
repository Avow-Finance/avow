import { describe, expect, it } from 'vitest'
import { parseAgentRequest, parseOpenAgentRequest } from './agent-connect.js'
import { approvalTermsHash } from './approval-request.js'
import { canonicalJson } from './canonical.js'
import { sellerMandateTermsOf } from './seller-mandate.js'
import { mandateCarriesSetupBuyer } from './setup-approval.js'
import {
  agentProposalJson,
  isTrialProposal,
  SETUP_SUPPLIERS_MAX,
  TRIAL_BUYER_REASONS,
  TRIAL_CAP_OPEN_RESERVES,
  TRIAL_CAP_PER_COMMITMENT,
  trialExpiry,
  trialProposal,
} from './setup-proposal.js'
import { setupApprovedHash, setupApprovedJson, setupAskJson } from './setup-request.js'
import { demoMandate, demoSellerMandate, NOW, newKey } from './test-helpers.js'
import { toWire } from './wire.js'

const DAY = 86_400n

// A setup as an agent proposed one before categories existed. The bytes and hashes below were
// worked out from the spec as it stood then, so they pin that leaving categories out changes none.
const buyer = {
  suppliers: ['sandbox-gpu'],
  capPerCommitment: 50_000_000n,
  capOpenReserves: 200_000_000n,
  pricePeriodLimit: null,
  expiry: 1_782_592_000n,
}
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
}
const ask = (t: unknown) => ({ terms: t, reason: 'new_business', signingKeyProof: null })

const PINNED_TERMS =
  '{"business":{"country":"JP","legalName":"Acme Robotics"},"buyer":{"capOpenReserves":"200000000","capPerCommitment":"50000000","expiry":"1782592000","pricePeriodLimit":null,"suppliers":["sandbox-gpu"]},"chainId":42431,"label":"Research agent","reasons":{"buyer":{"capOpenReserves":"At most four runs are open at once","capPerCommitment":"One training run costs about $40","expiry":"The project ends within the month","suppliers":"The task books GPUs from the demo supplier"},"seller":null},"seller":null}'
const PINNED_PROPOSAL = '0x2fe141333237228d43e9d29dc1a508c469813e19a2a58c7adaf4d00a7f3b442f'
const PINNED_APPROVED = '0x9de9b22370d44af633198aeb91ae6a22a4f065c59a3d2ddc568f78340fe187a1'
const PINNED_PERIOD_PROPOSAL = '0xf6d6adab755863b4450c03fc05e22482b1163509b21129e098adf2b26f09b7b9'

describe('a setup proposal without categories', () => {
  it('reads, writes and hashes byte for byte as before categories existed', () => {
    const read = setupAskJson.parse(ask(toWire(terms)))
    expect(read.terms.buyer && 'categories' in read.terms.buyer).toBe(false)
    expect(canonicalJson(read.terms)).toBe(PINNED_TERMS)
    expect(approvalTermsHash({ kind: 'setup', reason: 'new_business', terms: read.terms })).toBe(
      PINNED_PROPOSAL,
    )
    const approved = setupApprovedJson.parse(
      toWire({ business: terms.business, buyer, seller: null }),
    )
    expect(setupApprovedHash(approved)).toBe(PINNED_APPROVED)
  })

  it('hashes a limit over a period as before categories existed', () => {
    const withPeriod = {
      ...terms,
      buyer: { ...buyer, pricePeriodLimit: { amount: 5n, period: DAY } },
      reasons: { ...reasons, buyer: { ...reasons.buyer, pricePeriodLimit: 'x' } },
    }
    const read = setupAskJson.parse(ask(toWire(withPeriod)))
    expect(approvalTermsHash({ kind: 'setup', reason: 'new_business', terms: read.terms })).toBe(
      PINNED_PERIOD_PROPOSAL,
    )
  })

  it('hashes otherwise once it names categories', () => {
    const withCategories = {
      ...terms,
      buyer: { ...buyer, categories: ['service'] },
      reasons: { ...reasons, buyer: { ...reasons.buyer, categories: 'It orders test services' } },
    }
    const read = setupAskJson.parse(ask(toWire(withCategories)))
    expect(read.terms.buyer?.categories).toEqual(['service'])
    expect(
      approvalTermsHash({ kind: 'setup', reason: 'new_business', terms: read.terms }),
    ).not.toBe(PINNED_PROPOSAL)
  })
})

describe("a proposed buyer's categories", () => {
  const withCategories = (categories: unknown, reason: string | null = 'Why these') =>
    ask(
      toWire({
        ...terms,
        buyer: { ...buyer, categories },
        reasons: {
          ...reasons,
          buyer: { ...reasons.buyer, ...(reason === null ? {} : { categories: reason }) },
        },
      }),
    )

  it('takes compute, compute-job and service, each once and in that order', () => {
    for (const ok of [
      ['compute'],
      ['service'],
      ['compute-job'],
      ['compute', 'service'],
      ['compute', 'compute-job', 'service'],
    ]) {
      expect(setupAskJson.safeParse(withCategories(ok)).success, ok.join()).toBe(true)
    }
  })

  it('refuses an empty list, an unknown category, one twice or out of order', () => {
    for (const bad of [[], ['gpu'], ['service', 'service'], ['service', 'compute'], 'service']) {
      expect(setupAskJson.safeParse(withCategories(bad)).success, String(bad)).toBe(false)
    }
  })

  it('comes with a reason exactly when it names categories', () => {
    expect(setupAskJson.safeParse(withCategories(['service'], null)).success).toBe(false)
    const reasonAlone = ask(
      toWire({
        ...terms,
        reasons: { ...reasons, buyer: { ...reasons.buyer, categories: 'No categories here' } },
      }),
    )
    expect(setupAskJson.safeParse(reasonAlone).success).toBe(false)
  })

  it('holds the reason to the rule every reason keeps', () => {
    expect(setupAskJson.safeParse(withCategories(['service'], 'Says "trust me"')).success).toBe(
      false,
    )
  })

  it('needs the mandate that carries out an approval to commit to exactly those categories', () => {
    const account = newKey()
    const agent = newKey()
    const approved = { ...buyer, categories: ['compute' as const, 'service' as const] }
    const m = {
      ...demoMandate(account.address, agent.address),
      suppliers: buyer.suppliers,
      capPerCommitment: buyer.capPerCommitment,
      capOpenReserves: buyer.capOpenReserves,
      expiry: buyer.expiry,
    }
    expect(
      mandateCarriesSetupBuyer({ ...m, categories: ['service', 'compute'] }, approved, {}),
    ).toBe(true)
    expect(mandateCarriesSetupBuyer({ ...m, categories: ['compute'] }, approved, {})).toBe(false)
    // An approval that names no categories leaves them to the page, as before.
    expect(mandateCarriesSetupBuyer({ ...m, categories: ['compute'] }, buyer, {})).toBe(true)
  })
})

describe("an agent's proposal on its connect request", () => {
  const proposal = toWire({
    buyer: { ...buyer, categories: ['service'] },
    reasons: { ...reasons, buyer: { ...reasons.buyer, categories: 'It orders test services' } },
    seller: null,
  })

  it('rides beside the name, and a request without one reads as before', () => {
    const read = parseAgentRequest({ businessId: 'sandbox-ab', label: 'Research agent', proposal })
    expect(read?.proposal?.buyer?.capPerCommitment).toBe(50_000_000n)
    expect(read?.proposal?.buyer?.categories).toEqual(['service'])
    const plain = parseAgentRequest({ businessId: 'sandbox-ab', label: 'Research agent' })
    expect(plain).toEqual({ businessId: 'sandbox-ab', label: 'Research agent' })
    expect(parseOpenAgentRequest({ label: 'Research agent', proposal })?.proposal).toBeDefined()
  })

  it('refuses one that proposes nothing, misses a reason or carries a field it doesn’t know', () => {
    const none = { buyer: null, seller: null, reasons: { buyer: null, seller: null } }
    expect(parseAgentRequest({ businessId: 'sandbox-ab', label: 'a', proposal: none })).toBeNull()
    const noReason = toWire({ buyer, seller: null, reasons: { buyer: null, seller: null } })
    expect(parseOpenAgentRequest({ label: 'a', proposal: noReason })).toBeNull()
    expect(
      parseAgentRequest({
        businessId: 'sandbox-ab',
        label: 'a',
        proposal: { ...(proposal as object), chainId: 1 },
      }),
    ).toBeNull()
  })

  it("binds a proposed seller's mandate to the signing key the request names", () => {
    const account = newKey()
    const signer = newKey()
    const seller = sellerMandateTermsOf({
      ...demoSellerMandate(account.address, signer.address),
      expiry: NOW + 30n * DAY,
    })
    const selling = toWire({
      buyer: null,
      seller,
      reasons: { buyer: null, seller: { terms: 'It sells eval runs' } },
    })
    expect(agentProposalJson.safeParse(selling).success).toBe(true)
    expect(
      parseOpenAgentRequest({ label: 'Seller', signingKey: signer.address, proposal: selling })
        ?.proposal?.seller?.signingKey,
    ).toBe(signer.address.toLowerCase())
    expect(parseOpenAgentRequest({ label: 'Seller', proposal: selling })).toBeNull()
    expect(
      parseAgentRequest({
        businessId: 'sandbox-ab',
        label: 'Seller',
        signingKey: newKey().address,
        proposal: selling,
      }),
    ).toBeNull()
  })
})

describe("Avow's trial proposal", () => {
  const sellers = ['sandbox-aa', 'sandbox-bb', 'sandbox-gpu']

  it('asks for services and compute, $20 a commitment, $50 at once, for a week', () => {
    const t = trialProposal([...sellers, 'sandbox-aa'], NOW)
    expect(t.buyer).toEqual({
      suppliers: sellers,
      categories: ['compute', 'service'],
      capPerCommitment: 20_000_000n,
      capOpenReserves: 50_000_000n,
      pricePeriodLimit: null,
      expiry: trialExpiry(NOW),
    })
    expect(t.buyer.expiry % DAY).toBe(DAY - 1n)
    expect(t.buyer.expiry - NOW).toBeGreaterThan(7n * DAY - 1n)
    expect(t.buyer.expiry - NOW).toBeLessThan(8n * DAY)
    expect(t.reasons).toEqual(TRIAL_BUYER_REASONS)
    // Its reasons pass every rule an agent's own do.
    expect(
      agentProposalJson.safeParse(
        toWire({ ...t, seller: null, reasons: { buyer: t.reasons, seller: null } }),
      ).success,
    ).toBe(true)
  })

  it('names at least one test business and no more than a proposal holds', () => {
    expect(() => trialProposal([], NOW)).toThrow(RangeError)
    const many = Array.from({ length: SETUP_SUPPLIERS_MAX + 1 }, (_, i) => `sandbox-${i}`)
    expect(() => trialProposal(many, NOW)).toThrow(RangeError)
  })

  it('is recognised only when it is exactly the trial, so no agent passes off its own as Avow’s', () => {
    const t = trialProposal(sellers, NOW)
    const p = { buyer: t.buyer, seller: null, reasons: { buyer: t.reasons, seller: null } }
    const c = { now: NOW, testBusinesses: sellers }
    expect(isTrialProposal(p, c)).toBe(true)
    const off = {
      'a supplier that is no test business': {
        ...p,
        buyer: { ...t.buyer, suppliers: ['sandbox-evil'] },
      },
      'a larger limit': {
        ...p,
        buyer: { ...t.buyer, capOpenReserves: TRIAL_CAP_OPEN_RESERVES + 1n },
      },
      'a larger commitment': {
        ...p,
        buyer: { ...t.buyer, capPerCommitment: TRIAL_CAP_PER_COMMITMENT * 2n },
      },
      'a longer end': { ...p, buyer: { ...t.buyer, expiry: trialExpiry(NOW) + DAY } },
      'other categories': {
        ...p,
        buyer: {
          ...t.buyer,
          categories: ['compute', 'compute-job', 'service'] as (
            | 'compute'
            | 'compute-job'
            | 'service'
          )[],
        },
      },
      'a reason of its own': {
        ...p,
        reasons: { ...p.reasons, buyer: { ...t.reasons, capPerCommitment: 'Trust me' } },
      },
      'a limit over a period': {
        ...p,
        buyer: { ...t.buyer, pricePeriodLimit: { amount: 1n, period: DAY } },
      },
    }
    for (const [what, q] of Object.entries(off)) expect(isTrialProposal(q, c), what).toBe(false)
    expect(isTrialProposal(p, { now: t.buyer.expiry, testBusinesses: sellers })).toBe(false)
  })
})

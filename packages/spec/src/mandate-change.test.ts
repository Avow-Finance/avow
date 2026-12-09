import { describe, expect, it } from 'vitest'
import {
  approvalDecisionTypedData,
  approvalDecisionVersion,
  approvalTermsHash,
  changedMandate,
  parseApprovalAsk,
  parseApprovalRequest,
} from './approval-request.js'
import { mandateHash } from './eip712.js'
import {
  mandateChangeCeilingProblem,
  mandateChangeProblem,
  mandateChangeTermsJson,
} from './mandate-change.js'
import { NO_SETUP_CEILINGS } from './setup-request.js'
import { DOMAIN, demoMandate, NOW, newKey } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const DAY = 86_400n
const account = newKey()
const agent = newKey()
const current = { ...demoMandate(account.address, agent.address), categories: ['compute'] }
const held = current.suppliers[0] as string

const change = {
  suppliers: { add: ['sandbox-aa', 'sandbox-bb'], remove: [held] },
  categories: { from: ['compute'], to: ['compute', 'service'] },
  capPerCommitment: { from: current.capPerCommitment, to: current.capPerCommitment + 1n },
  reasons: {
    suppliers: 'The task moves to the test sellers',
    categories: 'It orders test services as well',
    capPerCommitment: 'One order costs a little more',
  },
}

describe('a change to a buyer’s mandate', () => {
  it('asks for several changes at once, each with its reason', () => {
    const ask = parseApprovalAsk({
      kind: 'mandate_change',
      terms: toWire(change),
      reason: 'other_limits',
    })
    expect(ask.ok).toBe(true)
  })

  it('refuses no change, a reason missing or extra, and a change that changes nothing', () => {
    const bad = {
      'no change': { reasons: {} },
      'a reason missing': { ...change, reasons: { ...change.reasons, categories: undefined } },
      'a reason extra': { ...change, reasons: { ...change.reasons, expiry: 'Why not' } },
      'the same limit': { ...change, capPerCommitment: { from: 5n, to: 5n } },
      'a supplier added and removed': { ...change, suppliers: { add: [held], remove: [held] } },
      'no supplier at all': { ...change, suppliers: { add: [], remove: [] } },
      'an unknown category': { ...change, categories: { from: [], to: ['gpu'] } },
      'a later end': {
        ...change,
        expiry: { from: NOW, to: NOW + DAY },
        reasons: { ...change.reasons, expiry: 'Longer' },
      },
      'a reason too long for one line': {
        ...change,
        reasons: { ...change.reasons, suppliers: 'x'.repeat(161) },
      },
      'a reason that reads as a quote': {
        ...change,
        reasons: { ...change.reasons, suppliers: 'Say "yes"' },
      },
    }
    for (const [what, terms] of Object.entries(bad)) {
      expect(mandateChangeTermsJson.safeParse(toWire(terms)).success, what).toBe(false)
    }
  })

  it('is held to the same ceilings as a setup, for each value that widens the mandate', () => {
    const ceilings = {
      ...NO_SETUP_CEILINGS,
      capPerCommitment: 3_000_000_000n,
      capOpenReserves: 10_000_000_000n,
      lifetime: 90n * DAY,
    }
    const c = { now: NOW, ceilings }
    const ask = (t: object) => mandateChangeTermsJson.parse(toWire(t))
    const small = { ...current, capPerCommitment: 1n, capOpenReserves: 1n }
    const atCeilings = ask({
      capPerCommitment: { from: 1n, to: 3_000_000_000n },
      capOpenReserves: { from: 1n, to: 10_000_000_000n },
      reasons: { capPerCommitment: 'Bigger orders', capOpenReserves: 'More at once' },
    })
    expect(mandateChangeCeilingProblem(small, atCeilings, c)).toBeNull()
    const perOne = ask({
      capPerCommitment: { from: 1n, to: 3_000_000_001n },
      reasons: { capPerCommitment: 'Bigger orders' },
    })
    expect(mandateChangeCeilingProblem(small, perOne, c)).toEqual({
      code: 'mandate_change.over_ceiling',
      detail: 'The most for one commitment is above the $3,000 a change may allow here',
    })
    const atOnce = ask({
      capOpenReserves: { from: 1n, to: 10_000_000_001n },
      reasons: { capOpenReserves: 'More at once' },
    })
    expect(mandateChangeCeilingProblem(small, atOnce, c)?.detail).toMatch(/held at once/)
    // A limit the console signed above a ceiling can always come down, even to a value still
    // above it, and a raise from there is refused.
    const signedAbove = {
      ...current,
      capPerCommitment: 20_000_000_000n,
      capOpenReserves: 40_000_000_000n,
      expiry: NOW + 400n * DAY,
    }
    const narrows = ask({
      capPerCommitment: { from: 20_000_000_000n, to: 15_000_000_000n },
      capOpenReserves: { from: 40_000_000_000n, to: 30_000_000_000n },
      expiry: { from: NOW + 400n * DAY, to: NOW + 100n * DAY },
      reasons: { capPerCommitment: 'Less', capOpenReserves: 'Less', expiry: 'Ends sooner' },
    })
    expect(mandateChangeCeilingProblem(signedAbove, narrows, c)).toBeNull()
    const widensFromAbove = ask({
      capPerCommitment: { from: 20_000_000_000n, to: 25_000_000_000n },
      reasons: { capPerCommitment: 'More' },
    })
    expect(mandateChangeCeilingProblem(signedAbove, widensFromAbove, c)?.code).toBe(
      'mandate_change.over_ceiling',
    )
    // A value the change leaves alone isn't asked for, so a mandate signed in the console above a
    // ceiling can still change something else.
    const suppliersOnly = ask({
      suppliers: { add: ['sandbox-aa'], remove: [] },
      reasons: { suppliers: 'A new seller' },
    })
    expect(mandateChangeCeilingProblem(signedAbove, suppliersOnly, c)).toBeNull()
  })

  it('applies only to the mandate it names the values of', () => {
    const terms = mandateChangeTermsJson.parse(toWire(change))
    expect(mandateChangeProblem(current, terms, NOW)).toBeNull()
    const other = { ...current, capPerCommitment: current.capPerCommitment + 7n }
    expect(mandateChangeProblem(other, terms, NOW)).toMatch(/most for one commitment/)
    const removesUnknown = mandateChangeTermsJson.parse(
      toWire({ ...change, suppliers: { add: [], remove: ['sandbox-zz'] } }),
    )
    expect(mandateChangeProblem(current, removesUnknown, NOW)).toMatch(/does not name/)
    // A mandate that names no supplier commits with any, so removing the last one is refused.
    const removesAll = mandateChangeTermsJson.parse(
      toWire({ suppliers: { add: [], remove: [held] }, reasons: { suppliers: 'Done with it' } }),
    )
    expect(mandateChangeProblem(current, removesAll, NOW)).toMatch(/every supplier/)
    // A limit over a period below the price limit for one commitment leaves a mandate that
    // can't stand.
    const priced = { ...current, priceCapPerCommitment: 500_000_000n }
    const tooTight = mandateChangeTermsJson.parse(
      toWire({
        pricePeriodLimit: { from: null, to: { amount: 100_000_000n, period: DAY } },
        reasons: { pricePeriodLimit: 'A week of orders' },
      }),
    )
    expect(mandateChangeProblem(priced, tooTight, NOW)).toMatch(/can't stand/)
  })

  it('is carried out by exactly its changes and nothing else', () => {
    const terms = mandateChangeTermsJson.parse(toWire(change))
    const basis = {
      mandate: mandateHash(current, DOMAIN),
      added: [
        { supplier: newKey().address.toLowerCase(), supplierChanges: 0n },
        { supplier: newKey().address.toLowerCase(), supplierChanges: 2n },
      ],
    }
    const read = parseApprovalRequest(
      toWire({
        id: 'ab'.repeat(16),
        kind: 'mandate_change',
        businessId: current.businessId,
        agentKey: agent.address.toLowerCase(),
        terms,
        reason: 'other_limits',
        basis,
        requestedAt: NOW,
        expiresAt: NOW + DAY,
        status: { state: 'waiting' },
      }),
    )
    expect(read.ok).toBe(true)
    if (!read.ok || read.value.kind !== 'mandate_change') return
    const next = changedMandate(current, read.value, DOMAIN)
    // Every field but the ones asked for, the nonce and what it replaces stays as it was.
    expect(next).toEqual({
      ...current,
      suppliers: ['sandbox-aa', 'sandbox-bb'],
      categories: ['compute', 'service'],
      capPerCommitment: current.capPerCommitment + 1n,
      nonce: current.nonce + 1n,
      replaces: basis.mandate,
    })
    // A basis that misses a supplier it adds is refused.
    const short = parseApprovalRequest(
      toWire({ ...read.value, basis: { ...basis, added: basis.added.slice(1) } }),
    )
    expect(short.ok).toBe(false)
  })

  it('is decided at a decision version of its own, and every other kind signs as before', () => {
    expect(approvalDecisionVersion('mandate_change')).toBe('3')
    expect(approvalDecisionVersion('raise_limit')).toBe(MESSAGE_VERSIONS.ApprovalDecision)
    expect(approvalDecisionVersion('booking')).toBe('2')
  })

  it('binds the decision to the exact terms, its reasons among them', () => {
    const terms = mandateChangeTermsJson.parse(toWire(change))
    const request = parseApprovalRequest(
      toWire({
        id: 'cd'.repeat(16),
        kind: 'mandate_change',
        businessId: current.businessId,
        agentKey: agent.address.toLowerCase(),
        terms,
        reason: 'other_limits',
        basis: {
          mandate: mandateHash(current, DOMAIN),
          added: [
            { supplier: newKey().address.toLowerCase(), supplierChanges: 0n },
            { supplier: newKey().address.toLowerCase(), supplierChanges: 0n },
          ],
        },
        requestedAt: NOW,
        expiresAt: NOW + DAY,
        status: { state: 'waiting' },
      }),
    )
    expect(request.ok).toBe(true)
    if (!request.ok || request.value.kind !== 'mandate_change') return
    const decided = { businessId: current.businessId, decision: 'approve' as const }
    const typed = approvalDecisionTypedData(request.value, decided, DOMAIN)
    expect(typed.domain.version).toBe('3')
    expect(typed.message.termsHash).toBe(approvalTermsHash(request.value))
    const reworded = {
      ...request.value,
      terms: { ...terms, reasons: { ...terms.reasons, suppliers: 'Another reason' } },
    }
    expect(approvalDecisionTypedData(reworded, decided, DOMAIN).message.termsHash).not.toBe(
      typed.message.termsHash,
    )
  })
})

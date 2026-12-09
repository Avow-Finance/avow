import { describe, expect, it } from 'vitest'
import {
  approvalDecisionTypedData,
  approvalDecisionVersion,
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

  it('is held to the same ceilings as a setup, for what it asks for', () => {
    const ceilings = {
      ...NO_SETUP_CEILINGS,
      capPerCommitment: 3_000_000_000n,
      capOpenReserves: 10_000_000_000n,
      lifetime: 90n * DAY,
    }
    const c = { now: NOW, ceilings }
    const ask = (t: object) => mandateChangeTermsJson.parse(toWire(t))
    const atCeilings = ask({
      capPerCommitment: { from: 1n, to: 3_000_000_000n },
      capOpenReserves: { from: 1n, to: 10_000_000_000n },
      reasons: { capPerCommitment: 'Bigger orders', capOpenReserves: 'More at once' },
    })
    expect(mandateChangeCeilingProblem(atCeilings, c)).toBeNull()
    const perOne = ask({
      capPerCommitment: { from: 1n, to: 3_000_000_001n },
      reasons: { capPerCommitment: 'Bigger orders' },
    })
    expect(mandateChangeCeilingProblem(perOne, c)).toEqual({
      code: 'mandate_change.over_ceiling',
      detail: 'The most for one commitment is above the $3,000 a change may allow here',
    })
    const atOnce = ask({
      capOpenReserves: { from: 1n, to: 10_000_000_001n },
      reasons: { capOpenReserves: 'More at once' },
    })
    expect(mandateChangeCeilingProblem(atOnce, c)?.detail).toMatch(/held at once/)
    const ends = (to: bigint) =>
      ask({ expiry: { from: NOW + 400n * DAY, to }, reasons: { expiry: 'Ends sooner' } })
    expect(mandateChangeCeilingProblem(ends(NOW + 90n * DAY), c)).toBeNull()
    expect(mandateChangeCeilingProblem(ends(NOW + 92n * DAY), c)?.detail).toMatch(/90 days/)
    // A value the change leaves alone isn't asked for, so a mandate signed in the console above a
    // ceiling can still change something else.
    const suppliersOnly = ask({
      suppliers: { add: ['sandbox-aa'], remove: [] },
      reasons: { suppliers: 'A new seller' },
    })
    expect(mandateChangeCeilingProblem(suppliersOnly, c)).toBeNull()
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
    expect(next.suppliers).toEqual(['sandbox-aa', 'sandbox-bb'])
    expect(next.categories).toEqual(['compute', 'service'])
    expect(next.capPerCommitment).toBe(current.capPerCommitment + 1n)
    expect(next.capOpenReserves).toBe(current.capOpenReserves)
    expect(next.expiry).toBe(current.expiry)
    expect(next.replaces).toBe(basis.mandate)
    expect(next.nonce).toBe(current.nonce + 1n)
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
    expect(typeof approvalDecisionTypedData).toBe('function')
  })
})

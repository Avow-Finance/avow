import type { Address, Hex } from 'viem'
import { z } from 'zod'
import { apiRequestExpiryProblem } from './api-request.js'
import type { BusinessBudget } from './business-budget.js'
import { type AvowDomain, digestOf, domain, type Signed } from './eip712.js'
import { holdsOnly, isUint, LOWER_ADDRESS } from './fields.js'
import { address, businessIdJson, u64, u256 } from './json-fields.js'
import type { ReasonCode } from './reasons.js'
import { BUSINESS_ID_MAX } from './service.js'
import { type PasskeySite, setupProofCheck } from './setup-proof.js'
import { isSoundText } from './text.js'
import { MESSAGE_VERSIONS } from './version.js'
import { heldEnvelopeProblem, type Parsed, parseSigned } from './wire.js'

/**
 * An administrator's change to the business's weekly budget. The account's passkey signs one on
 * Avow's site, under the business's own lock, to set, raise, lower or remove the budget. It's
 * checked as a setup's approval is, so an admin key's word doesn't count and neither does a bare
 * key's.
 *
 * Changes are numbered from 1 for each business, removals among them, and Avow takes only the one
 * after the newest it holds. So a change approved against an older budget never lands over a newer
 * one, and one already taken can't be sent again. The expiry ends one that was signed and never
 * sent. The window isn't in the message, since `BUSINESS_BUDGET_PERIOD` belongs to its version, and
 * another window would take a new version.
 *
 * This module holds the message and its checks. Nothing here signs or stores one, and no call an
 * agent can reach does either.
 */
export interface BusinessBudgetChange {
  businessId: string
  /** The business's account, whose passkey signs the change. */
  account: Address
  /** This change's place among the business's changes, from 1. */
  number: bigint
  /**
   * The most the prices of the agents' bookings may come to in any 7 days, in micros and above
   * zero, or null to remove the budget. A removal signs as zero, which no budget can be.
   */
  amount: bigint | null
  /** Unix seconds after which Avow won't take it. */
  expiry: bigint
}

export const BUSINESS_BUDGET_CHANGE_TYPES = {
  BusinessBudgetChange: [
    { name: 'businessId', type: 'string' },
    { name: 'account', type: 'address' },
    { name: 'number', type: 'uint64' },
    { name: 'amount', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/** A change's EIP-712 typed data, under the business's own lock. */
export function businessBudgetChangeTypedData(c: BusinessBudgetChange, d: AvowDomain) {
  if (c.amount === 0n) throw new RangeError('A budget is above zero, and null removes it')
  return {
    domain: domain(d, MESSAGE_VERSIONS.BusinessBudgetChange),
    types: BUSINESS_BUDGET_CHANGE_TYPES,
    primaryType: 'BusinessBudgetChange' as const,
    message: {
      businessId: c.businessId,
      account: c.account,
      number: c.number,
      amount: c.amount ?? 0n,
      expiry: c.expiry,
    },
  }
}

/** The digest the account's passkey signs, which is the challenge of its assertion. */
export const businessBudgetChangeDigest = (c: BusinessBudgetChange, d: AvowDomain): Hex =>
  digestOf(businessBudgetChangeTypedData(c, d))

const CHANGE_KEYS = BUSINESS_BUDGET_CHANGE_TYPES.BusinessBudgetChange.map((f) => f.name)

/** Whether a value is a change that hashes in one way only, with its account in lower case. */
function isSound(v: unknown): v is BusinessBudgetChange {
  if (typeof v !== 'object' || v === null || !holdsOnly(v, CHANGE_KEYS)) return false
  const c = v as Record<string, unknown>
  return (
    isSoundText(c.businessId, BUSINESS_ID_MAX) &&
    typeof c.account === 'string' &&
    LOWER_ADDRESS.test(c.account) &&
    isUint(c.number, 64, 1n) &&
    (c.amount === null || isUint(c.amount, 256, 1n)) &&
    isUint(c.expiry, 64)
  )
}

const changeJson = z.strictObject({
  businessId: businessIdJson,
  account: address,
  number: u64,
  amount: u256.nullable(),
  expiry: u64,
})

/**
 * Reads a signed change from JSON, checking its envelope against the chain and, when given, the
 * business's lock. Its proof and its place are the caller's to check, with the two checks below.
 */
export function parseBusinessBudgetChange(
  json: unknown,
  expected: { chainId: number; lock?: Address },
): Parsed<Signed<BusinessBudgetChange>> {
  const signed = parseSigned(json, 'BusinessBudgetChange', changeJson, expected)
  if (!signed.ok) return signed
  return isSound(signed.value.message) ? signed : { ok: false, reason: 'message.invalid' }
}

/**
 * Why a signed change isn't this business's own word, or null when it is: its envelope is for the
 * lock, it's well formed, it names the business and its account, and the account's passkey signed
 * it on Avow's site, as `setupProofCheck` reads an assertion. It reads no chain and no record, so a
 * server runs it before it takes any lock, then `businessBudgetChangeOrderProblem` once it holds one.
 */
export function businessBudgetChangeProofProblem(
  signed: Signed<BusinessBudgetChange>,
  expected: { domain: AvowDomain; businessId: string; account: Address; site: PasskeySite },
): ReasonCode | null {
  const envelope = heldEnvelopeProblem(signed, {
    type: 'BusinessBudgetChange',
    chainId: expected.domain.chainId,
    lock: expected.domain.verifyingContract,
  })
  if (envelope) return envelope
  const { message, signature } = signed
  if (!isSound(message)) return 'message.invalid'
  if (
    message.businessId !== expected.businessId ||
    message.account !== expected.account.toLowerCase()
  ) {
    return 'message.invalid'
  }
  const said = setupProofCheck(
    { kind: 'signature', signature },
    {
      account: expected.account,
      digest: businessBudgetChangeDigest(message, expected.domain),
      chainId: expected.domain.chainId,
      site: expected.site,
    },
  )
  return said.ok ? null : said.reason
}

/**
 * The newest change Avow holds for a business, or null before its first: the budget in force, or
 * the number of the change that removed it.
 */
export type NewestBudgetChange = BusinessBudget | { number: bigint; amount: null } | null

/** The number the next change to a business's budget carries. */
export const nextBudgetNumber = (newest: NewestBudgetChange): bigint => (newest?.number ?? 0n) + 1n

/**
 * Why a change can't be recorded over the newest one at `now`, or null when it can. It has to be
 * unexpired and end no later than a signed request may, carry the next number, and remove only a
 * budget that's in force. The newest change moves until the business's row is held, so a server
 * runs this under that row, with its clock read again.
 */
export function businessBudgetChangeOrderProblem(
  change: Pick<BusinessBudgetChange, 'number' | 'amount' | 'expiry'>,
  newest: NewestBudgetChange,
  now: bigint,
): ReasonCode | null {
  const expired = apiRequestExpiryProblem(change.expiry, now)
  if (expired) return expired
  if (change.number !== nextBudgetNumber(newest)) return 'business.budget_changed'
  if (change.amount === null && (newest === null || newest.amount === null)) {
    return 'message.invalid'
  }
  return null
}

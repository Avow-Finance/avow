import { type Address, type Hex, hashTypedData, isAddressEqual, zeroHash } from 'viem'
import { z } from 'zod'
import { type ApprovalRequest, approvalBasisHash, approvalTermsHash } from './approval-request.js'
import { type AvowDomain, domain } from './eip712.js'
import { address, bytes32, objectJson, u64 } from './json-fields.js'
import { rootProofJson } from './root-proof.js'
import { sandboxBusinessId } from './sandbox.js'
import {
  type SetupApproved,
  type SetupBuyer,
  type SetupCeilings,
  type SetupProblem,
  setupApprovedHash,
  setupApprovedJson,
  setupApprovedProblem,
} from './setup-request.js'
import type { Mandate } from './types.js'
import { MESSAGE_VERSIONS } from './version.js'
import type { Parsed } from './wire.js'

/**
 * The account's approval of a setup. The person's root key signs one `SetupApproval`, under the
 * new business's lock, and it binds everything the approval does at once: the request and the
 * agent's key, the account and the business's name and country, the proposal the card showed, the
 * state it was asked against, the limits as the person left them, the exact mandates that carry
 * them out, Avow's one-time challenge, and the console session the same touch signs the person
 * into. So what's shown is what's signed, the approval binds one agent key, and once signed neither
 * the page nor Avow can change any of it.
 *
 * Its proof is a `RootProof`: the root key's signature over the digest, or the one transaction the
 * root key signed that puts the agent's key on the account with the mandate's hash as its witness,
 * approves the suppliers on the lock and carries this digest in its digest call.
 */

export const SETUP_APPROVAL_TYPES = {
  SetupApproval: [
    { name: 'requestId', type: 'bytes16' },
    { name: 'agentKey', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'legalName', type: 'string' },
    { name: 'country', type: 'string' },
    { name: 'proposal', type: 'bytes32' },
    { name: 'basis', type: 'bytes32' },
    { name: 'approved', type: 'bytes32' },
    { name: 'buyerMandate', type: 'bytes32' },
    { name: 'sellerMandate', type: 'bytes32' },
    { name: 'challenge', type: 'bytes32' },
    { name: 'session', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/** What the account's root key signs to approve a setup. */
export interface SetupApproval {
  /** The setup's request id, as `0x` and its 32 hex characters. */
  requestId: Hex
  agentKey: Address
  account: Address
  legalName: string
  country: string
  /** The request's `approvalTermsHash`: its kind, reason, and the terms and reasons proposed. */
  proposal: Hex
  /** The request's `approvalBasisHash`. */
  basis: Hex
  /** `setupApprovedHash` of the limits the person approved. */
  approved: Hex
  /** The hash of the buyer's mandate under the lock, or the zero hash when none was approved. */
  buyerMandate: Hex
  /** The hash of the seller's mandate under the lock, or the zero hash when none was approved. */
  sellerMandate: Hex
  /** The challenge Avow issued for this setup, which it takes once. */
  challenge: Hex
  /** The digest of the console session the approval starts, which the console's reads present. */
  session: Hex
  /** Unix seconds after which Avow won't take it. */
  expiry: bigint
}

export const setupApprovalJson = z.strictObject({
  requestId: z
    .string()
    .regex(/^0x[0-9a-f]{32}$/)
    .transform((v) => v as Hex),
  agentKey: address,
  account: address,
  legalName: z.string().min(1).max(200),
  country: z.string().regex(/^[A-Z]{2}$/),
  proposal: bytes32,
  basis: bytes32,
  approved: bytes32,
  buyerMandate: bytes32,
  sellerMandate: bytes32,
  challenge: bytes32,
  session: bytes32,
  expiry: u64,
})

/** The typed data of a setup's approval, under the new business's lock. */
export const setupApprovalTypedData = (a: SetupApproval, d: AvowDomain) => ({
  domain: domain(d, MESSAGE_VERSIONS.SetupApproval),
  types: SETUP_APPROVAL_TYPES,
  primaryType: 'SetupApproval' as const,
  message: a,
})

/** The digest a setup's proof has to say. */
export const setupApprovalDigest = (a: SetupApproval, d: AvowDomain): Hex =>
  hashTypedData(setupApprovalTypedData(a, d))

/**
 * What the setup page sends Avow once the person approves: the approval, its proof, the limits
 * the person approved, and the signed mandates that carry them out. The buyer's mandate comes as
 * an enrollment, with the transaction that put the agent's key on the account. The seller's comes
 * as a signed seller's mandate, which carries its own signature, since every reader of a seller's
 * mandate checks the account signed it.
 */
export const setupCompletionJson = z.strictObject({
  approval: setupApprovalJson,
  proof: rootProofJson,
  approved: setupApprovedJson,
  buyer: objectJson.nullable().describe('The enrollment the agent will send, or null'),
  seller: objectJson.nullable().describe("The signed seller's mandate, or null"),
})
export type SetupCompletion = z.infer<typeof setupCompletionJson>

export function parseSetupCompletion(json: unknown): Parsed<SetupCompletion> {
  const parsed = setupCompletionJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** A request to set a business up. */
export type SetupRequest = ApprovalRequest & { kind: 'setup' }

/**
 * Why an approval doesn't approve this setup as the person saw it, or null when it does. It names
 * this request, its agent's key, the proposal and basis it holds, and limits that carry out what
 * was proposed by `setupApprovedProblem`. The business's name and country are the approved ones,
 * and a mandate's hash is there exactly when its mandate was approved. The proof, the mandates
 * themselves and the challenge are each their reader's to check against what this names.
 */
export function setupApprovalProblem(
  request: SetupRequest,
  a: SetupApproval,
  approved: SetupApproved,
  c: { now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.approval_mismatch', detail })
  if (a.requestId.toLowerCase() !== `0x${request.id}`) return no('It approves another request')
  if (!isAddressEqual(a.agentKey, request.agentKey)) return no("It names another agent's key")
  if (a.proposal.toLowerCase() !== approvalTermsHash(request).toLowerCase()) {
    return no('It approves another proposal than the one the request holds')
  }
  if (a.basis.toLowerCase() !== approvalBasisHash(request).toLowerCase()) {
    return no('It was approved against another basis')
  }
  if (a.approved.toLowerCase() !== setupApprovedHash(approved).toLowerCase()) {
    return no('It names other limits than the ones sent')
  }
  if (a.legalName !== approved.business.legalName || a.country !== approved.business.country) {
    return no("It names another business's name or country than the one approved")
  }
  if ((a.buyerMandate === zeroHash) !== (approved.buyer === null)) {
    return no("It names a buyer's mandate exactly when one is approved")
  }
  if ((a.sellerMandate === zeroHash) !== (approved.seller === null)) {
    return no("It names a seller's mandate exactly when one is approved")
  }
  if (a.session === zeroHash) return no('It starts a console session')
  return setupApprovedProblem(request.terms, approved, {
    agentKey: request.agentKey,
    now: c.now,
    ceilings: c.ceilings,
  })
}

/** The business id a setup's approval registers, made from its account. */
export const setupBusinessId = (a: Pick<SetupApproval, 'account'>): string =>
  sandboxBusinessId(a.account)

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x))

/**
 * Whether a buyer's mandate carries out the buyer's limits a person approved in a setup: a first
 * mandate, replacing none, with exactly the approved suppliers, the most per commitment and held
 * at once, the limit over a period or none, and the end date. Its other fields are the page's, and
 * its card shows each, since the approval names the mandate's own hash beside these limits.
 */
export function mandateCarriesSetupBuyer(m: Mandate, b: SetupBuyer): boolean {
  if ('replaces' in m && m.replaces !== undefined) return false
  const period = m.pricePeriodLimit ?? null
  const periodFits =
    period === null
      ? b.pricePeriodLimit === null
      : b.pricePeriodLimit !== null &&
        period.amount === b.pricePeriodLimit.amount &&
        period.period === b.pricePeriodLimit.period
  return (
    sameSet(m.suppliers, b.suppliers) &&
    m.capPerCommitment === b.capPerCommitment &&
    m.capOpenReserves === b.capOpenReserves &&
    m.expiry === b.expiry &&
    periodFits
  )
}

import { type Address, type Hex, isAddressEqual, keccak256, stringToHex, zeroHash } from 'viem'
import { z } from 'zod'
import { approvalTermsHash } from './approval-request.js'
import { HELD_BUSINESS_NAME_MAX } from './business-name.js'
import { canonicalJson } from './canonical.js'
import { type AvowDomain, digestOf, domain } from './eip712.js'
import { address, bytes32, hexBytes, sameHex, u64, u256 } from './json-fields.js'
import {
  type SetupRequest,
  setupBookingApprovalDigest,
  setupBuyerMandateJson,
} from './setup-approval.js'
import {
  type SetupBookingProblem,
  setupBookingApprovalProblem,
  setupBookingJson,
} from './setup-booking.js'
import { setupBuyerJson } from './setup-proposal.js'
import { type SetupCeilings, type SetupProblem, setupApprovedProblem } from './setup-request.js'
import { MESSAGE_VERSIONS } from './version.js'
import { humanApprovalJson, type Parsed } from './wire.js'

/**
 * A setup whose person already has a business. They sign in to it from the agent's link and allow
 * the agent's one booking there, so the agent joins that business instead of setting up another.
 *
 * The business's root key signs one `SetupJoin`, under the business's own lock. It names the
 * business by its id and its name, the agent's key, the exact booking and the mandate that holds
 * the agent to it, and it can only allow that booking once. It's a message of its own, so an
 * approval that makes a new business never joins one that exists, nor the other way round.
 *
 * Its proof is always the one transaction the root key signed. That transaction puts the agent's
 * key on the account, carries this digest, and names the seller on the lock with a guarded change
 * that holds only while the seller's place on the lock is still at `supplierChanges`. So the lock
 * refuses the whole transaction, the agent's key with it, once that place has moved. A signature
 * alone would carry no such guard, so it's no proof of a join.
 */

export const SETUP_JOIN_TYPES = {
  SetupJoin: [
    { name: 'requestId', type: 'bytes16' },
    { name: 'agentKey', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'businessId', type: 'string' },
    { name: 'legalName', type: 'string' },
    { name: 'proposal', type: 'bytes32' },
    { name: 'approved', type: 'bytes32' },
    { name: 'buyerMandate', type: 'bytes32' },
    { name: 'bookingApproval', type: 'bytes32' },
    { name: 'supplier', type: 'address' },
    { name: 'supplierChanges', type: 'uint256' },
    { name: 'restoresSupplier', type: 'bool' },
    { name: 'boughtBefore', type: 'bytes16' },
    { name: 'session', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/** What a business's root key signs to let the agent of a setup join it for one booking. */
export interface SetupJoin {
  /** The setup's request id, as `0x` and its 32 hex characters. */
  requestId: Hex
  agentKey: Address
  account: Address
  /** The business the agent joins, by the id Avow holds it under. */
  businessId: string
  /** The business's name as Avow holds it, so the approval names it as its person reads it. */
  legalName: string
  /** The request's `approvalTermsHash`, as a setup's approval names it. */
  proposal: Hex
  /** `setupJoinApprovedHash` of the booking and the limits allowed. */
  approved: Hex
  /** The hash of the agent's mandate under the business's lock. */
  buyerMandate: Hex
  /** The digest of the booking's `HumanApproval`, as `setupBookingApprovalDigest` gives it. */
  bookingApproval: Hex
  /** The account the lock names for the booking's seller. */
  supplier: Address
  /** How many times that account's place on the lock had changed when the page read it. */
  supplierChanges: bigint
  /**
   * Whether the business removed that seller before and its person said to put it back, which they
   * were asked before they approved. A join that doesn't say so never puts a removed seller back.
   */
  restoresSupplier: boolean
  /**
   * The purchase its person was shown as bought already and chose to buy another beside, as `0x` and
   * its intent id, or `NOTHING_BOUGHT` when they were shown none. It's the `after` the booking's own
   * purchase opens with, so any purchase like it made since still stops the join.
   */
  boughtBefore: Hex
  /** The digest of the console session its person signed in with. A join starts no session. */
  session: Hex
  /** Unix seconds after which neither Avow nor the lock takes it. */
  expiry: bigint
}

/** What `boughtBefore` holds when the person was shown no purchase like this booking. */
export const NOTHING_BOUGHT: Hex = `0x${'0'.repeat(32)}`

/** The purchase a join's person chose to buy another beside, by its intent id, or null for none. */
export const joinBuysBeside = ({ boughtBefore }: Pick<SetupJoin, 'boughtBefore'>): string | null =>
  sameHex(boughtBefore, NOTHING_BOUGHT) ? null : boughtBefore.slice(2).toLowerCase()

const bytes16 = z
  .string()
  .regex(/^0x[0-9a-f]{32}$/)
  .transform((v) => v as Hex)

const nonzero = bytes32.refine((h) => h !== zeroHash, 'a join names each hash')

export const setupJoinJson = z.strictObject({
  requestId: bytes16,
  agentKey: address,
  account: address,
  businessId: z.string().min(1).max(200),
  legalName: z.string().min(1).max(HELD_BUSINESS_NAME_MAX),
  proposal: bytes32,
  approved: bytes32,
  buyerMandate: nonzero,
  bookingApproval: nonzero,
  supplier: address,
  supplierChanges: u256,
  restoresSupplier: z.boolean(),
  boughtBefore: bytes16,
  session: nonzero,
  expiry: u64,
})

export const setupJoinTypedData = (m: SetupJoin, d: AvowDomain) => ({
  domain: domain(d, MESSAGE_VERSIONS.SetupJoin),
  types: SETUP_JOIN_TYPES,
  primaryType: 'SetupJoin' as const,
  message: { ...m },
})

/** The digest a join's transaction has to carry, under the business's lock. */
export const setupJoinDigest = (m: SetupJoin, d: AvowDomain): Hex =>
  digestOf(setupJoinTypedData(m, d))

/**
 * What a join allows: one booking the agent proposed, once, with the narrow mandate that holds the
 * agent to it. There's no place for a budget or a seller's mandate, which stay choices of their own
 * in the console.
 */
export const setupJoinApprovedJson = z.strictObject({
  buyer: setupBuyerJson,
  booking: setupBookingJson,
  allowed: z.strictObject({ kind: z.literal('once') }),
})
export type SetupJoinApproved = z.infer<typeof setupJoinApprovedJson>

/** The hash of what a join allows, which its `SetupJoin` names. */
export const setupJoinApprovedHash = (approved: SetupJoinApproved): Hex =>
  keccak256(stringToHex(canonicalJson(approved)))

/** What every join's completion carries: the approval, its transaction and what it allows. */
const completionFields = {
  join: setupJoinJson,
  proof: z.strictObject({ kind: z.literal('transaction'), transaction: hexBytes }),
  approved: setupJoinApprovedJson,
  buyer: setupBuyerMandateJson,
  boundBooking: humanApprovalJson,
}

/**
 * What the setup page sends Avow once the person allows the booking for a business they have: the
 * approval, the transaction that proves it, what it allows, the agent's mandate and the booking's
 * approval, which the join binds by its digest.
 */
export const setupJoinCompletionJson = z.strictObject(completionFields)
export type SetupJoinCompletion = z.infer<typeof setupJoinCompletionJson>

/** A reader of a join's completion with `extra` fields beside it, such as the console session. */
export const setupJoinCompletionJsonWith = <
  E extends z.ZodRawShape & { [K in keyof typeof completionFields]?: never },
>(
  extra: E,
) =>
  z
    .strictObject({ ...extra, ...completionFields })
    .transform((c) => c as unknown as SetupJoinCompletion & z.output<z.ZodObject<E>>)

export function parseSetupJoinCompletion(json: unknown): Parsed<SetupJoinCompletion> {
  const parsed = setupJoinCompletionJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** Whether a setup can be allowed by a business that exists: it buys, and it offers a booking. */
export const setupCanJoin = (request: Pick<SetupRequest, 'terms'>): boolean =>
  request.terms.booking !== undefined && request.terms.seller === null

/**
 * Why a join doesn't allow this setup's booking as its person saw it for `business`, or null when
 * it does. It names this request, its agent's key, the proposal it holds, the business by its
 * account, id and name, and a booking and limits that carry out what was proposed, as
 * `setupApprovedProblem` reads them. `business` is Avow's own record. The proof, the mandate, the
 * seller's account and the lock are each their reader's to check against what this names.
 */
export function setupJoinProblem(
  request: SetupRequest,
  m: SetupJoin,
  approved: SetupJoinApproved,
  c: {
    business: { businessId: string; account: Address; legalName: string }
    now: bigint
    ceilings: SetupCeilings
  },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.approval_mismatch', detail })
  if (!setupCanJoin(request)) return no('Only a setup that books, and sells nothing, can join')
  if (m.requestId.toLowerCase() !== `0x${request.id}`) return no('It approves another request')
  if (!isAddressEqual(m.agentKey, request.agentKey)) return no("It names another agent's key")
  if (!isAddressEqual(m.account, c.business.account) || m.businessId !== c.business.businessId) {
    return no('It names another business than the one that signed it')
  }
  if (m.legalName !== c.business.legalName) {
    return no('It names the business by another name than the one Avow holds')
  }
  if (!sameHex(m.proposal, approvalTermsHash(request))) {
    return no('It approves another proposal than the one the request holds')
  }
  if (!sameHex(m.approved, setupJoinApprovedHash(approved))) {
    return no('It names other limits than the ones sent')
  }
  if (isAddressEqual(m.account, request.agentKey)) return no("The account is the agent's own key")
  if (approved.booking.supplier === c.business.businessId) {
    return no('A business books nothing from itself')
  }
  return setupApprovedProblem(
    request.terms,
    { ...approved, seller: null },
    { agentKey: request.agentKey, now: c.now, ceilings: c.ceilings },
  )
}

/**
 * Why a join's completion doesn't approve its booking at `now`, under the business's lock, or null
 * when it does: the booking's approval is the one the join binds, and the one
 * `setupBookingApprovalOf` builds for this setup over the mandate the join names.
 */
export function setupJoinBookingProblem(
  c: Pick<SetupJoinCompletion, 'join' | 'approved' | 'boundBooking'>,
  at: { requestId: string; domain: AvowDomain; now: bigint },
): SetupBookingProblem | null {
  if (!sameHex(setupBookingApprovalDigest(c.boundBooking, at.domain), c.join.bookingApproval)) {
    return {
      code: 'setup.approval_mismatch',
      detail: "The join binds another booking's approval than the one carried",
    }
  }
  return setupBookingApprovalProblem(
    c.boundBooking,
    {
      requestId: at.requestId,
      booking: c.approved.booking,
      mandateHash: c.join.buyerMandate,
    },
    at.now,
  )
}

/**
 * The header an agent's setup calls carry to say its SDK carries its want on after a join, with
 * `SETUP_JOIN_READ` as its value. Avow lets a business join only a setup asked with it, and serves
 * `joined` only to a read that carries it, since an SDK from before it reads a setup strictly.
 */
export const SETUP_JOIN_HEADER = 'avow-setup-join'
export const SETUP_JOIN_READ = 'booking'

/** Whether a request carrying `header` comes from an SDK that carries a join on. */
export const setupJoinHeard = (header: string | undefined): boolean => header === SETUP_JOIN_READ

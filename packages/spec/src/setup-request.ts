import { type Address, type Hex, hashTypedData, isAddressEqual, keccak256, stringToHex } from 'viem'
import { z } from 'zod'
import { agentLabelJson, heldAgentLabelJson } from './agent-connect.js'
import { BUSINESS_NAME_RULE, businessNameFits, HELD_BUSINESS_NAME_MAX } from './business-name.js'
import { canonicalJson } from './canonical.js'
import { type AvowDomain, domain } from './eip712.js'
import { BUSINESS_ID, COUNTRY_CODE } from './fields.js'
import { hexBytes, u64, u256 } from './json-fields.js'
import { isPricePeriodLimit } from './mandate.js'
import type { ReasonCode } from './reasons.js'
import {
  type SellerMandateTerms,
  sellerMandateTermsJson,
  sellerMandateTermsProblem,
} from './seller-mandate.js'
import { isPlainText } from './text.js'
import { MESSAGE_VERSIONS } from './version.js'

/**
 * A setup an agent starts. A developer tells their agent to set up Avow, and the agent makes its
 * own key, drafts the business, proposes the authority it needs and asks for one approval. The ask
 * is an approval request of the kind `setup`, which names no business, since none exists yet. The
 * agent sends its person one link, which names the request and grants nothing to whoever opens it.
 * The person creates the business's passkey there, reviews the card, adjusts what they want and
 * approves, and the account's root key signs a `SetupApproval` over exactly what the card showed.
 *
 * An agent proposes a buyer's mandate, a seller's mandate or both, from what its task needs, and
 * each is approved on its own terms. Every limit it proposes comes with a line in its own words
 * saying why, kept apart from the limits, so a card can show the reason beside the limit without
 * the reason ever being read as one. The agent proposes and the person decides: nothing in the
 * request grants anything until the root key signs, and the limits that land are the ones the
 * person approved, which may differ from the ones asked for.
 */

/**
 * How long a setup waits for its person, in seconds. It is short, since its link is the one way in
 * and should not sit in a chat for days, and an agent that still needs it asks again.
 */
export const SETUP_LIFETIME = 30n * 60n

/** The most characters one reason holds, on one line. */
export const SETUP_REASON_MAX = 160

/** What a reason may hold, in the words an agent hears when one can't be used. */
export const SETUP_REASON_RULE = `A reason is 1 to ${SETUP_REASON_MAX} characters on one line, with no space at either end, nothing that reads as a double quote, and no character that hides or changes how the text around it reads`

/**
 * One reason, in the agent's own words. It is held to `isPlainText`, so it can't pose as a line a
 * card wrote or reorder what follows it, and a card still shows it in quotes as the agent's.
 */
export const setupReasonJson = z
  .string()
  .refine((v) => isPlainText(v, SETUP_REASON_MAX), SETUP_REASON_RULE)
  .describe(SETUP_REASON_RULE)

/** The business the agent drafts: its name and its country, as ISO 3166-1 alpha-2. */
export const setupBusinessJson = z.strictObject({
  legalName: z.string().refine(businessNameFits, BUSINESS_NAME_RULE),
  country: z.string().regex(COUNTRY_CODE),
})
export type SetupBusiness = z.infer<typeof setupBusinessJson>

/** A business draft read back from a request Avow holds, under the cap names had before. */
const heldSetupBusinessJson = z.strictObject({
  legalName: z.string().trim().min(1).max(HELD_BUSINESS_NAME_MAX),
  country: z.string().regex(COUNTRY_CODE),
})

/** The most suppliers a proposed buyer's mandate names. */
export const SETUP_SUPPLIERS_MAX = 20

/**
 * The buyer's mandate an agent proposes: the suppliers it may commit with, the most for one
 * commitment and the most held at once, both in the reserve token's base units, an optional limit
 * on what it commits over a rolling window, and when the mandate ends, in unix seconds. Every
 * other field of the mandate is the console's, and the card shows each.
 */
export const setupBuyerJson = z.strictObject({
  suppliers: z
    .array(z.string().regex(BUSINESS_ID))
    .min(1)
    .max(SETUP_SUPPLIERS_MAX)
    .refine((s) => new Set(s).size === s.length, 'each supplier once'),
  capPerCommitment: u256,
  capOpenReserves: u256,
  pricePeriodLimit: z.strictObject({ amount: u256, period: u64 }).nullable(),
  expiry: u64,
})
export type SetupBuyer = z.infer<typeof setupBuyerJson>

/** The seller's mandate an agent proposes, as a seller's mandate's terms, its signing key among them. */
export const setupSellerJson = sellerMandateTermsJson.refine(
  (t) => sellerMandateTermsProblem(t) === null,
  "well-formed terms of a seller's mandate",
)

/** Why the agent proposes each limit of a buyer's mandate, one line for each. */
export const setupBuyerReasonsJson = z.strictObject({
  suppliers: setupReasonJson,
  capPerCommitment: setupReasonJson,
  capOpenReserves: setupReasonJson,
  /** Present exactly when the proposal holds a limit over a period. */
  pricePeriodLimit: setupReasonJson.optional(),
  expiry: setupReasonJson,
})

/** Why the agent proposes a seller's mandate, one line for the whole of it. */
export const setupSellerReasonsJson = z.strictObject({ terms: setupReasonJson })

const proposalFields = {
  /** The network the setup is for, as its chain id. Avow takes a setup only for its own chain. */
  chainId: z.number().int().positive(),
  buyer: setupBuyerJson.nullable(),
  seller: setupSellerJson.nullable(),
  /**
   * The agent's own words for why it proposes what it does, kept apart from the limits. A card
   * shows each beside its limit as the agent's, and nothing reads a limit from it.
   */
  reasons: z.strictObject({
    buyer: setupBuyerReasonsJson.nullable(),
    seller: setupSellerReasonsJson.nullable(),
  }),
}

/** Whether the reasons line up with the limits, one for each limit proposed and none for another. */
function reasonsFit(t: {
  buyer: SetupBuyer | null
  seller: SellerMandateTerms | null
  reasons: { buyer: z.infer<typeof setupBuyerReasonsJson> | null; seller: unknown }
}): boolean {
  if ((t.buyer === null) !== (t.reasons.buyer === null)) return false
  if ((t.seller === null) !== (t.reasons.seller === null)) return false
  if (t.buyer && t.reasons.buyer) {
    const period = t.buyer.pricePeriodLimit !== null
    if (period !== (t.reasons.buyer.pricePeriodLimit !== undefined)) return false
  }
  return true
}

const proposes = (t: { buyer: unknown; seller: unknown }) => t.buyer !== null || t.seller !== null

/**
 * The terms of a setup as Avow holds them: the business drafted, the agent's name, the network,
 * the mandates proposed and the reasons for them. A request proposes at least one mandate, and its
 * reasons fit what it proposes.
 */
export const setupTermsJson = z
  .strictObject({
    business: heldSetupBusinessJson,
    label: heldAgentLabelJson,
    ...proposalFields,
  })
  .refine(proposes, 'a setup proposes a mandate')
  .refine(reasonsFit, 'one reason for each limit proposed')
export type SetupTerms = z.infer<typeof setupTermsJson>

/**
 * What an agent sends to start a setup, signed by its own key under the factory, since no lock is
 * its yet. A new business's name and the agent's name are held to the rules for new ones. An agent
 * that proposes a seller's mandate proves it holds the signing key the mandate binds, with that
 * key's signature over `setupSigningKeyDigest`.
 */
export const setupAskJson = z
  .strictObject({
    terms: z
      .strictObject({ business: setupBusinessJson, label: agentLabelJson, ...proposalFields })
      .refine(proposes, 'a setup proposes a mandate')
      .refine(reasonsFit, 'one reason for each limit proposed'),
    reason: z.literal('new_business'),
    signingKeyProof: hexBytes.nullable(),
  })
  .refine(
    (a) => (a.terms.seller === null) === (a.signingKeyProof === null),
    "a signing key's proof comes exactly with a seller's mandate",
  )
export type SetupAsk = z.infer<typeof setupAskJson>

/** The limits the person approves, each mandate as the card showed it, after their changes. */
export const setupApprovedJson = z
  .strictObject({
    business: setupBusinessJson,
    buyer: setupBuyerJson.nullable(),
    seller: setupSellerJson.nullable(),
  })
  .refine(proposes, 'an approval approves a mandate')
export type SetupApproved = z.infer<typeof setupApprovedJson>

/** The hash of what the person approved, which their `SetupApproval` names. */
export const setupApprovedHash = (approved: SetupApproved): Hex =>
  keccak256(stringToHex(canonicalJson(approved)))

/**
 * The most a setup may propose or approve, which the deployment sets. Null for a field means no
 * ceiling. The ceilings themselves are a decision still to be made, so `NO_SETUP_CEILINGS` is what
 * every caller passes until one is, and `setupTermsProblem` is the one place that reads them.
 */
export interface SetupCeilings {
  /** The most a buyer's mandate may allow for one commitment, in base units. */
  readonly capPerCommitment: bigint | null
  /** The most a buyer's mandate may hold at once, in base units. */
  readonly capOpenReserves: bigint | null
  /** The longest a buyer's mandate may run from the moment it's checked, in seconds. */
  readonly lifetime: bigint | null
  /** The most a seller's mandate may promise across its open sales, in base units. */
  readonly maxOutstanding: bigint | null
}

export const NO_SETUP_CEILINGS: SetupCeilings = {
  capPerCommitment: null,
  capOpenReserves: null,
  lifetime: null,
  maxOutstanding: null,
}

/** Why a setup's mandates can't stand, with the words for it, or null when they can. */
export type SetupProblem = { code: ReasonCode; detail: string }

const over = (value: bigint, ceiling: bigint | null) => ceiling !== null && value > ceiling

/**
 * Why the mandates a setup proposes or approves can't stand at `now`, or null when they can. A
 * buyer's mandate allows something above zero for one commitment, no more for one than at once,
 * ends after `now`, and holds any limit over a period to one that can stand. A seller's mandate
 * binds a signing key other than the agent's own key. Then each is held to the ceilings, which is
 * where the deployment's ceilings plug in. It reads only what's in front of it.
 */
export function setupTermsProblem(
  t: { buyer: SetupBuyer | null; seller: SellerMandateTerms | null },
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.terms_invalid', detail })
  const ceiling = (detail: string): SetupProblem => ({ code: 'setup.over_ceiling', detail })
  if (t.buyer === null && t.seller === null) return no('A setup proposes a mandate')
  const b = t.buyer
  if (b) {
    if (b.capPerCommitment <= 0n) return no('The most for one commitment is above zero')
    if (b.capPerCommitment > b.capOpenReserves) {
      return no('The most for one commitment is no more than the most held at once')
    }
    if (b.expiry <= c.now) return no("The buyer's mandate ends after now")
    if (b.pricePeriodLimit !== null && !isPricePeriodLimit(b.pricePeriodLimit)) {
      return no('The limit over a period is an amount above zero over a window that can stand')
    }
    if (over(b.capPerCommitment, c.ceilings.capPerCommitment)) {
      return ceiling('The most for one commitment is above what a setup may allow')
    }
    if (over(b.capOpenReserves, c.ceilings.capOpenReserves)) {
      return ceiling('The most held at once is above what a setup may allow')
    }
    if (over(b.expiry - c.now, c.ceilings.lifetime)) {
      return ceiling("The buyer's mandate runs longer than a setup may allow")
    }
  }
  const s = t.seller
  if (s) {
    if (sellerMandateTermsProblem(s) !== null) return no("The seller's mandate isn't well formed")
    if (isAddressEqual(s.signingKey, c.agentKey)) {
      return no("The seller's signing key is a key of its own, apart from the agent's key")
    }
    if (s.expiry <= c.now) return no("The seller's mandate ends after now")
    if (over(s.maxOutstanding, c.ceilings.maxOutstanding)) {
      return ceiling("The seller's mandate promises more than a setup may allow")
    }
  }
  return null
}

/**
 * Why what the person approved can't carry out what the agent proposed, or null when it can. The
 * person may change any limit, and may approve one mandate and leave the other, so each is
 * approved on its own terms. They can't approve a mandate nobody proposed, and a seller's mandate
 * keeps the signing key the agent proved it holds. What they approved is then held to
 * `setupTermsProblem`, ceilings and all.
 */
export function setupApprovedProblem(
  proposed: Pick<SetupTerms, 'buyer' | 'seller'>,
  approved: SetupApproved,
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.approval_mismatch', detail })
  if (approved.buyer !== null && proposed.buyer === null) {
    return no("The agent didn't propose a buyer's mandate")
  }
  if (approved.seller !== null && proposed.seller === null) {
    return no("The agent didn't propose a seller's mandate")
  }
  if (
    approved.seller !== null &&
    proposed.seller !== null &&
    !isAddressEqual(approved.seller.signingKey, proposed.seller.signingKey)
  ) {
    return no("A seller's mandate binds the signing key the agent proved it holds")
  }
  return setupTermsProblem(approved, c)
}

/** The types of the message a selling agent's signing key signs to prove it holds itself. */
export const SETUP_SIGNING_KEY_TYPES = {
  SetupSigningKey: [
    { name: 'agentKey', type: 'address' },
    { name: 'signingKey', type: 'address' },
  ],
} as const

/**
 * The digest a selling agent's signing key signs when its agent starts a setup, under the factory,
 * naming the agent's key and its own. It proves the agent holds the key the seller's mandate would
 * bind, so nobody can propose a mandate for a key they don't hold, and it binds that proof to one
 * agent's key.
 */
export const setupSigningKeyDigest = (
  keys: { agentKey: Address; signingKey: Address },
  d: AvowDomain,
): Hex => hashTypedData(setupSigningKeyTypedData(keys, d))

/** The typed data of a signing key's proof, under the factory. */
export const setupSigningKeyTypedData = (
  keys: { agentKey: Address; signingKey: Address },
  d: AvowDomain,
) => ({
  domain: domain(d, MESSAGE_VERSIONS.SetupSigningKey),
  types: SETUP_SIGNING_KEY_TYPES,
  primaryType: 'SetupSigningKey' as const,
  message: keys,
})

/** A setup id: 16 random bytes as 32 lower-case hex characters, the same as any request's. */
const SETUP_ID = /^[0-9a-f]{32}$/

/**
 * The hash of the console link that opens one setup. It names the request by its id and grants
 * nothing, since whoever opens it still makes a passkey and signs, and a setup lapses within
 * `SETUP_LIFETIME`.
 */
export function setupHash(id: string): string {
  if (!SETUP_ID.test(id)) throw new RangeError(`${id} isn't a request id`)
  return `#setup-${id}`
}

/** The setup a console link's hash names, or null when it names none. */
export function setupIdOf(hash: string): string | null {
  const id = hash.startsWith('#setup-') ? hash.slice('#setup-'.length) : ''
  return SETUP_ID.test(id) ? id : null
}

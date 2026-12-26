import { z } from 'zod'
import { canonicalJson } from './canonical.js'
import { BUSINESS_ID } from './fields.js'
import { COMPUTE_CATEGORY } from './gpu-reservation.js'
import { JOB_CATEGORY } from './job.js'
import { u64, u256 } from './json-fields.js'
import {
  type SellerMandateTerms,
  sellerMandateTermsJson,
  sellerMandateTermsProblem,
} from './seller-mandate.js'
import { SERVICE_CATEGORY } from './service.js'
import { isPlainText, plainTextRule } from './text.js'
import { DAY, endOfUtcDay } from './utc-day.js'

/**
 * The authority an agent proposes for itself, with a reason in its own words for each limit. A
 * setup carries one when an agent asks for a new business, and a connect request may carry one when
 * an agent asks a business that exists. The shape is the same in both, so a card reads them the
 * same way. A proposal grants nothing. The person decides, and the limits that land are the ones
 * their root key signs, which may differ from the ones proposed.
 */

/** The most characters one reason holds, on one line. */
export const SETUP_REASON_MAX = 160

/** What a reason may hold, in the words an agent hears when one can't be used. */
export const SETUP_REASON_RULE = plainTextRule('A reason is', SETUP_REASON_MAX)

/**
 * One reason, in the agent's own words. It is held to `isPlainText`, so it can't pose as a line a
 * card wrote or reorder what follows it, and a card still shows it in quotes as the agent's.
 */
export const setupReasonJson = z
  .string()
  .refine((v) => isPlainText(v, SETUP_REASON_MAX), SETUP_REASON_RULE)
  .describe(SETUP_REASON_RULE)

/** The most suppliers a proposed buyer's mandate names. */
export const SETUP_SUPPLIERS_MAX = 20

/**
 * The mandate categories a proposed buyer's mandate may name, in the one order a proposal lists
 * them: GPU reservations, jobs and services.
 */
export const SETUP_CATEGORIES = [COMPUTE_CATEGORY, JOB_CATEGORY, SERVICE_CATEGORY] as const
export type SetupCategory = (typeof SETUP_CATEGORIES)[number]

const inSetupOrder = (list: readonly SetupCategory[]) =>
  list.every(
    (c, i) =>
      i === 0 ||
      SETUP_CATEGORIES.indexOf(list[i - 1] as SetupCategory) < SETUP_CATEGORIES.indexOf(c),
  )

/**
 * The categories a proposed buyer's mandate commits to, each once and in the order of
 * `SETUP_CATEGORIES`, so one choice of categories hashes one way.
 */
export const setupCategoriesJson = z
  .array(z.enum(SETUP_CATEGORIES))
  .min(1)
  .refine(inSetupOrder, `each category once, in the order ${SETUP_CATEGORIES.join(', ')}`)

/**
 * The buyer's mandate an agent proposes: the suppliers it may commit with, the most for one
 * commitment and the most held at once, both in the reserve token's base units, an optional limit
 * on what it commits over a rolling window, and when the mandate ends, in unix seconds. Every
 * other field of the mandate is the console's, and the card shows each.
 *
 * `categories` is optional and joined this shape after setups were first signed, without a new
 * version of anything. That holds because canonical JSON leaves out a field that's absent, so a
 * proposal without categories, its terms hash and the hash of what a person approved stay byte for
 * byte what they were. `SetupApproval` signs those hashes and no field of the buyer's own, so its
 * typed data is unchanged. The mandate that carries categories out already has them at its own
 * version. And every reader of a new proposal is strict, so a server built before the field refuses
 * a proposal that carries it, and none reads one while leaving its categories out.
 *
 * `priceLimit` joined the same way, and for the same reasons hashes as before when it's absent. It
 * is the most one commitment's price may come to, in micros, which the mandate carries as its
 * `priceCapPerCommitment`. The lock never reads a price, so the SDK's check and Avow's API are the
 * two layers that hold an agent to it.
 *
 * `approvalAbovePrice` joined the same way, and hashes as before when it's absent. It is the price
 * above which the person approves the one booking, in micros, which the mandate carries under the
 * same name. The same two layers hold an agent to it, and no chain does.
 */
export const setupBuyerJson = z.strictObject({
  suppliers: z
    .array(z.string().regex(BUSINESS_ID))
    .min(1)
    .max(SETUP_SUPPLIERS_MAX)
    .refine((s) => new Set(s).size === s.length, 'each supplier once'),
  /** Left out, the console chooses, as it did before an agent could propose categories. */
  categories: setupCategoriesJson.optional(),
  capPerCommitment: u256,
  capOpenReserves: u256,
  /** Left out, the mandate puts no limit on one commitment's price, as before the field existed. */
  priceLimit: u256.optional(),
  pricePeriodLimit: z.strictObject({ amount: u256, period: u64 }).nullable(),
  /** Left out, no price is asked about, as before the field existed. */
  approvalAbovePrice: u256.optional(),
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
  /** Present exactly when the proposal names categories. */
  categories: setupReasonJson.optional(),
  capPerCommitment: setupReasonJson,
  capOpenReserves: setupReasonJson,
  /** Present exactly when the proposal limits one commitment's price. */
  priceLimit: setupReasonJson.optional(),
  /** Present exactly when the proposal holds a limit over a period. */
  pricePeriodLimit: setupReasonJson.optional(),
  /** Present exactly when the proposal asks above a price. */
  approvalAbovePrice: setupReasonJson.optional(),
  expiry: setupReasonJson,
})
export type SetupBuyerReasons = z.infer<typeof setupBuyerReasonsJson>

/** Why the agent proposes a seller's mandate, one line for the whole of it. */
export const setupSellerReasonsJson = z.strictObject({ terms: setupReasonJson })

/** The mandates proposed and the reasons for them, as a setup and a connect request both carry them. */
export const proposalShape = {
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
export function reasonsFit(t: {
  buyer: SetupBuyer | null
  seller: SellerMandateTerms | null
  reasons: { buyer: SetupBuyerReasons | null; seller: unknown }
}): boolean {
  if ((t.buyer === null) !== (t.reasons.buyer === null)) return false
  if ((t.seller === null) !== (t.reasons.seller === null)) return false
  if (t.buyer && t.reasons.buyer) {
    const period = t.buyer.pricePeriodLimit !== null
    if (period !== (t.reasons.buyer.pricePeriodLimit !== undefined)) return false
    const categories = t.buyer.categories !== undefined
    if (categories !== (t.reasons.buyer.categories !== undefined)) return false
    const price = t.buyer.priceLimit !== undefined
    if (price !== (t.reasons.buyer.priceLimit !== undefined)) return false
    const asks = t.buyer.approvalAbovePrice !== undefined
    if (asks !== (t.reasons.buyer.approvalAbovePrice !== undefined)) return false
  }
  return true
}

/** Whether a proposal proposes a mandate at all. */
export const proposes = (t: { buyer: unknown; seller: unknown }) =>
  t.buyer !== null || t.seller !== null

/**
 * A proposal an agent sends with its connect request: a buyer's mandate, a seller's mandate or
 * both, with a reason for each limit. It proposes at least one mandate, and its reasons fit.
 */
export const agentProposalJson = z
  .strictObject(proposalShape)
  .refine(proposes, 'a proposal proposes a mandate')
  .refine(reasonsFit, 'one reason for each limit proposed')
export type AgentProposal = z.infer<typeof agentProposalJson>

/**
 * Avow's trial proposal, which an SDK builds for an agent told only to try Avow. It names Avow's
 * test businesses and asks for small limits for a week. The SDK writes its reasons, not the agent,
 * so a card that finds them shows them under `TRIAL_PROPOSAL_LABEL` and never quotes them as the
 * agent's words. `isTrialProposal` says whether a proposal is exactly this one.
 */
export const TRIAL_PROPOSAL_LABEL = "Avow's trial proposal"

/** The categories the trial asks for, test services and GPU time. */
export const TRIAL_CATEGORIES = [
  COMPUTE_CATEGORY,
  SERVICE_CATEGORY,
] as const satisfies readonly SetupCategory[]

/** The most for one commitment the trial asks for, $20 in base units. */
export const TRIAL_CAP_PER_COMMITMENT = 20_000_000n

/** The most held at once the trial asks for, $50 in base units. */
export const TRIAL_CAP_OPEN_RESERVES = 50_000_000n

/** How many days the trial's mandate runs, to the end of that day in UTC. */
export const TRIAL_DAYS = 7n

/** The reasons the SDK writes for the trial, the same for every agent. */
export const TRIAL_BUYER_REASONS = {
  suppliers:
    "Avow's test sellers and its demo GPU supplier, each a test business, for a first deal",
  categories: 'Test services from the test sellers and GPU time from the demo supplier',
  capPerCommitment: 'Enough for one small test deal in test dollars',
  capOpenReserves: 'Room for two or three test deals open at once',
  expiry: 'A week to try Avow, after which the authority ends by itself',
} as const satisfies SetupBuyerReasons

/** When the trial's mandate ends if it's proposed at `now`: the last second of the seventh day on, in UTC. */
export const trialExpiry = (now: bigint): bigint => endOfUtcDay(now + TRIAL_DAYS * DAY)

/**
 * Avow's trial proposal for a buyer, naming `suppliers`, which are Avow's test businesses as the
 * deployment lists them. It refuses more suppliers than a proposal holds.
 */
export function trialProposal(
  suppliers: readonly string[],
  now: bigint,
): { buyer: SetupBuyer; reasons: SetupBuyerReasons } {
  const unique = [...new Set(suppliers)]
  if (unique.length === 0) throw new RangeError('The trial names at least one test business')
  if (unique.length > SETUP_SUPPLIERS_MAX) {
    throw new RangeError(`The trial names at most ${SETUP_SUPPLIERS_MAX} test businesses`)
  }
  return {
    buyer: {
      suppliers: unique,
      categories: [...TRIAL_CATEGORIES],
      capPerCommitment: TRIAL_CAP_PER_COMMITMENT,
      capOpenReserves: TRIAL_CAP_OPEN_RESERVES,
      pricePeriodLimit: null,
      expiry: trialExpiry(now),
    },
    reasons: { ...TRIAL_BUYER_REASONS },
  }
}

/**
 * Whether a proposal is Avow's trial proposal, read at `now`: a buyer's mandate only, every
 * supplier one of `testBusinesses`, the trial's categories and limits, no limit over a period, an
 * end no later than the trial's, and exactly the trial's reasons. Only a proposal that passes may be
 * shown under `TRIAL_PROPOSAL_LABEL`, so an agent can't pass off its own words or larger limits as
 * Avow's.
 */
export function isTrialProposal(
  p: AgentProposal | Pick<AgentProposal, 'buyer' | 'seller' | 'reasons'>,
  c: { now: bigint; testBusinesses: readonly string[] },
): boolean {
  const b = p.buyer
  if (b === null || p.seller !== null || p.reasons.seller !== null) return false
  return (
    b.suppliers.every((s) => c.testBusinesses.includes(s)) &&
    canonicalJson(b.categories ?? null) === canonicalJson(TRIAL_CATEGORIES) &&
    b.capPerCommitment === TRIAL_CAP_PER_COMMITMENT &&
    b.capOpenReserves === TRIAL_CAP_OPEN_RESERVES &&
    b.pricePeriodLimit === null &&
    b.expiry > c.now &&
    b.expiry <= trialExpiry(c.now) &&
    canonicalJson(p.reasons.buyer) === canonicalJson(TRIAL_BUYER_REASONS)
  )
}

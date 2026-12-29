import { type Address, type Hex, hashTypedData, isAddressEqual, keccak256, stringToHex } from 'viem'
import { z } from 'zod'
import { agentLabelJson, heldAgentLabelJson } from './agent-connect.js'
import { formatPeriod, formatUsd } from './amount-words.js'
import {
  BUSINESS_NAME_RULE,
  businessNameFits,
  defaultBusinessName,
  HELD_BUSINESS_NAME_MAX,
} from './business-name.js'
import { canonicalJson } from './canonical.js'
import { COUNTRY_RULE, isCountry } from './countries.js'
import { type AvowDomain, domain } from './eip712.js'
import { COUNTRY_CODE } from './fields.js'
import { hexBytes, u64, u256 } from './json-fields.js'
import { isPricePeriodLimit, neverAsksProblem } from './mandate.js'
import { agentReadsAskPrice, readsMandateVersionsJson } from './mandate-reading.js'
import type { ReasonCode } from './reasons.js'
import { type SellerMandateTerms, sellerMandateTermsProblem } from './seller-mandate.js'
import { type SetupAsked, setupAskedJson, setupAskedProblem } from './setup-asked.js'
import {
  firmQuoteProblem,
  type SetupBooking,
  sameSetupBooking,
  setupBookingJson,
  setupBookingProblem,
} from './setup-booking.js'
import {
  budgetBuyer,
  isBudgetBuyer,
  type SetupAllowed,
  type SetupBudget,
  type SetupBudgetChoice,
  setupAllowedJson,
  setupBudgetJson,
  setupBudgetProblem,
  setupBudgetWeeklyDefault,
} from './setup-budget.js'
import { SETUP_LIFETIME } from './setup-lifetime.js'
import { optionsApart, type SetupAlternative, setupAlternativesJson } from './setup-options.js'
import {
  proposalShape,
  proposes,
  reasonsFit,
  type SetupBuyer,
  setupBuyerJson,
  setupSellerJson,
} from './setup-proposal.js'
import { DAY, endOfUtcDay } from './utc-day.js'
import { MESSAGE_VERSIONS } from './version.js'
import type { Parsed } from './wire.js'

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

export { SETUP_LIFETIME }

/**
 * The business a person approves: its name and its country, as ISO 3166-1 alpha-2. It reads an
 * approval Avow kept too, so any two capital letters read, and `setupApprovedProblem` holds a new
 * approval's country to `COUNTRIES`.
 */
export const setupBusinessJson = z.strictObject({
  legalName: z.string().refine(businessNameFits, BUSINESS_NAME_RULE),
  country: z.string().regex(COUNTRY_CODE),
})
export type SetupBusiness = z.infer<typeof setupBusinessJson>

/**
 * The business the agent drafts, with what its person told it. A name or country the person didn't
 * give is left out, so nothing downstream takes a default for the person's word. The setup page then
 * gets both, the name from the person, starting from `defaultBusinessName` where the setup carries a
 * booking, and the country from the browser. The approval always names both. An absent field leaves the terms hashing as canonical JSON does, so a
 * draft with both hashes as before either could be left out. A deployment says whether it takes a
 * draft without them, as `SetupChoices.businessOptional`. A country it gives is one of `COUNTRIES`.
 */
export const setupDraftBusinessJson = setupBusinessJson
  .extend({ country: setupBusinessJson.shape.country.refine(isCountry, COUNTRY_RULE) })
  .partial()
export type SetupDraftBusiness = z.infer<typeof setupDraftBusinessJson>

/**
 * A business draft read back from a request Avow holds, under the cap names had before, and with a
 * country from before the list.
 */
const heldSetupBusinessJson = setupBusinessJson.partial().extend({
  legalName: z.string().trim().min(1).max(HELD_BUSINESS_NAME_MAX).optional(),
})

/** The fields of a business draft, in the order an ask for the missing ones names them. */
export const SETUP_BUSINESS_FIELDS = ['legalName', 'country'] as const
export type SetupBusinessField = (typeof SETUP_BUSINESS_FIELDS)[number]

/** What a business draft leaves out. */
export const setupBusinessMissing = (business: SetupDraftBusiness): SetupBusinessField[] =>
  SETUP_BUSINESS_FIELDS.filter((f) => business[f] === undefined)

/** Whether a setup that proposes a seller's mandate names its business and country in full. */
const sellerNamesBusiness = (t: { business: SetupDraftBusiness; seller: unknown }) =>
  t.seller === null || setupBusinessMissing(t.business).length === 0
const SELLER_NAMES_BUSINESS = "a setup that sells names its business and the business's country"

const proposalFields = {
  /** The network the setup is for, as its chain id. Avow takes a setup only for its own chain. */
  chainId: z.number().int().positive(),
  ...proposalShape,
  /**
   * The mandate versions the agent reads, which it says only where the deployment's setup choices
   * say `askAbovePrice`, so an absent field leaves the terms hashing as before. It's for the page and
   * Avow, as `agentReadsAskPrice` says, and is no limit a person approves.
   */
  readsMandateVersions: readsMandateVersionsJson.optional(),
  /**
   * The one booking the setup approves beside its buyer's mandate, or absent for a setup that
   * approves ongoing authority alone. An absent field leaves the terms hashing as before.
   */
  booking: setupBookingJson.optional(),
  /**
   * What the person asked for, as the agent read it, when the setup was proposed for a want, or
   * absent otherwise. The setup page shows it in quotes as the agent's words, the terms hash covers
   * it, so the approval binds it, and an absent field leaves the terms hashing as before. With a
   * booking, the booking carries it out, as `setupAskedProblem` reads it.
   */
  asked: setupAskedJson.optional(),
  /**
   * A budget the person may choose instead of allowing the booking once, or absent for a setup that
   * offers none. It comes only beside a booking, and an absent field leaves the terms hashing as
   * before. `setup-budget.ts` describes the two choices.
   */
  budget: setupBudgetJson.optional(),
  /**
   * The other bookings the person may pick instead of `booking`, each a different seller's, or
   * absent for a setup that offers one booking. They come only beside a booking, and an absent
   * field leaves the terms hashing as before. `setup-options.ts` describes the choice.
   */
  alternatives: setupAlternativesJson.optional(),
}

/** Whether a budget comes only beside the booking it's offered with. */
const budgetBesideBooking = (t: { booking?: unknown; budget?: unknown }) =>
  t.budget === undefined || t.booking !== undefined

/**
 * The terms of a setup as Avow holds them: what the agent drafted of the business, the agent's name, the network,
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
  .refine(budgetBesideBooking, 'a budget comes only beside a booking')
  .refine(optionsApart, "alternatives come beside a booking, each another seller's")
  .refine(sellerNamesBusiness, SELLER_NAMES_BUSINESS)
export type SetupTerms = z.infer<typeof setupTermsJson>

/**
 * The name a setup's agent drafted, or `defaultBusinessName` when the agent gave none. The setup page
 * offers that one where the setup carries a booking. Any other setup's page may leave the name for
 * the person to type, so don't tell a person that page shows it.
 */
export const setupBusinessName = (request: {
  id: string
  terms: Pick<SetupTerms, 'business'>
}): string => request.terms.business.legalName ?? defaultBusinessName(request.id)

/**
 * What an agent sends to start a setup, signed by its own key under the factory, since no lock is
 * its yet. A new business's name and the agent's name are held to the rules for new ones. An agent
 * that proposes a seller's mandate proves it holds the signing key the mandate binds, with that
 * key's signature over `setupSigningKeyDigest`.
 */
export const setupAskJson = z
  .strictObject({
    terms: z
      .strictObject({ business: setupDraftBusinessJson, label: agentLabelJson, ...proposalFields })
      .refine(proposes, 'a setup proposes a mandate')
      .refine(reasonsFit, 'one reason for each limit proposed')
      .refine(budgetBesideBooking, 'a budget comes only beside a booking')
      .refine(optionsApart, "alternatives come beside a booking, each another seller's")
      .refine(sellerNamesBusiness, SELLER_NAMES_BUSINESS),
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
    /**
     * The booking the person picked, exactly as the agent proposed it, the setup's own or one of
     * its alternatives, when it proposed any. The person can't change it.
     */
    booking: setupBookingJson.optional(),
    /**
     * Which choice the person made for the booking, or absent for an approval from before choices,
     * which reads as allowing it once. An absent field leaves the hash as before.
     */
    allowed: setupAllowedJson.optional(),
  })
  .refine(proposes, 'an approval approves a mandate')
  .refine(
    (a) => a.allowed === undefined || a.booking !== undefined,
    'a choice comes only with a booking',
  )
export type SetupApproved = z.infer<typeof setupApprovedJson>

/** The hash of what the person approved, which their `SetupApproval` names. */
export const setupApprovedHash = (approved: SetupApproved): Hex =>
  keccak256(stringToHex(canonicalJson(approved)))

/**
 * The most a setup may propose or approve, which the deployment sets and publishes. Null for a
 * field means no ceiling, which only `NO_SETUP_CEILINGS` and tests use, since a deployment that
 * takes setups sets every one. `setupCeilingProblem` reads them for the mandates' terms, and
 * `setupKeyLimitProblem` for the key's limits, which a setup's terms don't carry. A change to a
 * buyer's mandate is held to the buyer's ceilings too, by `mandateChangeCeilingProblem`, for each
 * value that widens the mandate in force.
 *
 * A limit over a period has no ceiling of its own. Leaving it out is always allowed, and one that's
 * there only narrows what the mandate allows, so a ceiling on it would refuse a tighter mandate and
 * pass a looser one. The key's daily limit is what holds what an agent moves over time. The price
 * a mandate asks above has none for the same reason, since a mandate without one asks less.
 */
export interface SetupCeilings {
  /** The most a buyer's mandate may allow for one commitment, in base units. */
  readonly capPerCommitment: bigint | null
  /** The most a buyer's mandate may hold at once, in base units. */
  readonly capOpenReserves: bigint | null
  /** The longest a buyer's mandate may run from the moment it's checked, in seconds. */
  readonly lifetime: bigint | null
  /**
   * The most the agent's key may move in a day, in base units. The buyer's mandate carries it as
   * its payment limits, Avow holds every approval to them, and the keychain holds the key to them.
   */
  readonly dailyLimit: bigint | null
  /** The most a seller's mandate may let one order come to, in base units. */
  readonly maxOrderValue: bigint | null
  /** The most a seller's mandate may promise across its open sales, in base units. */
  readonly maxOutstanding: bigint | null
  /** The longest a seller's mandate may run from the moment it's checked, in seconds. */
  readonly sellerLifetime: bigint | null
}

export const NO_SETUP_CEILINGS: SetupCeilings = {
  capPerCommitment: null,
  capOpenReserves: null,
  lifetime: null,
  dailyLimit: null,
  maxOrderValue: null,
  maxOutstanding: null,
  sellerLifetime: null,
}

const ceilingJson = u256.nullable()

/**
 * The ceilings as a deployment publishes them, amounts and seconds as decimal strings and null for
 * none. Every field is named, so a reader never takes a missing field for no ceiling.
 */
export const setupCeilingsJson = z.strictObject({
  capPerCommitment: ceilingJson,
  capOpenReserves: ceilingJson,
  lifetime: u64.nullable(),
  dailyLimit: ceilingJson,
  maxOrderValue: ceilingJson,
  maxOutstanding: ceilingJson,
  sellerLifetime: u64.nullable(),
})

/** Reads a deployment's published ceilings. */
export function parseSetupCeilings(json: unknown): Parsed<SetupCeilings> {
  const parsed = setupCeilingsJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** Why a setup's mandates can't stand, with the words for it, or null when they can. */
export type SetupProblem = { code: ReasonCode; detail: string }

const over = (value: bigint, ceiling: bigint | null): ceiling is bigint =>
  ceiling !== null && value > ceiling

/** A ceiling on how long a mandate runs, in the words a refusal names it with. */
const days = (seconds: bigint) =>
  seconds === DAY ? '1 day' : seconds % DAY === 0n ? `${seconds / DAY} days` : formatPeriod(seconds)

/**
 * Whether a mandate ending at `expiry` runs past a ceiling of `lifetime` counted from `now`. A
 * setup names the day a mandate ends and ends it at that day's last second in UTC, so the ceiling
 * runs to the end of the UTC day it falls on, and a mandate that ends on the ceiling's last day
 * stands whatever the time of day it's checked.
 */
const runsPast = (expiry: bigint, now: bigint, lifetime: bigint | null): lifetime is bigint =>
  lifetime !== null && expiry > endOfUtcDay(now + lifetime)

/**
 * Why values for a buyer's mandate ask for more than the ceilings allow at `now`, or null when they
 * don't. A value left out isn't checked. `asker` names who asks, a setup or a change to a mandate,
 * with the reason it refuses as and the words each refusal names the ceiling with.
 */
export function buyerCeilingProblem(
  b: { capPerCommitment?: bigint; capOpenReserves?: bigint; expiry?: bigint },
  c: { now: bigint; ceilings: SetupCeilings },
  asker: { code: ReasonCode; noun: string },
): SetupProblem | null {
  const ceiling = (detail: string): SetupProblem => ({ code: asker.code, detail })
  const k = c.ceilings
  if (b.capPerCommitment !== undefined && over(b.capPerCommitment, k.capPerCommitment)) {
    return ceiling(
      `The most for one commitment is above the ${formatUsd(k.capPerCommitment)} ${asker.noun} may allow here`,
    )
  }
  if (b.capOpenReserves !== undefined && over(b.capOpenReserves, k.capOpenReserves)) {
    return ceiling(
      `The most held at once is above the ${formatUsd(k.capOpenReserves)} ${asker.noun} may allow here`,
    )
  }
  if (b.expiry !== undefined && runsPast(b.expiry, c.now, k.lifetime)) {
    return ceiling(
      `The buyer's mandate runs longer than the ${days(k.lifetime)} ${asker.noun} may allow here`,
    )
  }
  return null
}

/**
 * Why the mandates a setup proposes or approves ask for more than the ceilings allow at `now`, or
 * null when they don't. Each refusal names the ceiling it passed, so an agent can say what a setup
 * may ask for here. An agent's SDK runs it before it sends a proposal, and `setupTermsProblem`
 * runs it last.
 */
export function setupCeilingProblem(
  t: { buyer: SetupBuyer | null; seller: SellerMandateTerms | null },
  c: { now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const ceiling = (detail: string): SetupProblem => ({ code: 'setup.over_ceiling', detail })
  const k = c.ceilings
  if (t.buyer) {
    const problem = buyerCeilingProblem(t.buyer, c, { code: 'setup.over_ceiling', noun: 'a setup' })
    if (problem) return problem
  }
  const s = t.seller
  if (s) {
    if (over(s.maxOrderValue, k.maxOrderValue)) {
      return ceiling(
        `The most for one order is above the ${formatUsd(k.maxOrderValue)} a setup may allow here`,
      )
    }
    if (over(s.maxOutstanding, k.maxOutstanding)) {
      return ceiling(
        `The most promised at once is above the ${formatUsd(k.maxOutstanding)} a setup may allow here`,
      )
    }
    if (runsPast(s.expiry, c.now, k.sellerLifetime)) {
      return ceiling(
        `The seller's mandate runs longer than the ${days(k.sellerLifetime)} a setup may allow here`,
      )
    }
  }
  return null
}

/**
 * Why a daily limit on the agent's key asks for more than the ceilings allow, or null when it
 * doesn't. The setup page sets it, so the page checks what the person typed with this, and Avow
 * checks the mandate that carries it with `setupKeyLimitProblem`.
 */
export function setupDailyLimitProblem(
  amount: bigint,
  ceilings: SetupCeilings,
): SetupProblem | null {
  const most = ceilings.dailyLimit
  if (most === null || amount <= most) return null
  return {
    code: 'setup.over_ceiling',
    detail: `The agent's key moves more in a day than the ${formatUsd(most)} a setup may allow here`,
  }
}

/**
 * Why a budget an agent offers beside `booking` can't stand at `now`, or null when it can: at its
 * own amount and total for the week as `setupBudgetProblem` reads it, with the mandate
 * `budgetBuyer` builds from it within the ceilings and its amount a day within the daily ceiling,
 * since the agent's key moves up to the amount a day. `setupTermsProblem` runs it on an offered
 * budget, and an agent's SDK runs it before it offers one, so it offers none nobody could approve.
 */
export function setupOfferedBudgetProblem(
  budget: SetupBudget,
  booking: SetupBooking,
  c: { now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  return (
    setupBudgetProblem(budget, budget, booking, c.now) ??
    setupCeilingProblem({ buyer: budgetBuyer(budget, budget), seller: null }, c) ??
    setupDailyLimitProblem(budget.amount, c.ceilings)
  )
}

/**
 * Why the payment limits a setup's buyer's mandate gives the agent's key ask for more than the
 * ceilings allow, or null when they don't. The setup page sets them, not the agent, so they're
 * outside a setup's terms and are read from the mandate that carries them out. Each limit holds no
 * more than the daily ceiling over a window of at least a day, so no shorter window lets the key
 * move more in a day.
 *
 * The one exception is a setup that approves one booking, whose key gets a one-time limit, a period
 * of 0, which never refills. `oneTime` is that booking's reserve in the token's base units, and a
 * one-time limit passes only when it's exactly that amount, within the daily ceiling. It moves less
 * over the key's whole life than a daily limit of the same amount moves in a day. Any other
 * one-time limit is refused as `setup.terms_invalid`, with no booking or with one, whether or not
 * the deployment sets a daily ceiling. With no booking, `oneTime` is null and every limit under a
 * day is refused as before where a daily ceiling is set.
 */
export function setupKeyLimitProblem(
  limits: readonly { amount: bigint; period: bigint }[],
  ceilings: SetupCeilings,
  oneTime: bigint | null = null,
): SetupProblem | null {
  // A one-time limit is refused wherever it isn't exactly a booking's reserve, whatever the
  // deployment's ceilings, so a deployment that sets no daily ceiling never admits one either.
  for (const l of limits) {
    if (l.period === 0n && (oneTime === null || l.amount !== oneTime)) {
      return {
        code: 'setup.terms_invalid',
        detail:
          "The agent's key has a one-time limit, which a setup gives only for exactly the reserve of the one booking it approves",
      }
    }
  }
  if (ceilings.dailyLimit === null) return null
  for (const l of limits) {
    const over = setupDailyLimitProblem(l.amount, ceilings)
    if (over) return over
    if (l.period === 0n) continue
    if (l.period < DAY) {
      return {
        code: 'setup.over_ceiling',
        detail:
          "The agent's key has a limit over less than a day, which a setup can't hold to its daily ceiling",
      }
    }
  }
  return null
}

/**
 * What `setupTermsProblem` reads of a setup's terms, or of the proposal a connect request carries:
 * the mandates, and the booking and the person's ask that only a setup carries. A server that holds
 * a proposal to the spec's check takes this type, so a field the check reads is named where it's
 * passed and a new one is a compile error there.
 */
export interface SetupTermsToCheck {
  buyer: SetupBuyer | null
  seller: SellerMandateTerms | null
  /** The one booking a setup approves, which only a setup carries. */
  booking?: SetupBooking | undefined
  /** What the person asked for, which only a setup `want` proposed carries. */
  asked?: SetupAsked | undefined
  /**
   * The budget offered beside the booking. A proposal passes the one it offers, and an approval
   * passes it only when the person chose it, so a budget left unchosen isn't held to ceilings that
   * fell after the ask.
   */
  budget?: SetupBudget | undefined
  /** The person's choice for the booking, which only an approval carries. */
  allowed?: SetupAllowed | undefined
  /**
   * The other bookings a proposal offers beside `booking`. Only a proposal carries them, since an
   * approval names the one booking the person picked.
   */
  alternatives?: readonly SetupAlternative[] | undefined
}

/**
 * Why the mandates a setup proposes or approves can't stand at `now`, or null when they can. A
 * buyer's mandate allows something above zero for one commitment, no more for one than at once,
 * ends after `now`, and holds any limit over a period to one that can stand and that one booking at
 * its price limit fits, since no agent can enroll with a mandate that doesn't. A price it asks above
 * is above zero and could ask, as `neverAsksProblem` reads it. A seller's mandate
 * binds a signing key other than the agent's own key. A booking, when there is one, stands beside
 * them as `setupBookingProblem` reads it, and a firm quote it carries is for exactly that booking
 * and the agent's key, as `firmQuoteProblem` reads it, refused with its own `firm_quote.*` or
 * `terms.*` code. A booking proposed beside the person's ask carries the ask out, as
 * `setupAskedProblem` reads it, refused with its `booking.*` code. Then each is held to the
 * ceilings by `setupCeilingProblem`. It reads only what's in front of it.
 *
 * A budget offered beside the booking proposes its total for the week at exactly
 * `setupBudgetWeeklyDefault` of its amount, since only the person changes the total. It stands at
 * its own amount and total as `setupBudgetProblem` reads it, and its mandate and amount a day are
 * held to the ceilings too, so an agent can't offer a choice nobody could approve. When the person
 * chose the budget, the buyer's mandate is exactly the one `budgetBuyer` builds at the amount and
 * total they chose, which stands beside the booking in place of the narrow mandate Allow once
 * approves. A choice for Allow once, or none, is held to `setupBookingProblem` as before.
 */
export function setupTermsProblem(
  t: SetupTermsToCheck,
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.terms_invalid', detail })
  if (t.buyer === null && t.seller === null) return no('A setup proposes a mandate')
  const b = t.buyer
  if (b) {
    if (b.capPerCommitment <= 0n) return no('The most for one commitment is above zero')
    if (b.priceLimit !== undefined && b.priceLimit <= 0n) {
      return no("The most for one commitment's price is above zero")
    }
    if (b.capPerCommitment > b.capOpenReserves) {
      return no('The most for one commitment is no more than the most held at once')
    }
    if (b.expiry <= c.now) return no("The buyer's mandate ends after now")
    if (b.pricePeriodLimit !== null && !isPricePeriodLimit(b.pricePeriodLimit)) {
      return no('The limit over a period is an amount above zero over a window that can stand')
    }
    if (b.approvalAbovePrice !== undefined) {
      if (b.approvalAbovePrice <= 0n) return no('The price it asks above is above zero')
      const never = neverAsksProblem(b)
      if (never) return no(never)
    }
  }
  const s = t.seller
  if (s) {
    if (sellerMandateTermsProblem(s) !== null) return no("The seller's mandate isn't well formed")
    if (isAddressEqual(s.signingKey, c.agentKey)) {
      return no("The seller's signing key is a key of its own, apart from the agent's key")
    }
    if (s.expiry <= c.now) return no("The seller's mandate ends after now")
  }
  if (t.budget !== undefined && t.booking === undefined) return no('A budget comes with a booking')
  if (t.allowed !== undefined && t.booking === undefined) {
    return no('A choice comes with a booking')
  }
  if (t.alternatives !== undefined) {
    if (t.allowed !== undefined) return no('An approval names the one booking the person picked')
    if (!optionsApart(t)) {
      return no(
        "Alternatives come beside a booking, each another seller's under its own commitment",
      )
    }
  }
  // The agent proposes the week's total at its default, and only the person changes it on the page.
  if (
    t.budget !== undefined &&
    t.budget.weeklyTotal !== setupBudgetWeeklyDefault(t.budget.amount)
  ) {
    return no("The agent proposes the week's total as three bookings at the budget's amount")
  }
  if (t.booking !== undefined) {
    const chosen: SetupBudgetChoice | null = t.allowed?.kind === 'budget' ? t.allowed : null
    if (chosen !== null) {
      const mismatch = (detail: string): SetupProblem => ({
        code: 'setup.approval_mismatch',
        detail,
      })
      if (t.budget === undefined) return mismatch('The agent offered no budget')
      if (t.seller !== null) return no("A setup with a booking proposes no seller's mandate")
      if (!isBudgetBuyer(t.buyer, t.budget, chosen)) {
        return mismatch(
          "The buyer's mandate is the budget the person chose, at their amount and total for the week",
        )
      }
      const budgeted = setupBudgetProblem(t.budget, chosen, t.booking, c.now)
      if (budgeted) return budgeted
      const daily = setupDailyLimitProblem(chosen.amount, c.ceilings)
      if (daily) return daily
    } else {
      const booked = setupBookingProblem(t.booking, t, c.now)
      if (booked) return booked
      if (t.budget !== undefined) {
        const offered = setupOfferedBudgetProblem(t.budget, t.booking, c)
        if (offered) return offered
      }
    }
    // The page opens with what the person asked for, so the booking beside it has to carry it out.
    const unasked = t.asked === undefined ? null : setupAskedProblem(t.asked, t.booking)
    if (unasked) return unasked
    // A booking's firm quote fixes every other field of it, for this agent's key.
    const quoted = firmQuoteProblem(t.booking, { buyerKey: c.agentKey, now: c.now })
    if (quoted) {
      return { code: quoted, detail: "The seller's firm quote isn't for exactly this booking" }
    }
  }
  // Each other booking the person may pick stands as the setup's own would, beside the mandate
  // allowing it once needs, so whichever the person picks can be approved.
  for (const alt of t.alternatives ?? []) {
    const problem = alternativeProblem(alt, t, c)
    if (problem) return problem
  }
  // `validateMandate` refuses a mandate with these limits, so the agent could never enroll with it.
  // It's read after a budget's own check, which says the same of one in the budget's words.
  if (
    b?.priceLimit !== undefined &&
    b.pricePeriodLimit !== null &&
    b.priceLimit > b.pricePeriodLimit.amount
  ) {
    return no(
      `The most for one booking is no more than the limit over ${days(b.pricePeriodLimit.period)}`,
    )
  }
  return setupCeilingProblem(t, c)
}

/**
 * Why a booking offered beside a setup's own can't stand at `now`, or null when it can: the checks
 * `setupTermsProblem` runs on a setup's one booking, with the mandate allowing this one once in
 * place of the setup's, the budget offered beside every option, and that mandate within the
 * ceilings.
 */
function alternativeProblem(
  alt: SetupAlternative,
  t: Pick<SetupTermsToCheck, 'seller' | 'asked' | 'budget'>,
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const booked = setupBookingProblem(alt.booking, { buyer: alt.buyer, seller: t.seller }, c.now)
  if (booked) return booked
  if (t.budget !== undefined) {
    const offered = setupOfferedBudgetProblem(t.budget, alt.booking, c)
    if (offered) return offered
  }
  const unasked = t.asked === undefined ? null : setupAskedProblem(t.asked, alt.booking)
  if (unasked) return unasked
  const quoted = firmQuoteProblem(alt.booking, { buyerKey: c.agentKey, now: c.now })
  if (quoted) {
    return { code: quoted, detail: "The seller's firm quote isn't for exactly this booking" }
  }
  return setupCeilingProblem({ buyer: alt.buyer, seller: null }, c)
}

/**
 * Why a setup can't name this country for its new business, or null when it can. A country nobody
 * gave is no problem here, since the person's page fills it in.
 */
export const setupCountryProblem = (business: SetupDraftBusiness): SetupProblem | null =>
  business.country === undefined || isCountry(business.country)
    ? null
    : {
        code: 'setup.terms_invalid',
        detail: `The business's country has to be ${COUNTRY_RULE}`,
      }

/**
 * Why what the person approved can't carry out what the agent proposed, or null when it can. The
 * person may change any limit, and may approve one mandate and leave the other, so each is
 * approved on its own terms. They can't approve a mandate nobody proposed, and a seller's mandate
 * keeps the signing key the agent proved it holds, and a booking is approved exactly as proposed,
 * since its terms hash is what the supplier signs. The business's country is one of `COUNTRIES`.
 * What they approved is then held to
 * `setupTermsProblem`, ceilings and all, beside the person's ask the agent proposed, which the
 * person can't change.
 */
export const setupApprovedProblem = (
  proposed: ProposedChoices,
  approved: SetupApproved,
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null =>
  // The person's page can fill in or change the country, so it's held to the list here, before their
  // passkey's approval of it is taken.
  setupCountryProblem(approved.business) ?? setupChoicesProblem(proposed, approved, c)

/** What a setup proposed that its person's choices are held to. */
type ProposedChoices = Pick<
  SetupTerms,
  'buyer' | 'seller' | 'booking' | 'asked' | 'budget' | 'alternatives' | 'readsMandateVersions'
>

/**
 * `setupApprovedProblem` for everything but the business, which a join reads for a business that
 * exists already, since its name and country are Avow's own record.
 */
export function setupChoicesProblem(
  proposed: ProposedChoices,
  approved: Omit<SetupApproved, 'business'>,
  c: { agentKey: Address; now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const no = (detail: string): SetupProblem => ({ code: 'setup.approval_mismatch', detail })
  if (approved.buyer !== null && proposed.buyer === null) {
    return no("The agent didn't propose a buyer's mandate")
  }
  if (approved.buyer?.approvalAbovePrice !== undefined && !agentReadsAskPrice(proposed)) {
    return no(
      "The agent's software can't read a mandate that asks above a price, so it has to update first",
    )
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
  const offered = [proposed.booking, ...(proposed.alternatives ?? []).map((a) => a.booking)]
  const picked =
    proposed.alternatives === undefined
      ? sameSetupBooking(approved.booking, proposed.booking)
      : offered.some((b) => b !== undefined && sameSetupBooking(approved.booking, b))
  if (!picked) {
    return no(
      proposed.alternatives === undefined
        ? 'A setup approves exactly the booking the agent proposed, or none was proposed'
        : 'A setup approves exactly one of the bookings the agent proposed',
    )
  }
  if (approved.allowed?.kind === 'budget' && proposed.budget === undefined) {
    return no('The agent offered no budget')
  }
  const budget = approved.allowed?.kind === 'budget' ? proposed.budget : undefined
  return setupTermsProblem({ ...approved, asked: proposed.asked, budget }, c)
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

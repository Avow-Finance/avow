import { z } from 'zod'
import { BUSINESS_ID } from './fields.js'
import { address, bytes32, u64, u256 } from './json-fields.js'
import {
  isPricePeriodLimit,
  neverAsksProblem,
  reserveRuleBeside,
  validateMandate,
} from './mandate.js'
import {
  SETUP_SUPPLIERS_MAX,
  type SetupCategory,
  setupCategoriesJson,
  setupReasonJson,
} from './setup-proposal.js'
import { buyerCeilingProblem, type SetupCeilings, type SetupProblem } from './setup-request.js'
import type { ApprovalRule, Mandate, PricePeriodLimit } from './types.js'

/**
 * One request that changes a buying agent's mandate in several ways at once: suppliers added and
 * removed together, the categories it commits to, and any of its limits, each change with a line in
 * the agent's own words saying why. Each change names the value it replaces beside the value asked
 * for, so a card shows both, and the request's basis names the mandate it was asked against, so a
 * change after it was asked makes it stale.
 *
 * It's still only a request. It grants nothing, no call an agent can reach decides it, and the
 * account's root key decides it by signing an `ApprovalDecision` over these exact terms. The
 * mandate that carries an approval out is `changedMandate`'s, with exactly these changes and
 * nothing else.
 */

const supplierIdsJson = z
  .array(z.string().regex(BUSINESS_ID))
  .max(SETUP_SUPPLIERS_MAX)
  .refine((s) => new Set(s).size === s.length, 'each supplier once')

const periodJson = z.strictObject({ amount: u256, period: u64 })

/** A limit's value now and the value asked for, which differ. */
const step = <T extends z.ZodType>(value: T) => z.strictObject({ from: value, to: value })

/** The categories a mandate holds now, which may be any its console set. */
const heldCategoriesJson = z.array(z.string().min(1).max(64)).max(16)

/** Why the agent asks for each change, one line for each, present exactly when the change is. */
export const mandateChangeReasonsJson = z.strictObject({
  suppliers: setupReasonJson.optional(),
  categories: setupReasonJson.optional(),
  capPerCommitment: setupReasonJson.optional(),
  capOpenReserves: setupReasonJson.optional(),
  pricePeriodLimit: setupReasonJson.optional(),
  approvalAbovePrice: setupReasonJson.optional(),
  expiry: setupReasonJson.optional(),
})

export type MandateChangeReasons = z.infer<typeof mandateChangeReasonsJson>

/** What a change may change, in the order a card shows it. */
export const MANDATE_CHANGE_FIELDS = [
  'suppliers',
  'categories',
  'capPerCommitment',
  'capOpenReserves',
  'pricePeriodLimit',
  'approvalAbovePrice',
  'expiry',
] as const
export type MandateChangeField = (typeof MANDATE_CHANGE_FIELDS)[number]

/** Whether two limits over a period are the same, where null is no limit. */
export const samePeriodLimit = (a: PricePeriodLimit | null, b: PricePeriodLimit | null) =>
  a === null || b === null ? a === b : a.amount === b.amount && a.period === b.period

/** Whether two lists hold the same entries, in any order. */
export const sameEntries = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x))

/**
 * The terms of a change to a buyer's mandate. It changes at least one thing, each change replaces
 * a value with a different one, suppliers are added or removed but never both for one supplier, a
 * limit over a period it asks for can stand, and a reason comes for exactly each change.
 */
export const mandateChangeTermsJson = z
  .strictObject({
    suppliers: z
      .strictObject({ add: supplierIdsJson, remove: supplierIdsJson })
      .refine((s) => s.add.length + s.remove.length > 0, 'a supplier added or removed')
      .refine(
        (s) => s.add.every((x) => !s.remove.includes(x)),
        'a supplier added or removed, not both',
      )
      .optional(),
    categories: z
      .strictObject({ from: heldCategoriesJson, to: setupCategoriesJson })
      .refine((c) => !sameEntries(c.from, c.to), 'other categories than the mandate holds')
      .optional(),
    capPerCommitment: step(u256)
      .refine((s) => s.to > 0n && s.to !== s.from, 'a new limit above zero')
      .optional(),
    capOpenReserves: step(u256)
      .refine((s) => s.to > 0n && s.to !== s.from, 'a new limit above zero')
      .optional(),
    pricePeriodLimit: step(periodJson.nullable())
      .refine((s) => !samePeriodLimit(s.from, s.to), 'another limit over a period')
      .refine(
        (s) => s.to === null || isPricePeriodLimit(s.to),
        'a limit over a period that can stand',
      )
      .optional(),
    // Null is a mandate that asks about no price.
    approvalAbovePrice: step(u256.nullable())
      .refine((s) => s.to !== s.from, 'another price to ask above')
      .refine((s) => s.to === null || s.to > 0n, 'a price above zero')
      .optional(),
    // The keychain holds the agent's key to the end its first mandate set, and a mandate that
    // replaces it can't move that, so a change asks only for an earlier end, which the SDK and
    // Avow's API hold the agent to.
    expiry: step(u64)
      .refine((s) => s.to < s.from, 'an earlier end')
      .optional(),
    reasons: mandateChangeReasonsJson,
  })
  .refine(
    (t) => MANDATE_CHANGE_FIELDS.some((f) => t[f] !== undefined),
    'a change changes something',
  )
  .refine(
    (t) =>
      MANDATE_CHANGE_FIELDS.every((f) => (t[f] === undefined) === (t.reasons[f] === undefined)),
    'one reason for each change',
  )
export type MandateChangeTerms = z.infer<typeof mandateChangeTermsJson>

/**
 * The state a change was asked against, which Avow reads itself: the hash of the mandate it would
 * replace, and for each supplier it adds, in the order it adds them, the account the lock would
 * name and how many times that account's place on the lock had changed. The lock names a supplier
 * only while its count stands, so a removal after the approval is never undone by it.
 */
export const mandateChangeBasisJson = z.strictObject({
  mandate: bytes32,
  added: z
    .array(z.strictObject({ supplier: address, supplierChanges: u256 }))
    .max(SETUP_SUPPLIERS_MAX),
})

/**
 * Why a change can't apply to `current`, or null when it can: each value it replaces is the one the
 * mandate holds now, every supplier it removes is named and every one it adds isn't, it leaves at
 * least one supplier where the mandate names some, and the mandate it leaves names a supplier or a
 * category, holds no more for one commitment than at once, ends after `now` and is well formed.
 */
export function mandateChangeProblem(
  current: Mandate,
  t: MandateChangeTerms,
  now: bigint,
): string | null {
  if (t.suppliers) {
    if (t.suppliers.remove.some((s) => !current.suppliers.includes(s))) {
      return 'It removes a supplier the mandate does not name'
    }
    if (t.suppliers.add.some((s) => current.suppliers.includes(s))) {
      return 'It adds a supplier the mandate already names'
    }
  }
  if (t.categories && !sameEntries(t.categories.from, current.categories)) {
    return 'The categories it replaces are not the ones the mandate holds'
  }
  if (t.capPerCommitment && t.capPerCommitment.from !== current.capPerCommitment) {
    return 'The most for one commitment it replaces is not the one the mandate holds'
  }
  if (t.capOpenReserves && t.capOpenReserves.from !== current.capOpenReserves) {
    return 'The most held at once it replaces is not the one the mandate holds'
  }
  if (
    t.pricePeriodLimit &&
    !samePeriodLimit(t.pricePeriodLimit.from, current.pricePeriodLimit ?? null)
  ) {
    return 'The limit over a period it replaces is not the one the mandate holds'
  }
  if (t.approvalAbovePrice) {
    if (t.approvalAbovePrice.from !== (current.approvalAbovePrice ?? null)) {
      return 'The price it asks above is not the one the mandate holds'
    }
    if (current.approvalRule.kind === 'always') {
      return 'The mandate already asks about every booking'
    }
    // Asking for a rule that could never ask would read to the person as a check that isn't one.
    const never = neverAsksProblem({
      approvalAbovePrice: t.approvalAbovePrice.to ?? undefined,
      priceLimit: current.priceCapPerCommitment,
      pricePeriodLimit: applyMandateChange(current, t).pricePeriodLimit ?? null,
    })
    if (never) return never
  }
  if (t.expiry && t.expiry.from !== current.expiry) {
    return 'The end it replaces is not the one the mandate holds'
  }
  const after = applyMandateChange(current, t)
  // A mandate that names no supplier commits with any supplier its categories allow, so removing
  // the last one would widen it while the card reads as a removal.
  if (current.suppliers.length > 0 && after.suppliers.length === 0) {
    return 'It removes every supplier, which would let the mandate commit with any supplier'
  }
  if (after.suppliers.length === 0 && after.categories.length === 0) {
    return 'The mandate it leaves names no supplier and no category'
  }
  if (after.capPerCommitment > after.capOpenReserves) {
    return 'The mandate it leaves allows more for one commitment than at once'
  }
  if (after.expiry <= now) return 'The mandate it leaves has ended'
  if (validateMandate(after)) {
    return "The mandate it leaves can't stand, such as a limit over a period below its price limit for one commitment"
  }
  return null
}

/**
 * Why a change to `current` asks for more than the deployment's ceilings allow at `now`, or null
 * when it doesn't. A change is held to the same ceilings as a setup's buyer's mandate, for each
 * value that widens what `current` allows: a higher limit, or a later end counted from `now` to the
 * end of the UTC day the ceiling falls on. A value that narrows the mandate is never refused, so an
 * agent can always bring a limit the console signed above a ceiling down, and a value the change
 * leaves as it is isn't checked. The price a mandate asks above has no ceiling, as in a setup. An end only ever moves earlier, so today it never reaches the
 * ceiling, and it's read the same way so the rule stays one rule. Each refusal is
 * `mandate_change.over_ceiling` and names the ceiling it passed. The agent's SDK runs it before it
 * sends an ask.
 */
export function mandateChangeCeilingProblem(
  current: Mandate,
  t: MandateChangeTerms,
  c: { now: bigint; ceilings: SetupCeilings },
): SetupProblem | null {
  const widens = (step: { to: bigint } | undefined, held: bigint) =>
    step !== undefined && step.to > held ? step.to : undefined
  const perOne = widens(t.capPerCommitment, current.capPerCommitment)
  const atOnce = widens(t.capOpenReserves, current.capOpenReserves)
  const ends = widens(t.expiry, current.expiry)
  return buyerCeilingProblem(
    {
      ...(perOne === undefined ? {} : { capPerCommitment: perOne }),
      ...(atOnce === undefined ? {} : { capOpenReserves: atOnce }),
      ...(ends === undefined ? {} : { expiry: ends }),
    },
    c,
    { code: 'mandate_change.over_ceiling', noun: 'a change' },
  )
}

/**
 * The rule on the reserve once a change moves the price a mandate asks above. The two move together:
 * a rule at the old price goes to the new one, or to none when the price goes. A rule the
 * administrator set tighter stays, and one that would then be looser than the price comes down to
 * it, since a mandate that asks above a price never holds more than that unasked. A rule at exactly the
 * price can't be told from the one signed beside it, so it goes with the price even when the
 * administrator had set it first, and a page that drops the price has to say so.
 */
function ruleAfter(
  current: Pick<Mandate, 'approvalRule' | 'approvalAbovePrice'>,
  price: bigint | null,
): ApprovalRule {
  const { approvalRule: rule, approvalAbovePrice: old } = current
  const own = rule.kind === 'above' && rule.amount !== old ? rule : null
  if (price === null) return own ?? { kind: 'never' }
  return own && own.amount < price ? own : reserveRuleBeside(price)
}

/**
 * The mandate's fields with exactly a change's values in place, and nothing else moved but the rule
 * on the reserve, which follows the price the mandate asks above.
 */
export function applyMandateChange<M extends Mandate>(current: M, t: MandateChangeTerms): M {
  const { pricePeriodLimit: _held, approvalAbovePrice: _asked, ...rest } = current
  const askAbove =
    t.approvalAbovePrice === undefined
      ? (current.approvalAbovePrice ?? null)
      : t.approvalAbovePrice.to
  const period =
    t.pricePeriodLimit === undefined ? (current.pricePeriodLimit ?? null) : t.pricePeriodLimit.to
  return {
    ...rest,
    ...(period ? { pricePeriodLimit: period } : {}),
    ...(askAbove === null ? {} : { approvalAbovePrice: askAbove }),
    approvalRule: t.approvalAbovePrice ? ruleAfter(current, askAbove) : current.approvalRule,
    suppliers: t.suppliers
      ? [...current.suppliers.filter((s) => !t.suppliers?.remove.includes(s)), ...t.suppliers.add]
      : current.suppliers,
    categories: t.categories ? ([...t.categories.to] as SetupCategory[]) : current.categories,
    capPerCommitment: t.capPerCommitment?.to ?? current.capPerCommitment,
    capOpenReserves: t.capOpenReserves?.to ?? current.capOpenReserves,
    expiry: t.expiry?.to ?? current.expiry,
  } as M
}

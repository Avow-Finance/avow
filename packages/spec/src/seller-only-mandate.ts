import type { Address, Hex } from 'viem'
import { SERVICE_CATEGORY } from './service.js'
import type { FirstMandate, Mandate, MandateFields } from './types.js'
import { DAY } from './utc-day.js'

/** The smallest amount a mandate can hold, a millionth of a dollar, which this one holds everywhere. */
const LEAST = 1n

/**
 * The mandate of an agent that sells for its business and buys nothing. An agent enrolls under a
 * mandate, and a mandate can't be empty, so this is the one that lets it do nothing with the
 * business's money. It permits no reserve, which the SDK, a supplier's verifier and Avow's API each
 * refuse under it as `mandate.action_not_permitted`. It permits `cancel` because a mandate permits
 * something, and an agent that never books has nothing to cancel. It names no supplier, which in any
 * other mandate means every supplier, so nothing shows its category or its amounts as what the agent
 * may buy.
 *
 * What the agent sells is in its seller's mandate. The key that goes with this one makes no call and
 * spends nothing. The mandate alone doesn't show that, so whoever says an agent can't buy reads its
 * key too.
 */
export function sellerOnlyMandate(m: {
  mandateId: Hex
  businessId: string
  agentId: string
  account: Address
  agentKey: Address
  /** The token the business's lock holds, which the mandate names and the key never moves. */
  token: Address
  /** Unix seconds. */
  expiry: bigint
}): FirstMandate {
  const { token, ...who } = m
  return { ...who, ...fixed(token), nonce: 1n }
}

/** Every field the mandate fixes, for the token it names. */
const fixed = (token: Address) =>
  ({
    actions: ['cancel'],
    currency: 'USD',
    capPerCommitment: LEAST,
    capOpenReserves: LEAST,
    suppliers: [],
    categories: [SERVICE_CATEGORY],
    paymentLimits: [{ token, amount: LEAST, period: DAY }],
    approvalRule: { kind: 'always' },
  }) as const satisfies Partial<MandateFields>

/**
 * Whether a mandate is exactly `sellerOnlyMandate`'s, whoever it's for, whenever it ends and
 * whichever it replaces. Any other field changed by anything makes it another mandate. `token` is
 * the one the business's lock holds.
 */
export function isSellerOnlyMandate(m: Mandate, token: Address): boolean {
  const { mandateId, businessId, agentId, account, agentKey, expiry, nonce, replaces, ...rest } = m
  // An address names the same token whatever its case, and every other word has to match as it is.
  const paymentLimits = rest.paymentLimits.map((l) => ({ ...l, token: lower(l.token) }))
  return sameValue({ ...rest, paymentLimits }, fixed(lower(token)))
}

const lower = (a: Address) => a.toLowerCase() as Address

/** Whether two values hold exactly the same fields. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b
  const [x, y] = [a, b].map((v) => Object.entries(v).filter(([, held]) => held !== undefined))
  return (
    x?.length === y?.length &&
    (x ?? []).every(([k, held]) => sameValue(held, (b as Record<string, unknown>)[k]))
  )
}

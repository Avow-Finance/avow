import type { ReasonCode, RefusalAmounts } from '@avow-finance/spec'
import { toDollars } from './terms.js'

/**
 * A change an agent can ask its business's administrator for, which lifts one refusal of the
 * mandate check. Asking only asks: the administrator decides with their passkey, and the agent
 * uses the change once the request is active.
 */
export type LiftingChange =
  | { kind: 'name_supplier'; supplier: string }
  | { kind: 'raise_limit'; limit: 'per_commitment' | 'open_reserves'; to: number }

/**
 * The one change an agent can ask for that lifts a refusal, or null when no request can. The key's
 * daily limit is held on chain by a key the agent can't ask to change, so no request lifts it.
 */
export function liftingChange(
  r: { code: ReasonCode; amounts: RefusalAmounts | null },
  supplier: string,
): LiftingChange | null {
  if (r.code === 'mandate.supplier_not_allowed') return { kind: 'name_supplier', supplier }
  if (!r.amounts) return null
  const { needed, left, authority } = r.amounts
  if (r.code === 'mandate.over_commitment_cap') {
    return { kind: 'raise_limit', limit: 'per_commitment', to: toDollars(needed) }
  }
  if (r.code === 'mandate.over_open_reserves_cap') {
    // What the lock holds now stays held, so the new limit has room for it and this booking.
    return { kind: 'raise_limit', limit: 'open_reserves', to: toDollars(authority - left + needed) }
  }
  return null
}

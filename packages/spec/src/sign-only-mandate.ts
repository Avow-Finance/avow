import type { Mandate } from './types.js'

/**
 * Why a mandate can't be the one a key that only signs acts under, or null when it can. Every
 * booking goes to a person, and the key may ask for a reserve and nothing else, so it cancels
 * nothing and starts nothing, either of which can cost its business a charge. The mandate still
 * names a payment limit, as every mandate does, which is the most a person can approve under it.
 */
export function signOnlyMandateProblem(
  m: Pick<Mandate, 'approvalRule' | 'actions'>,
): string | null {
  if (m.approvalRule.kind !== 'always') return 'The mandate has to hand every booking to a person'
  if (m.actions.length !== 1 || m.actions[0] !== 'reserve') {
    return 'The mandate has to let the key ask for a reserve, and neither cancel nor start'
  }
  return null
}

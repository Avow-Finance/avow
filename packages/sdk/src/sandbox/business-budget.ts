import {
  type BusinessBudgetStanding,
  parseBusinessBudgetStanding,
  SANDBOX_PATHS,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { agentRequestKey, avowRequests, routeAbsent } from '../http.js'
import type { AgentCountInput } from './agent-count.js'
import { toDollars } from './terms.js'

/** What asking about the business's weekly budget takes, which is what reading Avow's count takes. */
export type BusinessBudgetInput = Pick<AgentCountInput, 'apiUrl' | 'agentKey' | 'domain' | 'send'>

/**
 * Where the weekly budget the business set for all its agents stands for one price, by the count
 * Avow's reserve check reads. A business that set none is held to nothing, and so is one on a
 * deployment that takes no budget, which has no such route. Anything else that fails throws, so a
 * caller never takes a failed read for room left. It holds no room, and another agent's booking can
 * take what it shows. `excluding` leaves out a commitment Avow already approved.
 */
export function readBusinessBudget(
  m: BusinessBudgetInput,
  price: bigint,
  excluding?: Hex,
): Promise<BusinessBudgetStanding> {
  const ask = avowRequests({
    baseUrl: m.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: m.send,
  })
  return ask({
    domain: m.domain,
    path: SANDBOX_PATHS.businessBudget,
    body: excluding === undefined ? { price } : { price, excluding },
    read: parseBusinessBudgetStanding,
  }).catch((error: unknown): BusinessBudgetStanding => {
    if (routeAbsent(error)) return { budget: null }
    throw error
  })
}

/** The business's weekly budget as an agent tells its person of it, in dollars. */
export interface BusinessBudgetNow {
  /** The most the prices of every agent's bookings may come to in any 7 days. */
  limit: number
  /** What the business's agents have left of it together. */
  left: number
  /** With nothing left, when some comes back, in unix seconds, while no agent books more. */
  roomFrom: bigint | null
}

/** Where the budget stands now, or null for a business that set none. */
export async function businessBudgetNow(m: BusinessBudgetInput): Promise<BusinessBudgetNow | null> {
  // The smallest price there is fits whenever anything is left.
  const s = await readBusinessBudget(m, 1n)
  if (s.budget === null) return null
  const { amount } = s.budget
  return {
    limit: toDollars(amount),
    left: s.used >= amount ? 0 : toDollars(amount - s.used),
    roomFrom: typeof s.fits === 'bigint' ? s.fits : null,
  }
}

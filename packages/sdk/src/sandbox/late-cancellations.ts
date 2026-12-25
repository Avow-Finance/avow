import {
  type AvowDomain,
  LATE_CANCELLATIONS_ASKED_MAX,
  parseLateCancellations,
  SANDBOX_PATHS,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { AgentKey } from '../agent.js'
import { agentRequestKey, avowRequests } from '../http.js'

/** What asking Avow about an agent's late cancellations takes. */
export interface LateCancellationsInput {
  apiUrl: string
  agentKey: AgentKey
  domain: AvowDomain
  send: typeof fetch
}

/**
 * When Avow recorded each of the agent's own bookings as cancelled late, by commitment id in lower
 * case, or null for one it recorded no cancellation of. A booking the answer leaves out is one Avow
 * wasn't heard on, since a read that fails, a revoked key or a deployment with no such route says
 * nothing either way. Each try waits at most three seconds, and none of it throws, so the rest of
 * what an agent tells its person never waits on it.
 */
export async function lateCancellations(
  m: LateCancellationsInput,
  commitmentIds: readonly Hex[],
): Promise<ReadonlyMap<string, bigint | null>> {
  const ask = avowRequests({
    baseUrl: m.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: m.send,
  })
  const ids = [...new Set(commitmentIds.map((id) => id.toLowerCase() as Hex))]
  const heard = new Map<string, bigint | null>()
  for (let from = 0; from < ids.length; from += LATE_CANCELLATIONS_ASKED_MAX) {
    const asked = ids.slice(from, from + LATE_CANCELLATIONS_ASKED_MAX)
    const read = await ask({
      domain: m.domain,
      path: SANDBOX_PATHS.lateCancellations,
      body: { commitmentIds: asked },
      read: (json, { audience }) =>
        parseLateCancellations(json, {
          chainId: m.domain.chainId,
          lock: m.domain.verifyingContract,
          audience,
          asked,
        }),
    }).catch(() => null)
    // Avow that didn't answer about these won't about the rest, and each try would add its wait.
    if (read === null) break
    for (const id of asked) heard.set(id, null)
    for (const c of read) heard.set(c.commitmentId, c.cancelledAt)
  }
  return heard
}

/**
 * What's known of a booking's late cancellation, which the lock never shows. `cancelled` is Avow's
 * record of one, as Avow answered just now or as the folder kept it when Avow recorded it. `none`
 * is Avow's answer, just now, that it holds none. `unseen` says nothing either way.
 */
export type LateCancellationSeen =
  | { seen: 'cancelled'; at: bigint; from: 'avow' | 'folder' }
  | { seen: 'none' }
  | { seen: 'unseen' }

/**
 * A booking's late cancellation from what Avow just said of it, undefined where it said nothing,
 * and what the folder kept. The folder keeps only what Avow told it, so one it holds stands even
 * where Avow's answer names none.
 */
export function lateCancellationSeen(
  said: bigint | null | undefined,
  kept: bigint | undefined,
): LateCancellationSeen {
  if (said != null) return { seen: 'cancelled', at: said, from: 'avow' }
  if (kept !== undefined) return { seen: 'cancelled', at: kept, from: 'folder' }
  return { seen: said === null ? 'none' : 'unseen' }
}

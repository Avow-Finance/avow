import {
  type AgentCount,
  type ApprovedInPeriod,
  type AvowDomain,
  type CommittedInPeriod,
  type Mandate,
  parseAgentCount,
  SANDBOX_PATHS,
  sameHex,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual } from 'viem'
import type { AgentKey } from '../agent.js'
import { agentRequestKey, avowRequests, routeAbsent } from '../http.js'
import { committedWithin, type SandboxStore } from './store.js'

/** What reading an agent's count from Avow takes. */
export interface AgentCountInput {
  apiUrl: string
  agentKey: AgentKey
  domain: AvowDomain
  send: typeof fetch
  store: SandboxStore
  /** The clock the folder's own count reads, in unix seconds. */
  now: () => bigint
}

/**
 * What the agent's key committed and had approved within its mandate's periods. Avow's count is the
 * one its reserve check reads. The folder's count stands in only where Avow serves none, and knows
 * nothing of what Avow approved within a payment limit's period.
 */
export type CountedLimits =
  | { by: 'avow'; committed: CommittedInPeriod; approvedWithin: readonly ApprovedInPeriod[] }
  | { by: 'folder'; committed: CommittedInPeriod; approvedWithin: null }

/** Avow counted under another mandate than the agent holds, so the agent has to read its own again. */
export class CountedUnderAnother extends Error {
  constructor() {
    super("Avow counted under another mandate than the agent's")
    this.name = 'CountedUnderAnother'
  }
}

/** Avow serves a count and couldn't give it now, so nothing says how much is left. */
export class CountUnread extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "Avow's count of what your agent committed and had approved can't be read right now, so nothing says how much is left. Try again in a minute.",
      options,
    )
    this.name = 'CountUnread'
  }
}

/**
 * Reads what Avow counts toward the agent's limits, or null where the deployment has no such route.
 * Anything else that fails throws, so a caller never takes a failed read for room left. Each try
 * waits at most three seconds.
 */
async function readAgentCount(m: AgentCountInput, excluding?: Hex): Promise<AgentCount | null> {
  const ask = avowRequests({
    baseUrl: m.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: m.send,
  })
  return ask({
    domain: m.domain,
    path: SANDBOX_PATHS.agentCount,
    body: excluding === undefined ? {} : { excluding },
    read: parseAgentCount,
  }).catch((error: unknown) => {
    if (routeAbsent(error)) return null
    throw error
  })
}

/** The agent's own count, from the commitments its folder keeps. */
export async function countedInFolder(
  m: AgentCountInput,
  mandate: Mandate,
): Promise<CountedLimits> {
  const period = mandate.pricePeriodLimit?.period
  return {
    by: 'folder',
    committed:
      period === undefined ? 'not_counted' : await committedWithin(m.store, period, m.now()),
    approvedWithin: null,
  }
}

/**
 * What counts toward the mandate's limits now, as Avow counts it, or as the folder does where the
 * deployment serves no count. `excluding` leaves out a commitment Avow already approved, which the
 * agent is about to fund. A mandate with nothing to count asks nothing.
 */
export async function countedLimits(
  m: AgentCountInput,
  held: { mandate: Mandate; hash: Hex },
  excluding?: Hex,
): Promise<CountedLimits> {
  const { mandate } = held
  if (mandate.pricePeriodLimit === undefined && mandate.paymentLimits.length === 0) {
    return countedInFolder(m, mandate)
  }
  const count = await readAgentCount(m, excluding)
  if (count === null) return countedInFolder(m, mandate)
  if (!sameHex(count.mandateHash, held.hash)) throw new CountedUnderAnother()
  return { by: 'avow', committed: count.committedInPeriod, approvedWithin: count.approvedWithin }
}

/**
 * What Avow still approves for the key under the mandate's payment limits for the token, in base
 * units, the least any of them leaves, or null when the folder counted or no limit names the token.
 * It counts a reserve from its approval, so one on its way to the lock already leaves less.
 */
export function approvalRoom(
  mandate: Mandate,
  token: Address,
  counted: CountedLimits,
): bigint | null {
  if (counted.approvedWithin === null) return null
  let room: bigint | null = null
  for (const limit of mandate.paymentLimits) {
    if (!isAddressEqual(limit.token, token)) continue
    const units = counted.approvedWithin.find((a) => a.period === limit.period)?.units
    // A period Avow left out leaves no room, since nothing says what it holds.
    const left = units === undefined || units >= limit.amount ? 0n : limit.amount - units
    if (room === null || left < room) room = left
  }
  return room
}

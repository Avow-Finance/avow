import type { Hex } from 'viem'
import { bytes32 } from './json-fields.js'
import type { CommittedInPeriod } from './mandate.js'
import type { Parsed } from './wire.js'

/** What an agent sends to read Avow's count toward its limits. */
export interface AgentCountRead {
  /** A commitment to leave out, for an agent checking one Avow already approved and counts. */
  excluding?: Hex
}

/** What Avow approved for the agent's key within one payment limit's period. */
export interface ApprovedInPeriod {
  /** The payment limit's period, in seconds, or zero for a one-time limit. */
  period: bigint
  /** The reserves approved within it, in the token's base units. */
  units: bigint
}

/**
 * What Avow counts toward an agent's limits, by the counts its reserve check reads. A booking
 * counts as `bookingCounts` says. It's a reading at one moment, so another booking the key makes
 * after it can still take the room it shows.
 */
export interface AgentCount {
  /** The mandate the count was made under, whose periods it covers. */
  mandateHash: Hex
  /** The prices committed within the mandate's limit over a period, or `not_counted` with none. */
  committedInPeriod: CommittedInPeriod
  /** One entry for each period the mandate limits the lock's token over. */
  approvedWithin: readonly ApprovedInPeriod[]
}

const UINT = /^(0|[1-9][0-9]{0,77})$/
const uint = (v: unknown): bigint | null =>
  typeof v === 'string' && UINT.test(v) ? BigInt(v) : null
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads an `AgentCountRead`, which names at most a commitment to leave out. */
export function parseAgentCountRead(json: unknown): Parsed<AgentCountRead> {
  const bad = { ok: false, reason: 'message.invalid' } as const
  if (!isRecord(json)) return bad
  const { excluding, ...rest } = json
  if (Object.keys(rest).length > 0) return bad
  if (excluding === undefined) return { ok: true, value: {} }
  const left = bytes32.safeParse(excluding)
  return left.success ? { ok: true, value: { excluding: left.data as Hex } } : bad
}

/** Reads an `AgentCount`, whose payment limits each name a period of their own. */
export function parseAgentCount(json: unknown): Parsed<AgentCount> {
  const bad = { ok: false, reason: 'message.invalid' } as const
  if (!isRecord(json) || Object.keys(json).length !== 3) return bad
  const mandateHash = bytes32.safeParse(json.mandateHash)
  const committed =
    json.committedInPeriod === 'not_counted' ? 'not_counted' : uint(json.committedInPeriod)
  if (!mandateHash.success || committed === null || !Array.isArray(json.approvedWithin)) return bad
  const approvedWithin: ApprovedInPeriod[] = []
  for (const entry of json.approvedWithin) {
    if (!isRecord(entry) || Object.keys(entry).length !== 2) return bad
    const period = uint(entry.period)
    const units = uint(entry.units)
    if (period === null || units === null) return bad
    if (approvedWithin.some((a) => a.period === period)) return bad
    approvedWithin.push({ period, units })
  }
  return {
    ok: true,
    value: { mandateHash: mandateHash.data as Hex, committedInPeriod: committed, approvedWithin },
  }
}

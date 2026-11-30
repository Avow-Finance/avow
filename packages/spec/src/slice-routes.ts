import type { Address, Hex } from 'viem'
import { address, bytes32 } from './json-fields.js'
import type { CommittedInPeriod } from './mandate.js'
import { parseWorkerSlices, type WorkerSlices } from './slice-chain.js'
import type { Parsed } from './wire.js'

/** What a worker, or a key above it, sends to read the worker's slices. */
export interface WorkerSlicesRead {
  subKey: Address
  /**
   * A commitment to leave out of the counts, for the agent's signer checking a reserve it's about
   * to fund, which Avow already counts as approved.
   */
  excluding?: Hex
}

/** Reads a `WorkerSlicesRead`, which names the worker's key, any commitment to leave out, and nothing else. */
export function parseWorkerSlicesRead(json: unknown): Parsed<WorkerSlicesRead> {
  const bad = { ok: false, reason: 'message.invalid' } as const
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return bad
  const { subKey, excluding, ...rest } = json as { subKey?: unknown; excluding?: unknown }
  if (Object.keys(rest).length > 0) return bad
  const key = address.safeParse(subKey)
  if (!key.success) return bad
  if (excluding === undefined) return { ok: true, value: { subKey: key.data as Address } }
  const left = bytes32.safeParse(excluding)
  if (!left.success) return bad
  return { ok: true, value: { subKey: key.data as Address, excluding: left.data as Hex } }
}

/**
 * Avow's answer with a worker's slices, and what they hold as Avow counts it: what is open under
 * the agent's mandate and under each level, top first, and what each level had approved within the
 * period of its payment limit for the lock's token, in base units. Avow counts a reserve it
 * approved under a slice as open until its approval expired unfunded or the lock shows it
 * released, so the counts can run high and never low.
 *
 * It also gives the prices committed within each limit over a period, as `checkSlicedMandate`
 * reads them: every commitment of the agent's key within the mandate's window, and for each
 * slice, every commitment under it and below it within the slice's own window. A level with no
 * such limit reads `not_counted`, and a slice with one is always counted.
 */
export interface WorkerSlicesAnswer {
  slices: WorkerSlices
  holdings: {
    openReserves: { mandate: bigint; slices: readonly bigint[] }
    approvedWithin: readonly bigint[]
    committedInPeriod: { mandate: CommittedInPeriod; slices: readonly CommittedInPeriod[] }
  }
}

const UINT = /^(0|[1-9][0-9]{0,77})$/
const amount = (v: unknown): bigint | null =>
  typeof v === 'string' && UINT.test(v) ? BigInt(v) : null
const amounts = (v: unknown, length: number): bigint[] | null => {
  if (!Array.isArray(v) || v.length !== length) return null
  const read = v.map(amount)
  return read.every((x) => x !== null) ? (read as bigint[]) : null
}
const committed = (v: unknown): CommittedInPeriod | null =>
  v === 'not_counted' ? 'not_counted' : amount(v)

/** Reads a `WorkerSlicesAnswer`, each slice and revocation under the business's lock. */
export function parseWorkerSlicesAnswer(
  json: unknown,
  expected: { chainId: number; lock: Address },
): Parsed<WorkerSlicesAnswer> {
  const bad = { ok: false, reason: 'message.invalid' } as const
  if (typeof json !== 'object' || json === null) return bad
  const { slices, holdings } = json as { slices?: unknown; holdings?: unknown }
  if (Object.keys(json).length !== 2) return bad
  const read = parseWorkerSlices(slices, expected)
  if (!read.ok) return read
  const depth = read.value.levels.length
  if (typeof holdings !== 'object' || holdings === null) return bad
  const h = holdings as {
    openReserves?: unknown
    approvedWithin?: unknown
    committedInPeriod?: unknown
  }
  const open = h.openReserves as { mandate?: unknown; slices?: unknown } | undefined
  const prices = h.committedInPeriod as { mandate?: unknown; slices?: unknown } | undefined
  if (Object.keys(holdings).length !== 3) return bad
  if (typeof open !== 'object' || open === null || Object.keys(open).length !== 2) return bad
  if (typeof prices !== 'object' || prices === null || Object.keys(prices).length !== 2) return bad
  const mandate = amount(open.mandate)
  const perSlice = amounts(open.slices, depth)
  const approved = amounts(h.approvedWithin, depth)
  if (mandate === null || !perSlice || !approved) return bad
  const agentCommitted = committed(prices.mandate)
  if (agentCommitted === null || !Array.isArray(prices.slices)) return bad
  if (prices.slices.length !== depth) return bad
  const sliceCommitted = prices.slices.map(committed)
  // A slice is counted exactly when it has a limit over a period, so an answer can't leave one
  // uncounted and a count never stands for a limit that isn't there.
  const fits = read.value.levels.every((l, i) => {
    const c = sliceCommitted[i]
    return l.current.message.pricePeriodLimit === undefined
      ? c === 'not_counted'
      : c !== null && c !== 'not_counted'
  })
  if (!fits) return bad
  return {
    ok: true,
    value: {
      slices: read.value,
      holdings: {
        openReserves: { mandate, slices: perSlice },
        approvedWithin: approved,
        committedInPeriod: {
          mandate: agentCommitted,
          slices: sliceCommitted as CommittedInPeriod[],
        },
      },
    },
  }
}

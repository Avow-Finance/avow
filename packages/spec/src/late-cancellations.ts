import type { Address, Hex } from 'viem'
import { z } from 'zod'
import { parseCancellationAnswer } from './api.js'
import { bytes32 } from './json-fields.js'
import type { Parsed } from './wire.js'

/**
 * How an agent learns which of its own bookings were cancelled late. The lock shows no late
 * cancellation, since only Avow records one, so an agent that reads the lock alone can't tell a
 * booking its business cancelled late from one that's still coming.
 */

/** The most bookings one read names. An agent with more reads them in several. */
export const LATE_CANCELLATIONS_ASKED_MAX = 100

/** One of an agent's own bookings that Avow recorded as cancelled late. */
export interface LateCancellation {
  commitmentId: Hex
  /** When Avow received the cancellation, in unix seconds by its own clock. */
  cancelledAt: bigint
}

/** Each entry is an answer to a cancellation, with the booking it's for beside it. */
const listJson = z.strictObject({
  cancellations: z
    .array(z.looseObject({ commitmentId: bytes32 }))
    .max(LATE_CANCELLATIONS_ASKED_MAX),
})

const INVALID = { ok: false, reason: 'message.invalid' } as const

/**
 * Reads Avow's answer to a read naming `asked`. Each entry has to be for a booking that was asked
 * about, once, with a timestamp that names the request that cancelled that booking on this
 * deployment, chain and lock, as `parseCancellationAnswer` checks it. One entry that doesn't check
 * refuses the whole answer, so a booking is never taken as kept because its entry couldn't be read.
 */
export function parseLateCancellations(
  json: unknown,
  expected: { chainId: number; lock: Address; audience: string; asked: readonly Hex[] },
): Parsed<LateCancellation[]> {
  const list = listJson.safeParse(json)
  if (!list.success) return INVALID
  const { asked, ...deployment } = expected
  const waiting = new Set(asked.map((id) => id.toLowerCase()))
  const found: LateCancellation[] = []
  for (const { commitmentId, ...answer } of list.data.cancellations) {
    // This read cancels nothing, so every entry has to name the request that did.
    if (!waiting.delete(commitmentId) || answer.cancelledBy === undefined) return INVALID
    const read = parseCancellationAnswer(answer, {
      ...deployment,
      commitmentId,
      // Never compared, since the entry names its own request.
      requestHash: commitmentId,
    })
    if (!read.ok) return read
    found.push({ commitmentId, cancelledAt: read.value.cancelledAt })
  }
  return { ok: true, value: found }
}

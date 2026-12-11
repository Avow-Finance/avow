import type { MandateFields } from '@avow-finance/spec'

/**
 * The limits a booking ran under, as the agent's mandate in force states them: the most one
 * commitment may reserve, the most the agent's commitments may hold at once, the suppliers it may
 * commit with and when the mandate ends. A report says them apart from what was reserved, and a
 * receipt never shows them. The key's daily limit belongs to the key, not the mandate, so it's
 * left out.
 */
export interface MandateLimits {
  /** The most one commitment may reserve, in micros. */
  perCommitment: bigint
  /** The most the agent's commitments may hold in reserves at once, in micros. */
  atOnce: bigint
  /** The suppliers' business ids the agent may commit with, or none when it names no supplier. */
  suppliers: readonly string[]
  /** When the mandate ends, in unix seconds. */
  until: bigint
}

/** The limits a mandate states. */
export const mandateLimitsOf = (m: MandateFields): MandateLimits => ({
  perCommitment: m.capPerCommitment,
  atOnce: m.capOpenReserves,
  suppliers: m.suppliers,
  until: m.expiry,
})

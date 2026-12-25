import type { Mandate, MandateFields } from '@avow-finance/spec'
import { type Address, isAddressEqual } from 'viem'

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

/**
 * Limits only a mandate the administrator signs in the console raises, since no request an agent
 * sends carries them. A want reads a check as though they were signed, to find what else a booking
 * needs. Reading one signs nothing and grants nothing.
 */
export interface SignedLimits {
  /** The most one commitment's price may come to, in micros. */
  priceCapPerCommitment?: bigint
  /** The most the agent's key may move in a day, in the token's base units. */
  dailyLimit?: bigint
  /** When the mandate ends, in unix seconds. */
  expiry?: bigint
}

const DAY = 86_400n

/** The mandate as `signed` would leave it, for a check alone to read. */
export function withSignedLimits(m: Mandate, signed: SignedLimits, token: Address): Mandate {
  const { priceCapPerCommitment, dailyLimit, expiry } = signed
  return {
    ...m,
    ...(priceCapPerCommitment === undefined ? {} : { priceCapPerCommitment }),
    ...(expiry === undefined ? {} : { expiry }),
    paymentLimits: m.paymentLimits.map((l) =>
      dailyLimit !== undefined && l.period === DAY && isAddressEqual(l.token, token)
        ? { ...l, amount: dailyLimit }
        : l,
    ),
  }
}

import {
  discloseSection,
  type ReasonCode,
  type SectionDisclosure,
  type ServiceOfferVersion,
  type SetupBooking,
  toTokenUnits,
} from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import type { Hex } from 'viem'
import type { BuyingIntent, unitsOf } from './intents.js'

/** What a booking buys, as the purchases desk compares purchases. */
type Goods = ReturnType<typeof unitsOf>

/**
 * Following a booking the person's passkey funded. The reserve landed in the transaction that set
 * the business up, so the agent sends no order, asks Avow for no reserve and signs nothing. It
 * reads the commitment from its business's own lock, keeps it with the ones it made, and waits for
 * the seller's acceptance there.
 *
 * Avow's word that a booking was funded proves nothing by itself, so nothing is reported from it.
 * The lock has to hold the commitment under the terms hash and the reserve the person approved.
 */

/**
 * Where the seller stands on a reserve the lock holds or held: it accepted, it still can, its time
 * ran out with the reserve still there, or the lock has handed the reserve back.
 */
export type FundedStanding = 'accepted' | 'awaited' | 'missed' | 'returned'

/** How following a funded booking ended. */
export type FundedFollow =
  | {
      ok: true
      /** The transaction Avow says the reserve landed in, which the receipt names. */
      fundedIn: Hex
      standing: FundedStanding
      /** The last moment the seller can accept, in unix seconds, from the lock. */
      acceptBy: bigint
    }
  /** The lock holds no such commitment, or holds it under other terms or another amount. */
  | { ok: false; reason: Extract<ReasonCode, 'chain.reserve_missing' | 'chain.reserve_mismatch'> }

/** The lock states that only follow the seller's acceptance. */
const ACCEPTED: readonly LockedBacking['state'][] = [
  'accepted',
  'charge_pending',
  'paused',
  'charged',
]

/** Where the seller stands on what the lock shows at `now`. */
export function fundedStanding(
  held: Pick<LockedBacking, 'state' | 'acceptBy'>,
  now: bigint,
): FundedStanding {
  if (ACCEPTED.includes(held.state)) return 'accepted'
  if (held.state !== 'reserved') return 'returned'
  return now > held.acceptBy ? 'missed' : 'awaited'
}

/** Why the lock's commitment isn't the booking the person approved, or null when it is. */
export function fundedBookingProblem(
  held: Pick<LockedBacking, 'termsHash' | 'amount'> | null,
  booking: Pick<SetupBooking, 'termsHash' | 'reserve'>,
  decimals: number,
): 'chain.reserve_missing' | 'chain.reserve_mismatch' | null {
  if (held === null) return 'chain.reserve_missing'
  return held.termsHash.toLowerCase() === booking.termsHash.toLowerCase() &&
    held.amount === toTokenUnits(booking.reserve, decimals)
    ? null
    : 'chain.reserve_mismatch'
}

/** What following reads and keeps, which `sandboxServices` hands in and a test replaces. */
export interface FundedFollowDeps {
  /** What the business's lock holds for a commitment, or null when it holds nothing. */
  held(commitmentId: Hex): Promise<LockedBacking | null>
  /** The decimals of the token the lock holds reserves in. */
  decimals: number
  /** The purchases desk, so asking for the same thing again finds this booking. */
  intents: {
    idOf(made: string): Promise<string | null>
    begin(
      attempt: { ask: Goods; commitmentId: Hex; expiresAt: bigint; order: null; acceptBy: bigint },
      intent: BuyingIntent,
    ): Promise<unknown>
    agreed(
      commitmentId: Hex,
      r: { termsHash: Hex; subject: SectionDisclosure; acceptBy: bigint },
    ): Promise<unknown>
    funded(commitmentId: Hex, fundedIn: Hex): Promise<unknown>
    accepted(commitmentId: Hex): Promise<unknown>
  }
  /** What the booking buys, as the desk compares purchases. */
  goods(offer: ServiceOfferVersion, quantity: number): Goods
  /** Adds the commitment to the ones this agent's folder lists, once. */
  record(booking: SetupBooking, held: LockedBacking, fundedIn: Hex): Promise<void>
  now(): bigint
  pause(ms: number, signal?: AbortSignal): Promise<void>
}

/** How long the lock is read for a reserve Avow says landed before it's said to be missing. */
export const FUNDED_SEEN_WITHIN = 30_000

export interface FundedBooking {
  booking: SetupBooking
  offer: ServiceOfferVersion
  quantity: number
  fundedIn: Hex
  /** What the want says of itself and the purchase it stands under, as `buy` takes them. */
  intent: BuyingIntent
  pollEvery?: number
  signal?: AbortSignal
  /** Told once the lock shows the reserve, before the wait for the seller. */
  onReserved?: (acceptBy: bigint) => void
}

/**
 * Follows one booking the passkey funded to where the seller stands on it. It reads the lock until
 * the reserve shows, for `FUNDED_SEEN_WITHIN` at most, since a node can trail the transaction by a
 * moment. Then it holds the lock's record to the booking, keeps the purchase and the commitment in
 * the folder, and waits until the seller accepts, the lock hands the reserve back, the acceptance
 * deadline passes, or `signal` stops it, which leaves the booking awaited. Calling it again reads
 * the lock again and keeps nothing twice.
 */
export async function followFunded(
  deps: FundedFollowDeps,
  p: FundedBooking,
): Promise<FundedFollow> {
  const { booking, fundedIn } = p
  const id = booking.commitmentId
  const every = p.pollEvery ?? 2000
  let held = await deps.held(id)
  for (let waited = 0; held === null && waited < FUNDED_SEEN_WITHIN; waited += every) {
    if (p.signal?.aborted) break
    await deps.pause(every, p.signal)
    held = await deps.held(id)
  }
  const problem = fundedBookingProblem(held, booking, deps.decimals)
  if (problem !== null || held === null)
    return { ok: false, reason: problem ?? 'chain.reserve_missing' }

  // The reserve is on the lock whatever the desk answers, so a note that fails changes no report.
  const note = (kept: Promise<unknown>) => kept.catch(() => {})
  if ((await deps.intents.idOf(id)) === null) {
    await note(
      deps.intents.begin(
        {
          ask: deps.goods(p.offer, p.quantity),
          commitmentId: id,
          expiresAt: held.acceptBy,
          order: null,
          acceptBy: held.acceptBy,
        },
        p.intent,
      ),
    )
  }
  await note(
    deps.intents.agreed(id, {
      termsHash: booking.termsHash,
      subject: discloseSection(booking.terms, booking.salt, 'subject'),
      acceptBy: held.acceptBy,
    }),
  )
  await note(deps.intents.funded(id, fundedIn))
  await deps.record(booking, held, fundedIn)
  p.onReserved?.(held.acceptBy)

  let standing = fundedStanding(held, deps.now())
  while (standing === 'awaited' && !p.signal?.aborted) {
    await deps.pause(every, p.signal)
    // A read that fails is read again.
    const next = await deps.held(id).catch(() => undefined)
    if (next === undefined) continue
    // A commitment the lock once held never reads as nothing, so a null is a node behind.
    if (next !== null) held = next
    standing = fundedStanding(held, deps.now())
  }
  if (standing === 'accepted') await note(deps.intents.accepted(id))
  return { ok: true, fundedIn, standing, acceptBy: held.acceptBy }
}

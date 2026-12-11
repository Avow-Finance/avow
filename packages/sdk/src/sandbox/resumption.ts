/**
 * When a limit that refused a booking lets the same booking pass again, worked out from what the
 * agent read. Each answer is unix seconds, or null when no wait lets the booking pass under the
 * limit as it stands, or nothing the agent read names a time. They read only what they're handed,
 * so the agent's own reads of the chain and its folder stay where they are.
 */
import { periodStart, type RailState } from '@avow-finance/spec'

/** What the lock says of one reserve the agent holds, as far as when it stops holding it. */
export interface HeldReserve {
  state: RailState
  held: bigint
  releaseDate: bigint
  hasReport: boolean
  chargeStart: bigint
  contestWindow: bigint
}

/**
 * When the lock is next due to stop holding a reserve, with nothing more charged or paused before
 * then, or null when no date says. An unaccepted reserve goes back by its acceptance deadline,
 * before its release date, and an accepted one with nothing reported by its release date. A
 * confirmed charge pays out once its contest window closes, which can be after the release date.
 * A report waiting on an answer or a paused reserve waits on someone, so neither names a time.
 */
export function heldUntil(r: HeldReserve): bigint | null {
  if (r.state === 'reserved') return r.releaseDate
  if (r.state === 'accepted') return r.hasReport ? null : r.releaseDate
  if (r.state === 'charge_pending') return r.chargeStart + r.contestWindow
  return null
}

/**
 * The time by which the lock is due to stop holding enough of what the agent holds for `needed`
 * to fit within `cap`, given what it has `left` now, if nothing more is charged or paused first. A
 * reserve can stop sooner, when its booking is cancelled, and a charge or a dispute reported
 * before then holds it longer, so this is no promise. Null when `needed` is more than the whole
 * cap, or the reserves the agent knows of don't free enough on dates the lock names.
 */
export function heldComesBackBy(
  held: readonly HeldReserve[],
  o: { needed: bigint; left: bigint; cap: bigint },
): bigint | null {
  if (o.needed > o.cap) return null
  let short = o.needed - o.left
  if (short <= 0n) return null
  const ordered = held
    .flatMap((r) => {
      const at = heldUntil(r)
      return at === null ? [] : [{ at, held: r.held }]
    })
    .sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1))
  for (const r of ordered) {
    short -= r.held
    if (short <= 0n) return r.at
  }
  return null
}

/** One commitment the agent made, when it made it and its price, as its folder keeps it. */
export interface CommittedAt {
  madeAt: bigint
  price: bigint
}

/**
 * When enough of what the agent committed leaves a rolling window for a commitment priced at
 * `price` to fit within `limit`. A commitment counts while it was made within the last `period`
 * seconds, so it leaves the window `period` seconds after it was made. Null when `price` alone is
 * more than the limit, or the commitments the agent knows of never free enough.
 */
export function periodFreesAt(
  committed: readonly CommittedAt[],
  o: { limit: bigint; period: bigint; price: bigint; now: bigint },
): bigint | null {
  if (o.price > o.limit) return null
  const within = committed
    .filter((c) => c.madeAt > periodStart(o.now, o.period))
    .sort((a, b) => (a.madeAt === b.madeAt ? 0 : a.madeAt < b.madeAt ? -1 : 1))
  let counted = within.reduce((sum, c) => sum + c.price, 0n)
  if (counted + o.price <= o.limit) return null
  for (const c of within) {
    counted -= c.price
    if (counted + o.price <= o.limit) return c.madeAt + o.period
  }
  return null
}

/** The end of the key's day as the keychain gives it, or null once it has passed or names none. */
export const keyDayEnds = (periodEnd: bigint, now: bigint): bigint | null =>
  periodEnd > now ? periodEnd : null

/**
 * A time a limit lets the booking pass, kept only while the mandate is still in force then, since
 * a mandate that has ended refuses every booking whatever the limit says.
 */
export const beforeMandateEnds = (at: bigint | null, expiry: bigint): bigint | null =>
  at !== null && at < expiry ? at : null

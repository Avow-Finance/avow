/**
 * When a limit that refused a booking lets the same booking pass again, worked out from what the
 * agent read. Each answer is unix seconds, or null when no wait lets the booking pass under the
 * limit as it stands, or nothing the agent read names a time. They read only what they're handed,
 * so the agent's own reads of the chain and its folder stay where they are.
 */

/** A reserve the lock still holds, with the release date by which it comes back uncharged. */
export interface HeldUntil {
  releaseDate: bigint
  held: bigint
}

/**
 * The release date by which enough of what the agent holds comes back for `needed` to fit within
 * `cap`, given what it has `left` now. A reserve can come back sooner, when its booking ends or is
 * cancelled, so this is the latest the same booking waits. Null when `needed` is more than the
 * whole cap, or the reserves the agent knows of don't free enough.
 */
export function heldComesBackBy(
  held: readonly HeldUntil[],
  o: { needed: bigint; left: bigint; cap: bigint },
): bigint | null {
  if (o.needed > o.cap) return null
  let short = o.needed - o.left
  if (short <= 0n) return null
  const ordered = [...held].sort((a, b) =>
    a.releaseDate === b.releaseDate ? 0 : a.releaseDate < b.releaseDate ? -1 : 1,
  )
  for (const r of ordered) {
    short -= r.held
    if (short <= 0n) return r.releaseDate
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
    .filter((c) => c.madeAt > o.now - o.period)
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

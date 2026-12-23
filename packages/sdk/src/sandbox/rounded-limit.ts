const MICROS = 1_000_000n

/**
 * A reserve rounded up to whole dollars with two significant figures, such as $79.872 to $80 or
 * $156.672 to $160, so the limit a person reads is a round figure and never below the reserve. It's
 * at least $1, since a mandate allows something above zero for one commitment.
 */
export function roundedUpLimit(reserve: bigint): bigint {
  let dollars = (reserve + MICROS - 1n) / MICROS
  if (dollars < 1n) dollars = 1n
  let scale = 1n
  while (dollars >= 100n) {
    dollars = (dollars + 9n) / 10n
    scale *= 10n
  }
  return dollars * scale * MICROS
}

/**
 * The limit an agent proposes for a figure it needs: the figure rounded up by `roundedUpLimit`,
 * held at the ceiling when only the rounding passes it. A figure already over the ceiling stays
 * rounded, so the ceiling check refuses it and names the ceiling.
 */
export function roundedUpWithin(needed: bigint, ceiling: bigint | null): bigint {
  const rounded = roundedUpLimit(needed)
  return ceiling !== null && rounded > ceiling && needed <= ceiling ? ceiling : rounded
}

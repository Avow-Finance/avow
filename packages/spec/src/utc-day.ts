/** One day, in seconds. */
export const DAY = 86_400n

/**
 * The last second of the UTC day `t` falls on. A setup names the day a mandate ends and ends it
 * at that day's last second, so every reading of a setup's end, and of a ceiling on how long a
 * mandate may run, counts to the end of a UTC day by this one rule.
 */
export const endOfUtcDay = (t: bigint): bigint => (t / DAY + 1n) * DAY - 1n

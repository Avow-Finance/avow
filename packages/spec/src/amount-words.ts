/**
 * Amounts and windows in the words a card or a refusal uses. They read nothing else, so any module
 * can use them without reaching the rest of the spec.
 */

/**
 * A rolling window in words, as a limit over a period names it after "any": "day", "7 days",
 * "12 hours", or whole seconds for a window that isn't whole hours.
 */
export function formatPeriod(seconds: bigint): string {
  const DAY = 86_400n
  const HOUR = 3_600n
  if (seconds === DAY) return 'day'
  if (seconds % DAY === 0n) return `${seconds / DAY} days`
  if (seconds === HOUR) return 'hour'
  if (seconds % HOUR === 0n) return `${seconds / HOUR} hours`
  return `${seconds} seconds`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A moment in unix seconds as a time and day in UTC, such as "14:05 UTC on 12 Dec 2026". */
export function formatUtc(seconds: bigint): string {
  const d = new Date(Number(seconds) * 1000)
  const time = d.toISOString().slice(11, 16)
  return `${time} UTC on ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

/** An amount in micros as dollars, such as `$1,500` or `$12.50`. */
export function formatUsd(micros: bigint): string {
  const sign = micros < 0n ? '-' : ''
  const abs = micros < 0n ? -micros : micros
  const whole = (abs / 1_000_000n).toLocaleString('en-US')
  const fraction = abs % 1_000_000n
  if (fraction === 0n) return `${sign}$${whole}`
  const digits = fraction.toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')
  return `${sign}$${whole}.${digits}`
}

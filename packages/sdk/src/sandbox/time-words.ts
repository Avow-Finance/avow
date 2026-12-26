/**
 * Moments said the way a person reads them, in their own time when the agent knows their UTC
 * offset, such as "Fri 11 Dec, 5:00 pm (UTC+9)". Only words come from here. Every signed value and
 * every check keeps the unix seconds it always had.
 */

/**
 * How an exact time is written, wherever a model or a person is told to give one. It names no date,
 * since a date in an example passes and then reads as one to copy.
 */
export const EXACT_TIME_FORM =
  "an exact time with its offset, written YYYY-MM-DDThh:mm:ss and then your person's offset from UTC, such as +09:00"

/** How a day alone is written, wherever one is taken in place of an exact time. */
export const DAY_FORM = 'a day alone, written YYYY-MM-DD'

/**
 * What a want's `deliver_by` is told to be. A model that knows its person's time zone gives the
 * offset in the first call. A day or a time with no offset is taken too, and read in the zone of the
 * computer the agent runs on only where that's known to be the person's, so it promises no more.
 */
export const WANT_BY_WORDS = `The latest delivery your person accepts, as ${EXACT_TIME_FORM}. Use the offset of the time zone they named, or else the one they told you or your client says they're in. By Friday means the end of that day, so it's that Friday at 23:59:59 with their offset. Only when you don't know their time zone, give ${DAY_FORM}, which means the end of that day, or a time with no offset, written YYYY-MM-DDThh:mm. It's read in this computer's time zone where that's known to be your person's, and otherwise the answer says what to add. The answer says which day and time it came to. Never guess an offset. Never ask for a time of day or a time zone first`

/** What a tool's `deliver_by` is told to be. */
export const DELIVER_BY_WORDS = `The latest delivery your person accepts, as ${EXACT_TIME_FORM}`

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/** The furthest from UTC an offset can be, in minutes. */
const OFFSET_MOST = 18 * 60

/** Whether `minutes` is an offset from UTC a clock can show. */
export const isUtcOffset = (minutes: unknown): minutes is number =>
  typeof minutes === 'number' && Number.isInteger(minutes) && Math.abs(minutes) <= OFFSET_MOST

/**
 * The minutes east of UTC an exact time was written in, from its trailing `Z` or `+09:00`, or null
 * when it carries no offset.
 */
export function utcOffsetOf(exact: string): number | null {
  if (exact.endsWith('Z')) return 0
  const m = /([+-])(\d{2}):(\d{2})$/.exec(exact)
  if (!m) return null
  const minutes = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  return isUtcOffset(minutes) ? minutes : null
}

/** An offset as a person reads it: UTC, UTC+9 or UTC-3:30. */
export function zoneWords(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'UTC'
  const abs = Math.abs(offsetMinutes)
  const minutes = abs % 60
  return `UTC${offsetMinutes < 0 ? '-' : '+'}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`
}

/** The offset from UTC a person's clock shows at a moment, in minutes east. */
export type OffsetAt = (unix: bigint) => number

/** Whether `zone` is an IANA time zone this machine knows. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/**
 * The offsets an IANA zone's clock shows, read for each moment, since a zone that keeps summer time
 * shows two in a year.
 */
export function offsetsOf(timeZone: string): OffsetAt {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
  return (unix) => {
    const parts = format.formatToParts(new Date(Number(unix) * 1000))
    const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
    return utcOffsetOf(name) ?? 0
  }
}

/** The number of a person's calendar day a moment falls on, one more each midnight there. */
export const dayOf = (unix: bigint, at: OffsetAt): number =>
  Math.floor((Number(unix) + at(unix) * 60) / 86_400)

/** The date of a day `dayOf` numbers, such as "Wed 23 Dec". */
export const dateWords = (day: number): string => {
  const at = new Date(day * 86_400_000)
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`
}

/**
 * A moment in the person's time, such as "Fri 11 Dec, 5:00 pm (UTC+9)", or "the end of Sat 12 Dec
 * (UTC)" for the last second of a day there. Seconds are dropped, so it never reads later than the
 * moment. Without an offset it's said in UTC.
 */
export function momentWords(unix: bigint, offsetMinutes = 0): string {
  const at = new Date((Number(unix) + offsetMinutes * 60) * 1000)
  const date = dateWords(dayOf(unix, () => offsetMinutes))
  const zone = zoneWords(offsetMinutes)
  const [h, m, s] = [at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()]
  if (h === 23 && m === 59 && s === 59) return `the end of ${date} (${zone})`
  return `${date}, ${clockWords(at)} (${zone})`
}

/** The time of day a shifted date shows, such as "5:00 pm". */
function clockWords(at: Date): string {
  const [h, m] = [at.getUTCHours(), at.getUTCMinutes()]
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

/**
 * A moment as short as it reads safely, such as "1:24 pm today (UTC+9)" or "5:00 pm on Fri 11 Dec
 * (UTC+9)". The offset is the one the person gave for a later day, and their clock may show another
 * now, before a change to or from summer time, so the time never goes without it.
 */
export function nearMomentWords(unix: bigint, now: bigint, offsetMinutes = 0): string {
  const at = () => offsetMinutes
  const ahead = dayOf(unix, at) - dayOf(now, at)
  const day = ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : `on ${dateWords(dayOf(unix, at))}`
  return `${clockWords(new Date((Number(unix) + offsetMinutes * 60) * 1000))} ${day} (${zoneWords(offsetMinutes)})`
}

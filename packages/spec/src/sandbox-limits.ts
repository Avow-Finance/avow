import { z } from 'zod'
import { u64 } from './json-fields.js'

/**
 * Each limit a sandbox registration, top-up or setup can reach, which a `sandbox.limit_reached` refusal
 * names in `limit`, with the sentence a person reads for it in the console, the SDK and the CLI.
 * A deployment sets most of the sizes, so a sentence says what the limit counts and never a number
 * a setting can change. Avow's API names its limits by this table, so it can't name one that has no
 * sentence here.
 */
export const SANDBOX_LIMITS = {
  per_minute:
    "The sandbox sets up a limited number of businesses each minute, and this minute's are taken.",
  client_registrations:
    "One network address can set up a limited number of businesses a day, and the one you're on has reached it.",
  client_amount:
    "Businesses set up from the same network address share a daily amount of test dollars, and the address you're on has used it.",
  registrations:
    "The sandbox sets up a limited number of businesses a day across everyone, and today's are taken.",
  amount:
    "The sandbox sends a limited amount of test dollars to new businesses a day across everyone, and today's is spent.",
  business_top_ups: "Each business gets one top-up a day, and yours has had today's.",
  client_top_up_amount:
    'Businesses set up from the same network address share a daily amount of top-up dollars, and the address yours came from has used it.',
  top_up_amount:
    "The sandbox sends a limited amount of top-up dollars a day across everyone, and today's is spent.",
  supplier_per_minute:
    "The sandbox registers a limited number of suppliers each minute, and this minute's are taken.",
  supplier_client_registrations:
    "One network address can register a limited number of suppliers a day, and the one you're on has reached it.",
  supplier_registrations:
    "The sandbox registers a limited number of suppliers a day across everyone, and today's are taken.",
  client_waiting_setups:
    "One network address can have a limited number of setups waiting for approval at once, and the one you're on has reached it.",
  network_waiting_setups:
    "The addresses of one network share a limited number of setups waiting for approval at once, and the network you're on has reached it.",
  waiting_setups:
    'The sandbox holds a limited number of setups waiting for approval at once across everyone, and every place is taken.',
  client_setup_reads:
    "One network address can open a limited number of setup links each minute, and the one you're on has reached it.",
  client_waiting_firm_quotes:
    "One network address can have a limited number of firm quote asks waiting at once, and the one you're on has reached it.",
  network_waiting_firm_quotes:
    "The addresses of one network share a limited number of firm quote asks waiting at once, and the network you're on has reached it.",
  seller_waiting_firm_quotes:
    'One seller holds a limited number of firm quote asks waiting at once, and every place it has is taken.',
  waiting_firm_quotes:
    'The sandbox holds a limited number of firm quote asks waiting at once across everyone, and every place is taken.',
  client_hourly_firm_quotes:
    "One network address can send a limited number of firm quote asks an hour, and the one you're on has reached it.",
  network_hourly_firm_quotes:
    "The addresses of one network share a limited number of firm quote asks an hour, and the network you're on has reached it.",
  client_seller_firm_quotes:
    "One network address can ask one seller for a limited number of firm quotes a day, and the one you're on has reached it for this seller.",
  client_firm_quote_reads:
    "One network address can read a limited number of firm quote asks each minute, and the one you're on has reached it.",
  client_late_cancellation_reads:
    "One network address can ask which bookings were cancelled late a limited number of times each minute, and the one you're on has reached it.",
  client_business_booking_reads:
    "One network address can ask what all of a business's agents booked a limited number of times each minute, and the one you're on has reached it.",
  network_business_booking_reads:
    "The addresses of one network share a limited number of questions each minute about what all of a business's agents booked, and the network you're on has reached it.",
  business_booking_reads:
    "The sandbox answers a limited number of questions each minute about what all of a business's agents booked, and this minute's are taken.",
} as const satisfies Record<string, string>

export type SandboxLimit = keyof typeof SANDBOX_LIMITS

/** The sentence for a limit this table doesn't know, as from a newer API than the reader. */
export const SANDBOX_LIMIT_GENERAL =
  'The sandbox limits how much it does in a day, and this request reached one of those limits.'

/**
 * What a business can do while a top-up limit holds, which every place that refuses a top-up adds
 * after the limit's words.
 */
export const TOP_UP_LIMIT_MEANWHILE = 'Your business keeps the test dollars it already has.'

export const isSandboxLimit = (name: string): name is SandboxLimit =>
  Object.hasOwn(SANDBOX_LIMITS, name)

/**
 * What a `sandbox.limit_reached` refusal adds to its error: the limit by name and the time, in unix
 * seconds by Avow's clock, enough of it frees up. `limit` stays the name Avow sent, which can be
 * one this reader doesn't know yet.
 */
export interface SandboxLimitRefusal {
  reason: 'sandbox.limit_reached'
  limit: string
  retryAt: bigint
}

const sandboxLimitRefusalJson = z.object({
  error: z.object({
    reason: z.literal('sandbox.limit_reached'),
    limit: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    retryAt: u64,
  }),
})

/**
 * Reads what a sandbox limit's refusal adds to an error body, or returns null for any other body,
 * including a `sandbox.limit_reached` that names no limit or no time, as a refusal of too many
 * waiting requests does. Other fields are ignored.
 */
export function parseSandboxLimitRefusal(json: unknown): SandboxLimitRefusal | null {
  const parsed = sandboxLimitRefusalJson.safeParse(json)
  return parsed.success ? parsed.data.error : null
}

/** The sentence for a limit by its name, or the general one for a name the table doesn't know. */
export const sandboxLimitSentence = (name: string): string =>
  isSandboxLimit(name) ? SANDBOX_LIMITS[name] : SANDBOX_LIMIT_GENERAL

/**
 * When a person can try again, in their own time zone, such as "at 3:40 pm", "tomorrow at 9:12 am"
 * or "on Dec 4 at 9:12 am", or "now" once the time has passed. The time rounds up to the minute,
 * so it's never before the limit frees up. `timeZone` is an IANA name, and without one it's the
 * zone of the machine or browser reading it.
 */
export function retryWhen(retryAt: bigint, now: bigint, timeZone?: string): string {
  if (retryAt <= now) return 'now'
  const minute = ((retryAt + 59n) / 60n) * 60n
  const at = new Date(Number(minute) * 1000)
  const zone = timeZone === undefined ? {} : { timeZone }
  const parts = (d: Date) => {
    const all = new Intl.DateTimeFormat('en-US', {
      ...zone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(d)
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      all.find((p) => p.type === type)?.value ?? ''
    return {
      day: Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day'))),
      clock: `${part('hour')}:${part('minute')} ${part('dayPeriod').toLowerCase()}`,
    }
  }
  const then = parts(at)
  const days = Math.round((then.day - parts(new Date(Number(now) * 1000)).day) / 86_400_000)
  if (days === 0) return `at ${then.clock}`
  if (days === 1) return `tomorrow at ${then.clock}`
  const date = new Intl.DateTimeFormat('en-US', { ...zone, month: 'short', day: 'numeric' })
  return `on ${date.format(at)} at ${then.clock}`
}

/**
 * A sandbox limit's refusal in plain words: what the limit counts and when the person can try
 * again, as two sentences. Each place that shows it adds what to do meanwhile.
 */
export function sandboxLimitText(
  refusal: SandboxLimitRefusal,
  at: { now: bigint; timeZone?: string },
): string {
  const when = retryWhen(refusal.retryAt, at.now, at.timeZone)
  return `${sandboxLimitSentence(refusal.limit)} You can try again ${when}.`
}

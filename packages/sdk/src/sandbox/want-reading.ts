import { formatUsd, quotedText } from '@avow-finance/spec'
import { momentWords } from './time-words.js'
import type { Want } from './want.js'

/**
 * How an agent read its person's want, said back in one plain line before anything is sent, and a
 * light check that the units it asks for account for the counts and the length of time in the
 * person's own words. A seller sells compute by the hour, so "8 H100s for 24 hours" is 192 H100
 * hours, and a want that asks for 8 of them would book a twenty-fourth of what the person meant.
 *
 * The check reads the agent's one-line phrasing of the request, which the agent writes from the
 * person's sentence. It looks only for numbers, never for meaning: a count is a bare number, a
 * length of time is a number with a unit of time that isn't a deadline ("within 24 hours", "in 2
 * days"), and money, clock times and dates are set aside first. It refuses only when no reading of
 * those numbers gives the quantity, so a stray number makes it more lenient and never refuses a
 * want that was read right. A want with no number in its words passes, and the reading line is
 * what lets the person catch the rest.
 */

/** A unit of time, by the minutes in one. */
const MINUTES: Record<string, number> = {
  minute: 1,
  min: 1,
  hour: 60,
  hr: 60,
  h: 60,
  day: 1440,
  week: 10_080,
  wk: 10_080,
}

/** The unit of time `what` sells by, in minutes, or null when it names none. */
const UNIT_AT_END = /(?:^|[\s-])(minutes?|mins?|hours?|hrs?|days?|weeks?|wks?)$/i

/** The minutes in one unit of what a want asks for, such as 60 for "H100 hour". */
export function timeUnitOf(what: string): number | null {
  const m = UNIT_AT_END.exec(what.trim())
  return m ? minutesIn(m[1] as string) : null
}

const minutesIn = (unit: string): number | null => {
  const u = unit.toLowerCase().replace(/s$/, '')
  return MINUTES[u] ?? null
}

/** The words for one unit of time, singular, as a reading says it. */
const UNIT_WORD: Record<number, string> = {
  1: 'minute',
  60: 'hour',
  1440: 'day',
  10080: 'week',
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  half: 0.5,
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?'
const UNIT = '(?:minutes?|mins?|hours?|hrs?|h|days?|weeks?|wks?)'
const NUMERAL = '\\d+(?:\\.\\d+)?'
const WORD_NUMBER = `(?:${Object.keys(NUMBER_WORDS).join('|')})`

/** Money, clock times, dates and percentages, which say no count and no length of time. */
const SET_ASIDE = [
  new RegExp(`[$¥€£]\\s?${NUMERAL}\\s?[km]?\\b`, 'gi'),
  new RegExp(`\\b${NUMERAL}\\s?[km]?\\s?(?:usd|dollars?|bucks|yen|jpy|eur|euros?|gbp)\\b`, 'gi'),
  /\b\d{4}-\d{2}-\d{2}(?:t[\d:.]+(?:z|[+-]\d{2}:?\d{2})?)?\b/gi,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi,
  /\b\d{1,2}:\d{2}\b/g,
  new RegExp(`\\b\\d{1,2}\\s+${MONTH}`, 'gi'),
  new RegExp(`\\b${MONTH}\\s+\\d{1,2}\\b`, 'gi'),
  /\b\d{1,2}(?:st|nd|rd|th)\b/gi,
  /\b(?:19|20)\d{2}\b/g,
  /\b\d+(?:\.\d+)?\s?%/g,
]

/** Words just before a length of time that make it a deadline or a rate, never a length of use. */
const DEADLINE_BEFORE =
  /\b(?:within|in|by|after|before|than|every|per|ago|from|until|till|past|last|once|twice|each)\s+(?:the\s+)?(?:next\s+)?$/i

/** Words just after a length of time that make it a deadline. */
const DEADLINE_AFTER = /^\s*(?:from\s+now|later|ahead|away|out|ago|before|notice)\b/i

/**
 * A length of time a request names, with "half a day" and "1.5 days" read as written. A hyphened
 * length, such as "a 30-minute call", describes the thing bought and is no length of use, so it
 * isn't one.
 */
const DURATION = new RegExp(`\\b(half\\s+an?|${NUMERAL}|${WORD_NUMBER})\\s*(${UNIT})\\b(?!-)`, 'gi')

/** The counts and the lengths of time, in minutes, that a request's words name. */
export interface AskedNumbers {
  counts: number[]
  /** Each length of use in minutes, with the words the request wrote it in, such as "24 hours". */
  durations: Array<{ minutes: number; words: string }>
}

/** Reads the counts and the lengths of use out of a person's request, as the comment above says. */
export function askedNumbers(words: string): AskedNumbers {
  let text = ` ${words.toLowerCase().replace(/×/g, ' x ')} `
  // "50,000" is one number, and "8xH100" is 8 of them.
  text = text.replace(/(\d),(\d{3})\b/g, '$1$2').replace(/\b(\d+)\s*x\s*(?=[a-z])/g, '$1 ')
  for (const pattern of SET_ASIDE) text = text.replace(pattern, ' ')
  const durations: AskedNumbers['durations'] = []
  text = text.replace(
    DURATION,
    (match, amount: string, unit: string, at: number, whole: string) => {
      const before = whole.slice(Math.max(0, at - 24), at)
      const after = whole.slice(at + match.length, at + match.length + 16)
      const minutes = minutesIn(unit)
      // A bare "h" after a word number, such as "a h", is no unit anyone writes.
      if (minutes === null || (unit === 'h' && !/^\d/.test(amount))) return match
      if (DEADLINE_BEFORE.test(before) || DEADLINE_AFTER.test(after)) return ' '
      const n = /^half/.test(amount) ? 0.5 : (NUMBER_WORDS[amount] ?? Number(amount))
      durations.push({ minutes: n * minutes, words: match.trim() })
      return ' '
    },
  )
  const counts: number[] = []
  const COUNT = new RegExp(`\\b(${NUMERAL}|${WORD_NUMBER})\\b`, 'g')
  for (const m of text.matchAll(COUNT)) {
    const token = m[1] as string
    // "a" and "an" are articles far more often than counts, and "half" alone counts nothing.
    if (token === 'a' || token === 'an' || token === 'half') continue
    const n = NUMBER_WORDS[token] ?? Number(token)
    if (Number.isFinite(n) && n > 0) counts.push(n)
  }
  return { counts, durations }
}

/** The most counts whose products the check tries, so a long request can't make it slow. */
const COUNTS_TRIED = 6

/** Every product of a non-empty set of `counts`, or null when there are too many to try. */
function productsOf(counts: number[]): Set<number> | null {
  if (counts.length > COUNTS_TRIED) return null
  const out = new Set<number>()
  for (let mask = 1; mask < 1 << counts.length; mask++) {
    let p = 1
    for (let i = 0; i < counts.length; i++) if (mask & (1 << i)) p *= counts[i] as number
    out.add(p)
  }
  return out
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

/** How a quantity splits into a count of things and a length of time, as a reading says it. */
export interface QuantitySplit {
  count: number
  /** The length of use, in units of what the want asks for. */
  length: number
  /** The minutes in one unit of what the want asks for. */
  unit: number
}

/** Why a want's quantity doesn't account for its person's words, said to the agent. */
export interface WantWordsProblem {
  code: 'want.unit_missing' | 'want.quantity_unaccounted'
  detail: string
}

/**
 * Whether `want`'s quantity accounts for the counts and the length of use in `words`, and how it
 * splits when it does. A length of use needs `what` to name a unit of time and the quantity to be
 * a count from the words times that length in that unit. Counts alone need the quantity to be one
 * of them or a product of some.
 */
export function readAskedQuantity(
  want: Pick<Want, 'what' | 'quantity'>,
  words: string,
): { split: QuantitySplit | null } | { problem: WantWordsProblem } {
  const { counts, durations } = askedNumbers(words)
  const q = want.quantity
  const products = productsOf(counts)
  const restate = `Read your person's words again, then call want with quantity in the seller's unit and asked_in_words saying what they asked, or ask your person if you can't tell. Nothing was booked or sent.`
  if (durations.length > 0) {
    const unit = timeUnitOf(want.what)
    const first = durations[0] as AskedNumbers['durations'][number]
    const said = first.words
    if (unit === null) {
      const hours = first.minutes / 60
      const example =
        counts.length === 1
          ? `${numberWords(counts[0] as number)} for ${said} is quantity ${numberWords((counts[0] as number) * hours)} of ${quotedText(`${want.what} hour`)}`
          : 'such as 8 H100s for 24 hours as quantity 192 of "H100 hour"'
      return {
        problem: {
          code: 'want.unit_missing',
          detail: `Your person's words name a length of time, ${said}, and what names no unit of time, so this would book ${q} of something for no length of time. Sellers sell compute by the hour, so name the unit in what and give quantity in that unit, ${example}. ${restate}`,
        },
      }
    }
    // With no count in the words, or too many to try, any whole number of lengths will do.
    const anyCount = counts.length === 0 || products === null
    for (const { minutes } of durations) {
      const length = minutes / unit
      const count = q / length
      const whole = count >= 1 && near(count, Math.round(count))
      const fits = anyCount ? whole : [...(products ?? [])].some((p) => near(p, count))
      if (fits) return { split: { count: anyCount ? Math.round(count) : count, length, unit } }
    }
    const one = counts.length === 1 && durations.length === 1 ? (counts[0] as number) : null
    const length = first.minutes / unit
    const expected =
      one === null
        ? ''
        : ` ${one} for ${said} is ${one} × ${numberWords(length)} ${plainUnit(unit, length)} = ${countOf(one * length, want.what)}.`
    return {
      problem: {
        code: 'want.quantity_unaccounted',
        detail: `Your person's words name ${counts.length === 0 ? '' : `${counts.map(numberWords).join(' and ')} and `}a length of time, ${said}, and quantity ${q} doesn't account for them, since quantity counts the seller's unit, ${quotedText(want.what)}.${expected} ${restate}`,
      },
    }
  }
  if (products === null || counts.length === 0) return { split: null }
  if ([...products].some((p) => near(p, q))) return { split: null }
  return {
    problem: {
      code: 'want.quantity_unaccounted',
      detail: `Your person's words name ${counts.map(numberWords).join(' and ')}, and quantity ${q} is none of them. ${restate}`,
    },
  }
}

const numberWords = (n: number) => (Number.isInteger(n) ? String(n) : String(+n.toFixed(4)))

const plainUnit = (unit: number, n: number) =>
  `${UNIT_WORD[unit] ?? 'unit'}${near(n, 1) ? '' : 's'}`

/**
 * `n` of `noun` with a plain "s" added, such as "192 H100 hours", or null when the noun would take
 * another ending, or already ends in one, so nothing guesses at an irregular plural.
 */
export function plainPlural(n: number, noun: string): string | null {
  if (n === 1) return `1 ${noun}`
  if (/(s|x|z|ch|sh|[^aeiou]y)$/i.test(noun) || !/[a-z0-9]$/i.test(noun)) return null
  return `${numberWords(n)} ${noun}s`
}

/** `n` of what a want asks for, number included. */
const countOf = (n: number, what: string) => plainPlural(n, what) ?? `${n} × ${quotedText(what)}`

/**
 * How the agent read the want, in one plain line for its person, such as "8 H100s × 24 hours = 192
 * H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400." The split shows only when the
 * quantity came from a count for a length of time, and the thing counted is `what` without its
 * unit, said only where plain words are safe.
 */
export function wantReading(want: Want, split: QuantitySplit | null): string {
  const total = countOf(want.quantity, want.what)
  const thing = want.what.replace(UNIT_AT_END, '').trim()
  const counted = split && thing !== '' ? plainPlural(split.count, thing) : null
  const head =
    split && counted
      ? `${counted} × ${numberWords(split.length)} ${plainUnit(split.unit, split.length)} = ${total}`
      : total
  return `${head}, by ${momentWords(want.deliverBy, want.offsetMinutes)}, at most ${formatUsd(want.maxTotal)}.`
}

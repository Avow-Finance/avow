import { formatUsd, quotedText } from '@avow-finance/spec'
import { momentWords } from './time-words.js'
import type { Want } from './want.js'

/**
 * How an agent read its person's want, said back in one plain line, and the check that holds a
 * want's quantity to the person's own words before anything is ordered, proposed in a setup or
 * bargained for. A seller sells compute by the hour, so "8 H100s for 24 hours" is 192 H100 hours,
 * and a want that asks for 8 of them would book a twenty-fourth of what the person meant.
 *
 * The check reads the agent's one-line phrasing of the request. It reads numbers and never
 * meaning, so it can't place every phrasing, and what it does with one it can't place depends on
 * what the thing is sold by.
 *
 * A thing sold by time fails closed. It is one when `what` names a unit of time ("H100 hour"), or
 * when the offer the want would book does and `what` names none ("H100" against "Test H100
 * hour"). Its quantity passes only when
 * - the words state it as a total in the seller's unit, such as "192 H100 hours",
 * - it is a count from the words, or 1 when they give none and state no total, times a length of
 *   time they give, or
 * - the words hold no number at all.
 * A count with no length is refused, asking how long. So is a quantity that is a count alone, a
 * product of counts or a range of them when the words name a length longer than one unit, and one
 * outside the ends of a range. Everything else is refused too, and the refusal says to state the
 * total in the seller's unit.
 *
 * A thing sold by the piece stays easy. Its quantity passes as a count from the words, as 1 when
 * a determiner leads the thing ("a translation of my 12-page contract"), and when the words hold
 * no count. Lengths of time describe it or say how long it's wanted, and count nothing.
 *
 * So for a thing sold by time the check refuses a right reading whenever it can't read the
 * length, such as "all day", "for the weekend" and "for a quarter", when the quantity is also a
 * product of the counts in the words, when a total is said per day or per run with no count ("8
 * GPU hours a day for 3 days" sent as 24), and for a month, a year or "overnight" against another
 * unit. Stating the total gets each through. A thing whose name ends in a unit of time and is
 * sold by the piece all the same reads as sold by time, and is refused until the total is stated
 * in that unit.
 *
 * It still passes these misreadings:
 * - A want with no words. Only the MCP tool requires them, so `avow-sandbox want` without
 *   `--asked` and `want` called from code are held to nothing.
 * - Words with no number, such as "H100s for the weekend", for any quantity.
 * - A count for a thing sold by the piece that should have been sold by time, when no offer the
 *   want finds is sold by time and `what` names no unit.
 * - A quantity that is a different count from the words than the person meant, or another product
 *   of a count and a length in them, such as 72 for "8 H100s for 24 hours and 3 runs".
 * - A number its seller's unit follows by chance, as in "8 GPU hours a day for 3 days" sent as 8.
 */

/** The units of time the check reads, by the word a reading says each with. */
export type TimeUnit =
  | 'second'
  | 'minute'
  | 'hour'
  | 'day'
  | 'week'
  | 'fortnight'
  | 'month'
  | 'year'
  | 'night'

/**
 * The minutes in one of each unit, or null for a month, a year and a night, which are no fixed
 * number of minutes, so a length in one counts only against a `what` in the same unit.
 */
const MINUTES: Record<TimeUnit, number | null> = {
  second: 1 / 60,
  minute: 1,
  hour: 60,
  day: 1440,
  week: 10_080,
  fortnight: 20_160,
  month: null,
  year: null,
  night: null,
}

/** The unit each way of writing one names. */
const UNIT_NAMES: Record<string, TimeUnit> = {
  second: 'second',
  sec: 'second',
  minute: 'minute',
  min: 'minute',
  hour: 'hour',
  hr: 'hour',
  h: 'hour',
  day: 'day',
  d: 'day',
  week: 'week',
  wk: 'week',
  fortnight: 'fortnight',
  month: 'month',
  year: 'year',
  yr: 'year',
}

const UNIT_WORDS =
  'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|fortnights?|months?|years?|yrs?'

/** A unit of time at the end of a thing's name, or just before a comma or a bracket in it. */
const UNIT_AT_END = new RegExp(`(?:^|[\\s-])(${UNIT_WORDS})(?=\\s*(?:$|[,(]))`, 'i')

/** A rate in a thing's name, such as "per hour" and "/day". */
const UNIT_AS_RATE = new RegExp(`(?:\\bper|\\/)\\s*(${UNIT_WORDS})\\b`, 'i')

const RATE_WORDS: Record<string, TimeUnit> = {
  hourly: 'hour',
  daily: 'day',
  weekly: 'week',
  monthly: 'month',
  yearly: 'year',
}

/** Words before a unit of time the thing isn't sold by: "next day", "half hour", "two days". */
const NOT_SOLD_BY =
  /\b(?:next|same|all|every|one|two|three|four|five|six|seven|eight|nine|ten|half|a|an)[\s-]*$/i

/** A number standing by itself just before a unit of time. */
const NUMBER_BEFORE = /(?<![\w.])(\d+(?:\.\d+)?)[\s-]*$/

const unitNamed = (unit: string): TimeUnit | null =>
  UNIT_NAMES[unit.toLowerCase().replace(/s$/, '')] ?? null

/**
 * The unit of time a thing is sold by, read from its name: hour for "H100 hour", "H100 hour (on
 * demand)", "H100 per hour" and "hourly H100". A length that describes the thing names none, so
 * "Call of 30 minutes" and "Translation, next day" are sold by the piece.
 */
export function timeUnitOf(what: string): TimeUnit | null {
  const name = what.trim()
  const rate = /\b(hourly|daily|weekly|monthly|yearly)\b/i.exec(name)?.[1]
  if (rate !== undefined) return RATE_WORDS[rate.toLowerCase()] ?? null
  const per = UNIT_AS_RATE.exec(name)?.[1]
  if (per !== undefined) return unitNamed(per)
  const end = UNIT_AT_END.exec(name)
  if (!end) return null
  const unit = end[1] as string
  const before = name.slice(0, end.index + 1)
  if (NOT_SOLD_BY.test(before)) return null
  // "30 minutes" and "1 hour" are a length, and the 4090 in "RTX 4090 hour" is a model's number.
  const n = NUMBER_BEFORE.exec(before)?.[1]
  if (n !== undefined && (/s$/i.test(unit) || Number(n) === 1)) return null
  return unitNamed(unit)
}

const ONES: Record<string, number> = {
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
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}

const NUMBER_WORD = `(?:${[...Object.keys(ONES), ...Object.keys(TENS), 'hundred'].join('|')})`
const NUMBER_WORDS = new RegExp(`\\b${NUMBER_WORD}(?:(?:-|\\s+)${NUMBER_WORD})*\\b`, 'gi')

/** A number being read from its words, with whether it holds its tens and its ones yet. */
interface Folding {
  value: number
  tens: boolean
  ones: boolean
}

/**
 * Number words up to 999 written as digits, so "twenty-four" and "one hundred twenty" read as 24
 * and 120. Words that don't make one number, such as "eight twenty", stay two numbers. A dozen, a
 * couple and "and a half" are read too.
 */
function numberWordsAsDigits(text: string): string {
  const digits = text.replace(NUMBER_WORDS, (run) => {
    const out: number[] = []
    let cur: Folding | null = null
    for (const word of run.toLowerCase().split(/[\s-]+/)) {
      const tens = TENS[word]
      const ones = ONES[word]
      let next: Folding
      if (word === 'hundred') {
        // "three hundred" is one number, and a bare "hundred" is 100.
        const joins = cur !== null && cur.value < 10
        next = { value: joins && cur ? cur.value * 100 : 100, tens: false, ones: false }
        if (!joins && cur) out.push(cur.value)
      } else if (tens !== undefined) {
        const joins = cur !== null && !cur.tens && !cur.ones
        next = { value: (joins && cur ? cur.value : 0) + tens, tens: true, ones: false }
        if (!joins && cur) out.push(cur.value)
      } else {
        const n = ones as number
        // "twenty four" is one number, "one hundred twelve" too, and "twenty twelve" is two.
        const joins = cur !== null && !cur.ones && !(cur.tens && n > 9)
        next = { value: (joins && cur ? cur.value : 0) + n, tens: true, ones: true }
        if (!joins && cur) out.push(cur.value)
      }
      cur = next
    }
    if (cur) out.push(cur.value)
    return out.join(' ')
  })
  // "2 dozen" is 24, "a couple of days" is 2 days, and "2 and a half days" and "a day and a
  // half" are 2.5 days and 1.5 days.
  return digits
    .replace(/\bhalf\s+a\s+dozen\b/gi, '6')
    .replace(/(?:(?<![\w.])(\d+(?:\.\d+)?)|\ban?)\s+dozen\b/gi, (_, n: string | undefined) =>
      String((n === undefined ? 1 : Number(n)) * 12),
    )
    .replace(/\b(?:a\s+)?couple\s+(?:of\s+)?/gi, '2 ')
    .replace(/(?<![\w.])(\d+)\s+and\s+a\s+half\b/gi, '$1.5')
    .replace(new RegExp(`\\ban?\\s+(${UNIT_WORDS})\\s+and\\s+a\\s+half\\b`, 'gi'), '1.5 $1s')
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?'
const UNIT = `(?:${UNIT_WORDS}|h)`
const NUMERAL = '\\d+(?:\\.\\d+)?'

/** What stands where a number was set aside, so what follows it still reads as following one. */
const ASIDE = ' § '

/** Money, clock times, dates, percentages and sizes, which say no count and no length of time. */
const SET_ASIDE = [
  new RegExp(`[$¥€£]\\s?${NUMERAL}\\s?(?:[km]|thousand|million|billion)?\\b`, 'gi'),
  new RegExp(
    `\\b${NUMERAL}\\s?(?:[km]|thousand|million|billion)?\\s?(?:usd|dollars?|bucks|yen|jpy|eur|euros?|gbp)\\b`,
    'gi',
  ),
  /\b\d{4}-\d{2}-\d{2}(?:t[\d:.]+(?:z|[+-]\d{2}:?\d{2})?)?\b/gi,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi,
  /\b\d{1,2}:\d{2}\b/g,
  new RegExp(`\\b\\d{1,2}\\s+${MONTH}`, 'gi'),
  new RegExp(`\\b${MONTH}\\s+\\d{1,2}\\b`, 'gi'),
  /\b\d{1,2}(?:st|nd|rd|th)\b/gi,
  // A year, unless a plural follows it, as in "2026 tokens".
  /\b20[23]\d\b(?!\s+[a-z]+s\b)/gi,
  /\b\d+(?:\.\d+)?\s?%/g,
  new RegExp(`\\b${NUMERAL}\\s?(?:gb|tb|mb|kb|gib|tib|ghz|mhz|kw|mbps|gbps|ms|fps|px)\\b`, 'gi'),
  // A budget with no currency, such as "no more than 400" or "max 400 total".
  new RegExp(
    `\\b(?:under|below|max(?:imum)?|most|budget(?:\\s+of)?|more\\s+than|less\\s+than|up\\s+to|cap(?:ped)?(?:\\s+(?:at|of))?|limit(?:\\s+of)?)\\s+${NUMERAL}\\s?[km]?\\b(?=\\s*(?:$|[.,;!?)]|(?:in\\s+)?total\\b|all\\s+in\\b|overall\\b))`,
    'gi',
  ),
]

/** Names a model's number follows, such as the 3 in "Llama 3" and the 4090 in "RTX 4090". */
const MODEL_NAMES = new Set(
  'llama claude gpt gemini mistral mixtral qwen deepseek phi gemma sonnet opus haiku rtx gtx epyc xeon ryzen tesla quadro radeon arc whisper grok flux sdxl'.split(
    ' ',
  ),
)

/**
 * Words that name nothing a number could count or describe, so a number before one stands alone
 * and a length before one describes no thing.
 */
const FUNCTION_WORDS = new Set(
  'a an and as at by each every all for from in is are no not of on or over per plus the this that next last then to under until till with within before after than more less x max total starting delivered please'.split(
    ' ',
  ),
)

/** The word right after a place in the text, in lower case, or null when none follows. */
const wordAfter = (text: string): string | null =>
  /^[\s,-]*([a-z][\w-]*)/i.exec(text)?.[1]?.toLowerCase() ?? null

/** Whether the word after a place is one a number could count, such as the H100s in "8 H100s". */
const thingAfter = (text: string): boolean => {
  const word = wordAfter(text)
  return word !== null && !FUNCTION_WORDS.has(word)
}

/** Words in capitals a count often follows, which name no model. */
const PLAIN_CAPITALS = new Set(
  'GPU GPUS CPU CPUS VM VMS TPU API AI ML OK ASAP UTC GMT JST PST EST CET'.split(' '),
)

/** A word, then a number. */
const WORD_THEN_NUMBER = new RegExp(
  `\\b([A-Za-z][A-Za-z-]*)(\\s+)(${NUMERAL})(?![\\w]|\\.\\d)`,
  'g',
)

/**
 * Sets aside a number that is part of a model's name, so "an RTX 4090 for 10 hours" counts no
 * 4090. A number is one when it follows a name the list knows or the same word it follows in
 * `what`. It is one too after a word in capitals such as RTX, or a single capital letter such as
 * the H in "H 100", unless a thing or a unit of time follows the number, since "On GCP 8 H100s"
 * counts 8 of them and "GPU 24 hours" is a length.
 */
function withoutModelNumbers(text: string, what: string): string {
  const inWhat = new Set(
    [...what.matchAll(new RegExp(`\\b([A-Za-z][A-Za-z-]*)\\s+(${NUMERAL})(?!\\w)`, 'g'))].map(
      (m) => `${(m[1] as string).toLowerCase()} ${m[2]}`,
    ),
  )
  // Words all in capitals have no capitals to tell a name by.
  const cased = /[a-z]/.test(text)
  return text.replace(
    WORD_THEN_NUMBER,
    (match, word: string, gap: string, n: string, at: number) => {
      const known = MODEL_NAMES.has(word.toLowerCase()) || inWhat.has(`${word.toLowerCase()} ${n}`)
      const letter =
        /^[A-Z]$/.test(word) && word !== 'I' && !(word === 'A' && text.slice(0, at).trim() === '')
      const capitals = cased && (letter || (/^[A-Z]{2,}$/.test(word) && !PLAIN_CAPITALS.has(word)))
      const named = known || (capitals && !thingAfter(text.slice(at + match.length)))
      return named ? `${word}${gap}§` : match
    },
  )
}

/** A number written with its size, such as 1M, 500k and 1.5k. */
const SIZED = /(?<![\w.])(\d+(?:\.\d+)?)(k|K|M)\b/g

const SIZES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 }

/**
 * Numbers with a size written as one number, so "1M" and "1 million" are 1000000 and "1.5k" is
 * 1500. One that `what` writes the same way, such as the 1M in "1M tokens", is the thing's own
 * and is set aside.
 */
function sizesAsNumbers(text: string, what: string): string {
  const own = new Set([...what.matchAll(SIZED)].map((m) => m[0].toLowerCase()))
  return text
    .replace(SIZED, (match, n: string, size: string) =>
      own.has(match.toLowerCase()) ? ASIDE : String(Number(n) * (size === 'M' ? 1e6 : 1e3)),
    )
    .replace(
      new RegExp(`(?:(?<![\\w.])(${NUMERAL}|an?)\\s+)?\\b(thousand|million|billion)s?\\b`, 'gi'),
      (_, n: string | undefined, size: string) =>
        String(
          (n === undefined || /^an?$/i.test(n) ? 1 : Number(n)) * (SIZES[size.toLowerCase()] ?? 1),
        ),
    )
}

/** Words just before a length of time that make it a deadline or a limit, never a length of use. */
const DEADLINE_BEFORE =
  /\b(?:within|in|by|on|after|before|than|every|per|each|from|until|till)\s+(?:the\s+)?(?:next\s+)?$/i

/** Words just after a length of time that make it a deadline whatever leads it. */
const DEADLINE_AFTER =
  /^[\s-]*(?:notice|turnaround|deadline|delivery|shipping|lead\s+time|sla|response)\b/i

/** Words just after a length of time that make it a deadline unless "for" leads it. */
const LATER_AFTER = /^\s*(?:from\s+now|later|ahead|away|out|ago|before)\b/i

/** What stands just before "a day" when it's a rate, as in "2 hours a day" or "$5 a day". */
const RATE_BEFORE = new RegExp(`(?:§|\\d|\\btimes|\\bonce|\\btwice|\\b${UNIT})\\s*$`, 'i')

/** "for", with the words that may stand between it and a length of use, and no article. */
const FOR_BEFORE =
  /\bfor\s+(?:(?:about|around|roughly|approximately|nearly|almost|exactly|just|only|over|under|up\s+to|at\s+least|at\s+most|more\s+than|less\s+than|no\s+more\s+than|no\s+less\s+than|a\s+total\s+of|another|the\s+next)\s+)*$/i

/** Words for a booked stretch of time, which a length before one is the length of. */
const STRETCH_WORDS = new Set(
  'rental rentals run runs lease booking reservation period stint burst stretch term usage allocation job jobs window slot block session'.split(
    ' ',
  ),
)

/** Words that may stand between a number and its unit of time, as in "24 straight hours". */
const LENGTH_WORDS =
  'straight|full|whole|consecutive|continuous|solid|entire|uninterrupted|total|wall-clock|clock|calendar|business|working|more|extra|additional'

/** A unit of time written whole and in the singular, as it is before a thing: "30 minute call". */
const WHOLE_UNIT = /^(?:second|minute|hour|day|week|fortnight|month|year)$/i

/**
 * A length of time, with "half a day", "an hour", "1.5 days", "24-hour", "24 straight hours",
 * "24H" and "2d" read as written.
 */
const LENGTH = new RegExp(
  `(?<![\\w.])(half\\s+an?|an?|${NUMERAL})(\\s*-\\s*|\\s*)(?:(?:${LENGTH_WORDS})(?:\\s+|-))?(${UNIT}|H|d)\\b`,
  'g',
)

/**
 * Two numbers written as a range, such as "2 to 3" and "8-10", with the unit of time after them
 * when there is one, as in "2 to 3 days" and "2-3 full days".
 */
const RANGE = new RegExp(
  `(?<![\\w.])(${NUMERAL})\\s*(?:-|–|to)\\s*(${NUMERAL})(?:\\s*-?\\s*(?:(?:${LENGTH_WORDS})(?:\\s+|-))?(${UNIT_WORDS}|h)\\b|(?![\\w.]))`,
  'gi',
)

/**
 * A number, the thing it counts and a unit of time, such as "192 H100 hours" and "48 GPU-hours",
 * which states a total in a seller's unit.
 */
const TOTAL = new RegExp(
  `(?<![\\w.§])(${NUMERAL})\\s+((?:(?:[A-Za-z]\\w*|§)(?:\\s+|-)+){1,3}?)(${UNIT_WORDS})\\b`,
  'gi',
)

/** A number the words call the total, as in "192 in total" and "192 total". */
const BARE_TOTAL = new RegExp(
  `(?<![\\w.#])(${NUMERAL})\\s+(?:in\\s+total|total|altogether|in\\s+all)\\b`,
  'gi',
)

/** A number or a range of them, from its low end to its high end. */
export interface Span {
  low: number
  high: number
}

const point = (n: number): Span => ({ low: n, high: n })
const times = (a: Span, b: Span): Span => ({ low: a.low * b.low, high: a.high * b.high })
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))
const holds = (s: Span, q: number) => (q > s.low && q < s.high) || near(q, s.low) || near(q, s.high)
const isPoint = (s: Span) => near(s.low, s.high)

/** A length of time a request names. */
export interface AskedLength {
  /** The number as written, such as 5 for "5 days", or both ends of "2 to 3 days". */
  amount: Span
  unit: TimeUnit
  /** The words the request wrote it in, such as "24 hours". */
  words: string
  /**
   * `use` for a length of use, such as "for 24 hours" and "a 24-hour rental". `about` for one that
   * may only describe a thing: written with a hyphen or with its unit in the singular before the
   * thing ("30-minute call", "30 minute call"), or after a plural and "of" ("files of 45
   * minutes"). Only what a thing sold by time is checked against reads the difference, and there
   * both are lengths.
   */
  kind: 'use' | 'about'
}

/** A total the words state in a seller's unit, such as "192 H100 hours". */
export interface AskedTotal {
  amount: number
  /** The unit the words state it in, or null for "192 in total", which is in the seller's own. */
  unit: TimeUnit | null
  words: string
}

/** The numbers a request's words name, each read as one kind of thing. */
export interface AskedNumbers {
  /** Counts of things, a range among them as its two ends. */
  counts: Span[]
  lengths: AskedLength[]
  totals: AskedTotal[]
  /** Whether a determiner such as "a", "my" or "the" comes before any number: "a 12-page contract". */
  articleLed: boolean
}

/** Reads the counts, lengths of time and stated totals out of a person's request. */
export function askedNumbers(words: string, what = ''): AskedNumbers {
  let text = ` ${words} `
    .replace(/×/g, ' x ')
    // "50,000" is one number, "2x8" is two, and "8xH100" is 8 of them.
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*x\s*(?=\d)/gi, '$1 ')
    .replace(/(?<![\w.])(\d+(?:\.\d+)?)\s*x\s*(?=[a-z])/gi, '$1 ')
  text = numberWordsAsDigits(text)
  const determiner = text.search(/\b(?:an?|my|our|the|this|that)\b/i)
  const digit = text.search(/\d/)
  const articleLed = determiner !== -1 && (digit === -1 || determiner < digit)
  text = withoutModelNumbers(text, what)
  for (const pattern of SET_ASIDE) text = text.replace(pattern, ASIDE)
  text = sizesAsNumbers(text, what)
  const lengths: AskedLength[] = []
  const totals: AskedTotal[] = []
  const counts: Span[] = []
  const context = (whole: string, at: number, length: number) => ({
    before: whole.slice(Math.max(0, at - 40), at),
    after: whole.slice(at + length),
  })
  // A range is one only as a count of things or a length of use. After "within", "in", "by" or
  // "on" it's a deadline or a date, and running down, or with no thing after it, it's a label,
  // such as "9-5 support" and "nodes 1-4". Those count nothing.
  text = text.replace(
    RANGE,
    (match, low: string, high: string, unit: string | undefined, at: number, whole: string) => {
      const { before, after } = context(whole, at, match.length)
      if (Number(low) >= Number(high)) return ASIDE
      const span = { low: Number(low), high: Number(high) }
      const named = unit === undefined ? null : unitNamed(unit)
      if (named !== null) {
        const led = FOR_BEFORE.test(before)
        if (DEADLINE_AFTER.test(after) || (!led && DEADLINE_BEFORE.test(before))) return ASIDE
        lengths.push({ amount: span, unit: named, words: match.trim(), kind: 'use' })
        return ASIDE
      }
      if (DEADLINE_BEFORE.test(before) || !thingAfter(after)) return ASIDE
      counts.push(span)
      return ASIDE
    },
  )
  text = text.replace(
    LENGTH,
    (match, amount: string, joint: string, unit: string, at: number, whole: string) => {
      const named = unitNamed(unit)
      const article = /^an?$/i.test(amount)
      // A unit of one letter is one only right after a number, so "a h", "2 d" and the H in "4 H
      // 100 cards" are none. A lower-case "h" may stand apart, as in "24 h".
      const short = /^[hd]$/i.test(unit)
      const attached = joint === '' && /^\d/.test(amount) && unit !== 'D'
      if (named === null || (short && !attached && !(unit === 'h' && /^\d/.test(amount)))) {
        return match
      }
      const { before, after } = context(whole, at, match.length)
      const led = FOR_BEFORE.test(before)
      if (DEADLINE_AFTER.test(after)) return ASIDE
      if (!led && (DEADLINE_BEFORE.test(before) || LATER_AFTER.test(after))) return ASIDE
      if (article && RATE_BEFORE.test(before)) return ASIDE
      const n = /^half/i.test(amount) ? 0.5 : article ? 1 : Number(amount)
      const next = wordAfter(after)
      // "24-hour" and "24 hour" stand before the thing they describe, unless "for" leads them or
      // the thing is a stretch of time, as in "for 24 hour" and "a 24 hour rental".
      const beforeThing =
        (joint.includes('-') || (!article && n !== 1 && WHOLE_UNIT.test(unit))) &&
        !led &&
        next !== null &&
        !FUNCTION_WORDS.has(next) &&
        !STRETCH_WORDS.has(next)
      const describes = beforeThing || /\b[a-z]+s\s+of\s+$/i.test(before)
      lengths.push({
        amount: point(n),
        unit: named,
        words: match.trim(),
        kind: describes ? 'about' : 'use',
      })
      return ASIDE
    },
  )
  // "Overnight" is a length of use of no fixed length, unless it says how soon something comes.
  text = text.replace(/\bovernight\b/gi, (match, at: number, whole: string) => {
    if (DEADLINE_AFTER.test(whole.slice(at + match.length))) return ASIDE
    lengths.push({ amount: point(1), unit: 'night', words: 'overnight', kind: 'use' })
    return ASIDE
  })
  // A number, a thing and a unit of time is a total in that unit, unless "for" leads it, when
  // it's a length with a word of its own in it, as in "for 24 glorious hours".
  text = text.replace(
    TOTAL,
    (match, amount: string, things: string, unit: string, at: number, whole: string) => {
      const named = unitNamed(unit)
      // A model's number set aside inside the thing's name, as in "10 RTX 4090 hours", is no word.
      const between = things
        .toLowerCase()
        .split(/[\s§-]+/)
        .filter((w) => w !== '')
      if (named === null || between.some((w) => FUNCTION_WORDS.has(w) || unitNamed(w) !== null)) {
        return match
      }
      const { before, after } = context(whole, at, match.length)
      const led = FOR_BEFORE.test(before)
      if (DEADLINE_AFTER.test(after) || (!led && DEADLINE_BEFORE.test(before))) return ASIDE
      if (led) {
        lengths.push({
          amount: point(Number(amount)),
          unit: named,
          words: match.trim(),
          kind: 'use',
        })
        return ASIDE
      }
      totals.push({ amount: Number(amount), unit: named, words: match.trim() })
      return ASIDE
    },
  )
  // A number said to be the total, after the first number in the words, which is the count:
  // "8 H100s for 24 hours, 192 in total".
  const firstNumber = text.search(/(?<![\w.#])\d/)
  text = text.replace(BARE_TOTAL, (match, lone: string, at: number) => {
    if (at <= firstNumber) return match
    totals.push({ amount: Number(lone), unit: null, words: match.trim() })
    return ASIDE
  })
  for (const m of text.matchAll(/(?<![\w.#])(\d+(?:\.\d+)?)(?![\w%]|\.\d)/g)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) counts.push(point(n))
  }
  return { counts, lengths, totals, articleLed }
}

/** The most counts and lengths whose products the check tries, so long words can't make it slow. */
const COUNTS_TRIED = 10
const LENGTHS_TRIED = 4

/** Every product of a non-empty set of `counts`. */
function productsOf(counts: Span[]): Span[] {
  const out: Span[] = []
  for (let mask = 1; mask < 1 << counts.length; mask++) {
    let p = point(1)
    for (let i = 0; i < counts.length; i++) if (mask & (1 << i)) p = times(p, counts[i] as Span)
    out.push(p)
  }
  return out
}

/** A length of time with how many of the seller's unit it is. */
interface CountedLength {
  /** The number as written, such as 5 for "5 days". */
  amount: Span
  /** The length in the seller's unit, such as 120 for "5 days" against an hour. */
  inUnit: Span
}

/**
 * How many of `unit` an amount of `from` is, or null when no fixed rule says, as for a month
 * against an hour. An amount in the same unit counts as written.
 */
function inUnitOf(amount: number, from: TimeUnit, unit: TimeUnit): number | null {
  if (from === unit) return amount
  const one = MINUTES[unit]
  const each = MINUTES[from]
  return each === null || one === null ? null : (amount * each) / one
}

/** One way some lengths multiply, and the length itself when it's one length alone. */
interface LengthReading {
  product: Span
  one: CountedLength | null
}

/**
 * Every way some of `lengths` multiply into a number of the unit. Each length taken counts either
 * as its length in the unit or as its bare number, and at least one counts as its length, so "2
 * hours a day for 5 days" reads as 2 × 5 hours as well as 120. A reading of one length alone comes
 * first, and names it, since that one can be said back as a count times a length.
 */
function lengthReadings(lengths: CountedLength[]): LengthReading[] {
  const out: LengthReading[] = []
  // Each length is left out, taken as its length in the unit or taken as its bare number.
  const pick = (i: number, product: Span, taken: CountedLength[], asLength: boolean) => {
    const l = lengths[i]
    if (l === undefined) {
      if (asLength) out.push({ product, one: taken.length === 1 ? (taken[0] ?? null) : null })
      return
    }
    pick(i + 1, product, taken, asLength)
    pick(i + 1, times(product, l.inUnit), [...taken, l], true)
    pick(i + 1, times(product, l.amount), [...taken, l], asLength)
  }
  pick(0, point(1), [], false)
  return out.sort((a, b) => Number(b.one !== null) - Number(a.one !== null))
}

/** How a quantity splits into a count of things and a length of time, as a reading says it. */
export interface QuantitySplit {
  /** A count the words gave, as they gave it. */
  count: number
  /** The length of use, in units of what the want asks for. */
  length: number
  /** The unit of time what the want asks for is sold by. */
  unit: TimeUnit
}

/** Why a want's quantity doesn't account for its person's words, said to the agent. */
export interface WantWordsProblem {
  code: 'want.unit_missing' | 'want.length_unclear' | 'want.quantity_unaccounted'
  detail: string
}

/**
 * What the check holds a want to beyond its own words: the offer it would book, when `what` names
 * no unit of time and the offer's item does, as "H100" against "Test H100 hour".
 */
export interface SoldBy {
  unit: TimeUnit
  /** The offer's item, by its name, which is its seller's own words. */
  item: string
}

/** A refusal that a want's words don't account for its quantity, which nothing was sent before. */
export class WantWordsRefused extends Error {
  readonly problem: WantWordsProblem

  constructor(problem: WantWordsProblem) {
    super(problem.detail)
    this.name = 'WantWordsRefused'
    this.problem = problem
  }
}

const NOTHING_SENT = 'Nothing was booked or sent.'

const spanWords = (s: Span) =>
  isPoint(s) ? numberWords(s.low) : `${numberWords(s.low)} to ${numberWords(s.high)}`

/**
 * Whether `want`'s quantity accounts for its person's `words`, and how it splits when the
 * quantity is one count the words gave times one length.
 *
 * A thing sold by time, which `what` says by ending in a unit of time or `sold` says of the offer
 * the want would book, fails closed. It passes only when the words state the quantity as a total
 * in the seller's unit ("192 H100 hours"), when the quantity is a count from the words, or 1 when
 * they give none and state no total, times a length they give, or when the words hold no number at all. A count with
 * no length is refused, and so is a quantity that is a count alone when the words name a length
 * longer than one unit.
 *
 * A thing sold by the piece passes with a count from the words, with 1 when a determiner leads
 * the thing ("a translation of my 12-page contract"), and when the words hold no count.
 */
export function readAskedQuantity(
  want: Pick<Want, 'what' | 'quantity'>,
  words: string,
  sold: SoldBy | null = null,
): { split: QuantitySplit | null } | { problem: WantWordsProblem } {
  const read = askedNumbers(words, want.what)
  const q = want.quantity
  const named = timeUnitOf(want.what)
  const unit = named ?? sold?.unit ?? null
  if (unit === null) return pieceProblem(read, q) ?? { split: null }
  // The seller's unit as a total says it: "H100 hours" from "H100 hour", and from "H100" and hour.
  const item = named === null ? `${want.what} ${unit}` : want.what
  // A total and a count read as the person would say them, "192 H100 hours" and "8 H100s", from
  // "H100 hour", "hourly H100" and "H100" alike.
  const thing = thingOf(want.what)
  const total = (n: number) => countOf(n, thing === '' ? unit : `${thing} ${unit}`)
  const pieces = (n: number) => countOf(n, thing === '' ? want.what : thing)
  const refuse = (
    code: WantWordsProblem['code'],
    why: string,
    example: string,
    howLong = false,
  ) => ({
    problem: {
      code: named === null ? ('want.unit_missing' as const) : code,
      detail: `${
        named === null && sold
          ? `The best fit, ${quotedText(sold.item)}, is sold by the ${unit}, and what names no unit of time, so name it in what, as ${quotedText(item)}, and count quantity in it. `
          : ''
      }${why} ${
        howLong
          ? `Ask your person how long they want it for, then state the total in the seller's unit in asked_in_words, such as ${example}, and give that total as quantity.`
          : `State the total in the seller's unit in asked_in_words, such as ${example}, and give that total as quantity, or ask your person how long they want it for.`
      } ${NOTHING_SENT}`,
    },
  })
  const generic = `${total(192)} (${pieces(8)} for 24 hours)`
  if (read.counts.length + read.lengths.length + read.totals.length === 0) return { split: null }
  const stated: number[] = []
  for (const t of read.totals) {
    const inUnit = t.unit === null ? t.amount : inUnitOf(t.amount, t.unit, unit)
    if (inUnit === null) continue
    if (near(inUnit, q)) return { split: null }
    stated.push(inUnit)
  }
  // A total the words state in the seller's unit is no count of things, and the one to suggest.
  // Beside a length it may be a total per day or per run, so the person is the one to say.
  const statedExample =
    stated[0] === undefined
      ? null
      : `${total(stated[0])}${read.lengths.length > 0 ? ' if that is all they want' : ''}`
  const counts = read.counts
  const said = counts.map(spanWords).join(' and ')
  const first = read.lengths[0]
  if (first === undefined) {
    return counts.length === 0
      ? refuse(
          'want.quantity_unaccounted',
          `Your person's words state ${read.totals.map((t) => t.words).join(' and ')}, and quantity ${q} isn't that total.`,
          statedExample ?? generic,
        )
      : refuse(
          'want.quantity_unaccounted',
          `Your person's words name ${said} and no length of time this check can read, so quantity ${q} of ${quotedText(item)} can't be told from them.`,
          one(counts) === null
            ? generic
            : `${total((one(counts) as number) * 24)} if they mean ${pieces(one(counts) as number)} for 24 hours`,
          true,
        )
  }
  // With a total stated and no count, the total is what the person counted, and no length of use
  // is taken to stand for it: "48 GPU hours over 3 days" is 48 and never 72.
  if (counts.length === 0 && statedExample !== null) {
    return refuse(
      'want.quantity_unaccounted',
      `Your person's words state ${read.totals.map((t) => t.words).join(' and ')}, and quantity ${q} isn't that total.`,
      statedExample,
    )
  }
  if (counts.length > COUNTS_TRIED || read.lengths.length > LENGTHS_TRIED) {
    return refuse(
      'want.quantity_unaccounted',
      `Your person's words hold more numbers than this check reads against a quantity.`,
      generic,
    )
  }
  const counted: CountedLength[] = []
  for (const l of read.lengths) {
    const low = inUnitOf(l.amount.low, l.unit, unit)
    const high = inUnitOf(l.amount.high, l.unit, unit)
    if (low === null || high === null) {
      return {
        problem: {
          code: named === null ? 'want.unit_missing' : 'want.length_unclear',
          detail: `Your person's words name a length of time, ${l.words}, which is no fixed number of ${unit}s, so quantity ${q} of ${quotedText(item)} can't be checked against it. State the total in the seller's unit in asked_in_words, such as ${generic}, and give that total as quantity, or ask your person how long they mean in hours or days. ${NOTHING_SENT}`,
        },
      }
    }
    counted.push({ amount: l.amount, inUnit: { low, high } })
  }
  // With no count in the words, the count is 1.
  const bare = counts.length === 0 ? [point(1)] : productsOf(counts)
  const only = one(counts)
  const length =
    counted.length === 1 && isPoint((counted[0] as CountedLength).inUnit)
      ? (counted[0] as CountedLength).inUnit.low
      : null
  // What the words come to when they give one count, or none, and one length.
  const example =
    statedExample ??
    (length === null || (only === null && counts.length > 0)
      ? generic
      : only === null
        ? `${total(length)} (${first.words})`
        : `${total(only * length)} (${pieces(only)} for ${first.words})`)
  // A quantity that is a count alone leaves out a length longer than one unit.
  const long = counted.some((l) => l.inUnit.low > 1 + 1e-9)
  if (long && bare.some((b) => holds(b, q))) {
    return refuse(
      'want.quantity_unaccounted',
      `${counts.length === 0 ? `Quantity ${q} counts one thing alone` : `Quantity ${q} is a count from your person's words alone`}, and the words name a length of time, ${first.words}, which quantity has to count too, since it counts ${quotedText(item)}.`,
      example,
    )
  }
  for (const reading of lengthReadings(counted)) {
    for (const count of bare) {
      if (!holds(times(count, reading.product), q)) continue
      // Said back as a count times a length only for a count the words gave as it stands.
      const given = isPoint(count) && counts.some((c) => isPoint(c) && near(c.low, count.low))
      const split =
        reading.one && given && isPoint(reading.one.inUnit)
          ? { count: count.low, length: reading.one.inUnit.low, unit }
          : null
      return { split }
    }
  }
  return refuse(
    'want.quantity_unaccounted',
    `Your person's words name ${counts.length === 0 ? 'no count and ' : `${said} and `}a length of time, ${first.words}, and quantity ${q} of ${quotedText(item)} doesn't account for them.`,
    example,
  )
}

/**
 * Why a quantity of a thing sold by the piece doesn't account for the words, or null when it
 * does. Lengths of time describe such a thing or say how long it's wanted, and count nothing.
 */
function pieceProblem(read: AskedNumbers, q: number): { problem: WantWordsProblem } | null {
  // A total in a unit of time is a count here, as in "5 meeting minutes".
  const counts = [...read.counts, ...read.totals.map((t) => point(t.amount))]
  if (counts.length === 0 || counts.length > COUNTS_TRIED) return null
  if (productsOf(counts).some((p) => holds(p, q))) return null
  if (q === 1 && read.articleLed) return null
  return {
    problem: {
      code: 'want.quantity_unaccounted',
      detail: `Your person's words name ${counts.map(spanWords).join(' and ')}, and quantity ${q} is none of them. State the count outright in asked_in_words, such as one translation of a 12-page contract, and give that count as quantity, or ask your person how many they want. ${NOTHING_SENT}`,
    },
  }
}

/** The one count the words give as it stands, or null when they give none or more. */
const one = (counts: Span[]): number | null =>
  counts.length === 1 && isPoint(counts[0] as Span) ? (counts[0] as Span).low : null

/**
 * What `what` counts without its unit of time, "H100" for "H100 hour", "hourly H100" and "H100 per
 * hour", or '' when it names nothing else.
 */
function thingOf(what: string): string {
  return what
    .replace(UNIT_AS_RATE, '')
    .replace(/\b(?:hourly|daily|weekly|monthly|yearly)\b/gi, '')
    .replace(UNIT_AT_END, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const numberWords = (n: number) => (Number.isInteger(n) ? String(n) : String(+n.toFixed(4)))

const plainUnit = (unit: TimeUnit, n: number) => `${unit}${near(n, 1) ? '' : 's'}`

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
const countOf = (n: number, what: string) =>
  plainPlural(n, what) ?? `${numberWords(n)} × ${quotedText(what)}`

/**
 * How the agent read the want, in one plain line for its person, such as "8 H100s × 24 hours = 192
 * H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400." The split shows only when the words
 * gave a count and a length of time, and the thing counted is `what` without its unit, said only
 * where plain words are safe. Otherwise the line says the units alone, such as "100 H100 hours".
 */
export function wantReading(want: Want, split: QuantitySplit | null): string {
  const total = countOf(want.quantity, want.what)
  const thing = thingOf(want.what)
  const counted = split && thing !== '' ? plainPlural(split.count, thing) : null
  const head =
    split && counted
      ? `${counted} × ${numberWords(split.length)} ${plainUnit(split.unit, split.length)} = ${total}`
      : total
  return `${head}, by ${momentWords(want.deliverBy, want.offsetMinutes)}, at most ${formatUsd(want.maxTotal)}.`
}

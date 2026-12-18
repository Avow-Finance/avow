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
 * person's sentence. It looks only for numbers, never for meaning. A count is a bare number. A
 * length of use is a number with a unit of time, such as "for 24 hours". Money, clock times,
 * dates, sizes, deadlines ("within 24 hours"), rates ("a day") and the numbers in a model's name
 * are set aside first. The quantity then has to be a count from the words, or 1 when they give
 * none, times a length in the unit `what` names. Several counts may multiply, and so may several
 * lengths ("2 hours a day for 5 days"). Words with no number pass. So do words whose count or
 * length of use is a range ("8 to 10 H100s", "for 2 to 3 days") and words with more numbers than
 * it tries, once `what` names a unit of time for any length of use in them.
 *
 * It is a heuristic, and it errs both ways. The reading line is what lets the person catch what
 * it lets through, and a refusal costs the agent one more call with the words said plainly.
 *
 * It refuses these wants even when they were read right:
 * - A count it can't read beside a length of use, such as "a dozen H100s for 24 hours", a number
 *   word of a thousand or more, or a plural with no number ("H100s for 24 hours" meant as
 *   several). It then takes the count for 1.
 * - A number that describes the thing and isn't a count, when no real count stands beside it,
 *   such as "an H100 on port 8080 for 24 hours", or a model's number after a name it doesn't know
 *   that `what` doesn't hold either.
 * - A thing sold by the piece asked for "for" a length, or with a length before a word for a
 *   booked stretch of time, such as "a consultant for 30 minutes" bought as 1 "consulting call"
 *   or "a 2-hour run" bought as 1 "training run", since `what` then names no unit of time.
 * - A `what` whose unit of time isn't its last word, such as "hourly H100" or "H100 hour, on
 *   demand", which reads as naming none.
 * - A length in months or years, or "overnight", against a `what` in another unit, since neither
 *   is a fixed number of hours. The refusal asks for the length in hours or days.
 *
 * It passes these misreadings:
 * - A length that describes the thing ("a 30 minute call", "files of 45 minutes") when `what`
 *   names no unit of time, so "8 H100s on a 24-hour schedule" as 8 of "H100" goes through. The
 *   guidance tells the model to name the unit, and then the same words are checked.
 * - A count for no length at all, such as "8 H100s by Friday" as 8 of "H100 hour", where the
 *   words give nothing to hold the quantity to.
 * - A quantity that happens to be another product of the numbers in the words, and any quantity
 *   beside a range.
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
  week: 'week',
  wk: 'week',
  fortnight: 'fortnight',
  month: 'month',
  year: 'year',
  yr: 'year',
}

const UNIT_WORDS =
  'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|fortnights?|months?|years?|yrs?'

/** The unit of time `what` sells by, at its end, such as the "hour" in "H100 hour". */
const UNIT_AT_END = new RegExp(`(?:^|[\\s-])(${UNIT_WORDS})$`, 'i')

const unitNamed = (unit: string): TimeUnit | null =>
  UNIT_NAMES[unit.toLowerCase().replace(/s$/, '')] ?? null

/** The unit of time what a want asks for is sold by, such as hour for "H100 hour". */
export function timeUnitOf(what: string): TimeUnit | null {
  const m = UNIT_AT_END.exec(what.trim())
  return m ? unitNamed(m[1] as string) : null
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
 * and 120. Words that don't make one number, such as "eight twenty", stay two numbers.
 */
function numberWordsAsDigits(text: string): string {
  return text.replace(NUMBER_WORDS, (run) => {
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
  'a an and as at by each for from in no not of on or over per plus the then to under until till with within before after x max total starting delivered please'.split(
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

/** Words just after a length of time that make it a deadline. */
const DEADLINE_AFTER =
  /^\s*(?:from\s+now|later|ahead|away|out|ago|before|notice|turnaround|deadline|delivery|shipping|lead\s+time|sla|response)\b/i

/** What stands just before "a day" when it's a rate, as in "2 hours a day" or "$5 a day". */
const RATE_BEFORE = new RegExp(`(?:§|\\d|\\btimes|\\bonce|\\btwice|\\b${UNIT})\\s*$`, 'i')

/** "for", with the words that may stand between it and a length of use, and no article. */
const FOR_BEFORE =
  /\bfor\s+(?:(?:about|around|roughly|approximately|nearly|almost|exactly|just|only|up\s+to|at\s+least|a\s+total\s+of)\s+)*$/i

/** Words for a booked stretch of time, which a length before one is the length of. */
const STRETCH_WORDS = new Set(
  'rental rentals run runs lease booking reservation period stint burst stretch term usage allocation'.split(
    ' ',
  ),
)

/** A unit of time written whole and in the singular, as it is before a thing: "30 minute call". */
const WHOLE_UNIT = /^(?:second|minute|hour|day|week|fortnight|month|year)$/i

/** A length of time, with "half a day", "an hour", "1.5 days" and "24-hour" read as written. */
const LENGTH = new RegExp(
  `(?<![\\w.])(half\\s+an?|an?|${NUMERAL})(\\s*-\\s*|\\s*)(${UNIT})\\b`,
  'gi',
)

/** Two numbers written as a range, such as "2 to 3" and "8-10". */
const RANGE = new RegExp(`(?<![\\w.])(${NUMERAL})\\s*(?:-|–|to)\\s*(${NUMERAL})(?![\\w.])`, 'gi')

/** A length of time a request names. */
export interface AskedLength {
  /** The number as written, such as 5 for "5 days". */
  amount: number
  unit: TimeUnit
  /** The length in minutes, or null in a unit that is no fixed number of them. */
  minutes: number | null
  /** The words the request wrote it in, such as "24 hours". */
  words: string
  /**
   * `use` for a length of use, such as "for 24 hours" and "a 24-hour rental". `about` for one that
   * may only describe a thing: written with a hyphen or with its unit in the singular before the
   * thing ("30-minute call", "30 minute call"), or after a plural and "of" ("files of 45
   * minutes"). One that describes counts as a length of use only when `what` names a unit of
   * time.
   */
  kind: 'use' | 'about'
}

/** The counts and the lengths of time that a request's words name. */
export interface AskedNumbers {
  counts: number[]
  lengths: AskedLength[]
  /**
   * Whether a count or a length of use is a range, such as "8 to 10 H100s" and "for 2 to 3 days",
   * which no one quantity can be held to. A length that is one is in `lengths` at its low end.
   */
  range: boolean
}

/** Reads the counts and the lengths of time out of a person's request, as the comment above says. */
export function askedNumbers(words: string, what = ''): AskedNumbers {
  let text = ` ${words} `
    .replace(/×/g, ' x ')
    // "50,000" is one number, "2x8" is two, and "8xH100" is 8 of them.
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*x\s*(?=\d)/gi, '$1 ')
    .replace(/(?<![\w.])(\d+(?:\.\d+)?)\s*x\s*(?=[a-z])/gi, '$1 ')
  text = withoutModelNumbers(numberWordsAsDigits(text), what)
  for (const pattern of SET_ASIDE) text = text.replace(pattern, ASIDE)
  text = sizesAsNumbers(text, what)
  const lengths: AskedLength[] = []
  let range = false
  // A range is one only as a count of things or a length of use. After "within", "in", "by" or
  // "on" it's a deadline or a date, and running down, or with no thing after it, it's a label,
  // such as "9-5 support" and "nodes 1-4". Those count nothing.
  text = text.replace(RANGE, (match, low: string, high: string, at: number, whole: string) => {
    const before = whole.slice(Math.max(0, at - 24), at)
    const after = whole.slice(at + match.length)
    if (DEADLINE_BEFORE.test(before) || Number(low) >= Number(high)) return ASIDE
    const unit = new RegExp(`^\\s*-?\\s*(${UNIT})\\b`, 'i').exec(after)?.[1]
    const named = unit === undefined ? null : unitNamed(unit)
    if (named !== null) {
      const minutes = MINUTES[named]
      lengths.push({
        amount: Number(low),
        unit: named,
        minutes: minutes === null ? null : Number(low) * minutes,
        words: `${match.trim()} ${unit}`,
        kind: 'use',
      })
      range = true
    } else if (thingAfter(after)) range = true
    return ASIDE
  })
  text = text.replace(
    LENGTH,
    (match, amount: string, joint: string, unit: string, at: number, whole: string) => {
      const named = unitNamed(unit)
      const article = /^an?$/i.test(amount)
      // A bare "h" is a unit only in lower case after a number, so "a h" and the H in "4 H 100
      // cards" are none.
      if (named === null || (/^h$/i.test(unit) && !(unit === 'h' && /^\d/.test(amount)))) {
        return match
      }
      const before = whole.slice(Math.max(0, at - 32), at)
      const after = whole.slice(at + match.length)
      if (DEADLINE_BEFORE.test(before) || DEADLINE_AFTER.test(after)) return ASIDE
      if (article && RATE_BEFORE.test(before)) return ASIDE
      const n = /^half/i.test(amount) ? 0.5 : article ? 1 : Number(amount)
      const next = wordAfter(after)
      // "24-hour" and "24 hour" stand before the thing they describe, unless "for" leads them or
      // the thing is a stretch of time, as in "for 24 hour" and "a 24 hour rental".
      const beforeThing =
        (joint.includes('-') || (!article && n !== 1 && WHOLE_UNIT.test(unit))) &&
        !FOR_BEFORE.test(before) &&
        next !== null &&
        !FUNCTION_WORDS.has(next) &&
        !STRETCH_WORDS.has(next)
      const describes = beforeThing || /\b[a-z]+s\s+of\s+$/i.test(before)
      const minutes = MINUTES[named]
      lengths.push({
        amount: n,
        unit: named,
        minutes: minutes === null ? null : n * minutes,
        words: match.trim(),
        kind: describes ? 'about' : 'use',
      })
      return ASIDE
    },
  )
  // "Overnight" is a length of use of no fixed length, unless it says how soon something comes.
  text = text.replace(/\bovernight\b/gi, (match, at: number, whole: string) => {
    if (DEADLINE_AFTER.test(whole.slice(at + match.length))) return ASIDE
    lengths.push({ amount: 1, unit: 'night', minutes: null, words: 'overnight', kind: 'use' })
    return ASIDE
  })
  const counts: number[] = []
  for (const m of text.matchAll(/(?<![\w.#])(\d+(?:\.\d+)?)(?![\w%]|\.\d)/g)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) counts.push(n)
  }
  return { counts, lengths, range }
}

/** The most counts and lengths whose products the check tries, so long words can't make it slow. */
const COUNTS_TRIED = 8
const LENGTHS_TRIED = 4

/** Every product of a non-empty set of `counts`. */
function productsOf(counts: number[]): number[] {
  const out = new Set<number>()
  for (let mask = 1; mask < 1 << counts.length; mask++) {
    let p = 1
    for (let i = 0; i < counts.length; i++) if (mask & (1 << i)) p *= counts[i] as number
    out.add(p)
  }
  return [...out]
}

/** A length of time with how many of the unit `what` names it is. */
interface CountedLength {
  /** The number as written, such as 5 for "5 days". */
  amount: number
  /** The length in the unit `what` names, such as 120 for "5 days" against an hour. */
  inUnit: number
}

/**
 * How many of `unit` a length is, or null when no fixed rule says, as for a month against an
 * hour. A length in the same unit counts as written.
 */
function lengthIn(length: AskedLength, unit: TimeUnit): number | null {
  if (length.unit === unit) return length.amount
  const one = MINUTES[unit]
  return length.minutes === null || one === null ? null : length.minutes / one
}

/** One way some lengths multiply, and the length itself when it's one length alone. */
interface LengthReading {
  product: number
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
  const pick = (i: number, product: number, taken: CountedLength[], asLength: boolean) => {
    const l = lengths[i]
    if (l === undefined) {
      if (asLength) out.push({ product, one: taken.length === 1 ? (taken[0] ?? null) : null })
      return
    }
    pick(i + 1, product, taken, asLength)
    pick(i + 1, product * l.inUnit, [...taken, l], true)
    pick(i + 1, product * l.amount, [...taken, l], asLength)
  }
  pick(0, 1, [], false)
  return out.sort((a, b) => Number(b.one !== null) - Number(a.one !== null))
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))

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

const RESTATE =
  "Read your person's words again, then call want with quantity in the seller's unit and asked_in_words saying what they asked, or ask your person if you can't tell. Nothing was booked or sent."

/**
 * Whether `want`'s quantity accounts for the counts and the lengths of time in `words`, and how
 * it splits when the quantity is one count the words gave times one length. A length of use needs
 * `what` to name a unit of time, which is checked before anything lets the words pass, and the
 * quantity to be a count from the words, or 1 when they give none, times that length in that
 * unit. Counts alone need the quantity to be one of them or a product of some.
 */
export function readAskedQuantity(
  want: Pick<Want, 'what' | 'quantity'>,
  words: string,
): { split: QuantitySplit | null } | { problem: WantWordsProblem } {
  const { counts, lengths: all, range } = askedNumbers(words, want.what)
  const q = want.quantity
  const unit = timeUnitOf(want.what)
  // A length that only describes the thing is a length of use once `what` sells by time.
  const lengths = unit === null ? all.filter((l) => l.kind === 'use') : all
  const said = counts.map(numberWords).join(' and ')
  const first = lengths[0]
  if (unit === null && first !== undefined) {
    const count = counts.length === 1 && lengths.length === 1 && !range ? (counts[0] ?? null) : null
    const example =
      count === null || first.minutes === null
        ? 'such as 8 H100s for 24 hours as quantity 192 of "H100 hour"'
        : `${numberWords(count)} for ${first.words} is quantity ${numberWords((count * first.minutes) / 60)} of ${quotedText(`${want.what} hour`)}`
    return {
      problem: {
        code: 'want.unit_missing',
        detail: `Your person's words name a length of time, ${first.words}, and what names no unit of time, so this would book ${q} of something for no length of time. Sellers sell compute by the hour, so name the unit in what and give quantity in that unit, ${example}. ${RESTATE}`,
      },
    }
  }
  if (range || counts.length > COUNTS_TRIED || lengths.length > LENGTHS_TRIED) {
    return { split: null }
  }
  if (unit === null || first === undefined) {
    if (counts.length === 0 || productsOf(counts).some((p) => near(p, q))) return { split: null }
    return {
      problem: {
        code: 'want.quantity_unaccounted',
        detail: `Your person's words name ${said}, and quantity ${q} is none of them. ${RESTATE}`,
      },
    }
  }
  const counted: CountedLength[] = []
  for (const l of lengths) {
    const inUnit = lengthIn(l, unit)
    if (inUnit === null) {
      return {
        problem: {
          code: 'want.length_unclear',
          detail: `Your person's words name a length of time, ${l.words}, which is no fixed number of ${unit}s, so quantity ${q} of ${quotedText(want.what)} can't be checked against it. Ask your person how long they mean in hours or days if you can't tell, then call want with asked_in_words saying the length that way and quantity counted from it. Nothing was booked or sent.`,
        },
      }
    }
    counted.push({ amount: l.amount, inUnit })
  }
  // With no count in the words, the count is 1.
  const products = counts.length === 0 ? [1] : productsOf(counts)
  for (const reading of lengthReadings(counted)) {
    for (const count of products) {
      if (!near(count * reading.product, q)) continue
      // Said back as a count times a length only for a count the words gave as it stands.
      const split =
        reading.one && counts.includes(count) ? { count, length: reading.one.inUnit, unit } : null
      return { split }
    }
  }
  const length = (counted[0] as CountedLength).inUnit
  const one = counts[0]
  const expected =
    lengths.length > 1 || counts.length > 1
      ? ''
      : one === undefined
        ? ` ${first.words} with no count is ${countOf(length, want.what)}, so when your person wants more than one, say how many in asked_in_words.`
        : ` ${said} for ${first.words} is ${said} × ${numberWords(length)} ${plainUnit(unit, length)} = ${countOf(one * length, want.what)}.`
  return {
    problem: {
      code: 'want.quantity_unaccounted',
      detail: `Your person's words name ${counts.length === 0 ? 'no count and ' : `${said} and `}a length of time, ${first.words}, and quantity ${q} doesn't account for them, since quantity counts the seller's unit, ${quotedText(want.what)}.${expected} ${RESTATE}`,
    },
  }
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
  const thing = want.what.replace(UNIT_AT_END, '').trim()
  const counted = split && thing !== '' ? plainPlural(split.count, thing) : null
  const head =
    split && counted
      ? `${counted} × ${numberWords(split.length)} ${plainUnit(split.unit, split.length)} = ${total}`
      : total
  return `${head}, by ${momentWords(want.deliverBy, want.offsetMinutes)}, at most ${formatUsd(want.maxTotal)}.`
}

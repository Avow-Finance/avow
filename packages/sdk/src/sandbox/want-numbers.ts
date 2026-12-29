import { quotedText, shownText } from '@avow-finance/spec'

/**
 * Reading the numbers out of a person's request: counts of things, lengths of time, totals stated
 * in a seller's unit, sizes and the names a number belongs to, with the words for a count of a
 * thing. It reads numbers and never meaning, and `want-quantity.ts` holds a want's quantity to
 * what it reads.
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
export const MINUTES: Record<TimeUnit, number | null> = {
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

export const UNIT_WORDS =
  'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|fortnights?|months?|years?|yrs?'

/** A unit of time at the end of a thing's name, or just before a comma, a bracket or a dash in it. */
export const UNIT_AT_END = new RegExp(`(?:^|[\\s-])(${UNIT_WORDS})(?=\\s*(?:$|[,(–—]|-\\s))`, 'i')

/**
 * A unit of time right after the thing and before a word for what the seller sells by it, as in
 * "H100 day pass, billed hourly", where the pass is a day's.
 */
const UNIT_BEFORE_PASS = new RegExp(
  `(?:^|[\\s-])(${UNIT_WORDS})[\\s-]+(?:pass|passes|rental|block|slot|reservation|lease|ticket|bundle|package)(?=\\s*(?:$|[,(–—]|-\\s))`,
  'i',
)

/** A rate in a thing's name, such as "per hour" and "/day". */
export const UNIT_AS_RATE = new RegExp(`(?:\\bper|\\/)\\s*(${UNIT_WORDS})\\b`, 'i')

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

export const unitNamed = (unit: string): TimeUnit | null =>
  UNIT_NAMES[unit.toLowerCase().replace(/s$/, '')] ?? null

/**
 * The unit of time a thing is sold by, read from its name: hour for "H100 hour", "H100 hour (on
 * demand)", "H100 per hour" and "hourly H100". A length that describes the thing names none, so
 * "Call of 30 minutes" and "Translation, next day" are sold by the piece.
 */
export function timeUnitOf(what: string): TimeUnit | null {
  const name = what.trim()
  // The unit right after the thing comes first, so "H100 hour (billed per minute)" is an hour and
  // "H100 day pass, billed hourly" a day.
  const end = endUnitOf(name, UNIT_AT_END) ?? passUnitOf(name)
  if (end !== null) return end
  const per = UNIT_AS_RATE.exec(name)?.[1]
  if (per !== undefined) return unitNamed(per)
  const rate = /\b(hourly|daily|weekly|monthly|yearly)\b/i.exec(name)?.[1]
  return rate === undefined ? null : (RATE_WORDS[rate.toLowerCase()] ?? null)
}

/** The unit of time `at` finds right after the thing in its name, or null. */
function endUnitOf(name: string, at: RegExp): TimeUnit | null {
  const end = at.exec(name)
  if (!end) return null
  const unit = end[1] as string
  const before = name.slice(0, end.index + 1)
  if (NOT_SOLD_BY.test(before)) return null
  // "30 minutes" and "1 hour" are a length, and the 4090 in "RTX 4090 hour" is a model's number.
  const n = NUMBER_BEFORE.exec(before)?.[1]
  if (n !== undefined && (/s$/i.test(unit) || Number(n) === 1)) return null
  return unitNamed(unit)
}

/**
 * The unit of time of a pass, a rental or a slot right after the thing, or null. One with a number
 * before it, as in "30 minute slot", is a length the piece lasts.
 */
function passUnitOf(name: string): TimeUnit | null {
  const pass = UNIT_BEFORE_PASS.exec(name)
  if (!pass) return null
  const before = name.slice(0, pass.index + 1)
  if (NOT_SOLD_BY.test(before) || NUMBER_BEFORE.test(before)) return null
  return unitNamed(pass[1] as string)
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
function numberWordsAsDigits(text: string, what: string): string {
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
        next = {
          value: joins && cur ? cur.value * 100 : 100,
          tens: false,
          ones: false,
        }
        if (!joins && cur) out.push(cur.value)
      } else if (tens !== undefined) {
        const joins = cur !== null && !cur.tens && !cur.ones
        next = {
          value: (joins && cur ? cur.value : 0) + tens,
          tens: true,
          ones: false,
        }
        if (!joins && cur) out.push(cur.value)
      } else {
        const n = ones as number
        // "twenty four" is one number, "one hundred twelve" too, and "twenty twelve" is two.
        const joins = cur !== null && !cur.ones && !(cur.tens && n > 9)
        next = {
          value: (joins && cur ? cur.value : 0) + n,
          tens: true,
          ones: true,
        }
        if (!joins && cur) out.push(cur.value)
      }
      cur = next
    }
    if (cur) out.push(cur.value)
    return out.join(' ')
  })
  // "2 dozen" is 24, "a couple of days" is 2 days, "a pair of H100s" is 2 H100s, and "2 and a half days" and "a day and a
  // half" are 2.5 days and 1.5 days.
  return digits
    .replace(/\bhalf\s+a\s+dozen\b/gi, '6')
    .replace(/(?:(?<![\w.])(\d+(?:\.\d+)?)|\ban?)\s+dozen\b/gi, (_, n: string | undefined) =>
      String((n === undefined ? 1 : Number(n)) * 12),
    )
    .replace(/\b(?:a\s+)?couple\s+(?:of\s+)?/gi, '2 ')
    .replace(/\ba\s+pair\s+of\s+(?=([a-z][\w-]*(?:\s+[a-z][\w-]*){0,2}))/gi, (_, words: string) =>
      onePair(words, what, TIMED.test(digits)) ? '1 pair of ' : '2 ',
    )
    .replace(/(?<![\w.])(\d+)\s+and\s+a\s+half\b/gi, '$1.5')
    .replace(new RegExp(`\\ban?\\s+(${UNIT_WORDS})\\s+and\\s+a\\s+half\\b`, 'gi'), '1.5 $1s')
}

/** Things one of which is a pair, so "a pair of headphones" is one pair and never two. */
const PAIR_NOUNS = new Set(
  'headphones earphones earbuds shoes sneakers trainers boots sandals slippers socks gloves mittens scissors shears pliers tongs tweezers trousers pants jeans shorts leggings tights glasses spectacles goggles sunglasses binoculars earrings skis skates chopsticks'.split(
    ' ',
  ),
)

/** A length of time anywhere in the words. */
const TIMED = new RegExp(`\\b(?:${UNIT_WORDS})\\b|\\d\\s*[hd]\\b`, 'i')

/**
 * Whether "a pair of" before the next few words names one thing: they hold a noun that comes as a
 * pair, as in "a pair of running shoes", or `what` names the pair, or names the noun as written in
 * words with no length of time, since "a pair of GPUs for 24 hours" is two GPUs whatever `what`
 * says. Words with a digit in them name a model, as in "a pair of H100s", which is two of them.
 */
function onePair(next: string, what: string, timed: boolean): boolean {
  const words: string[] = []
  for (const word of next.toLowerCase().split(/\s+/)) {
    if (FUNCTION_WORDS.has(word)) break
    words.push(word)
  }
  if (words.length === 0 || words.some((word) => /\d/.test(word))) return false
  const w = what.trim().toLowerCase()
  const noun = w.split(/\s+/).pop() ?? ''
  return (
    words.some((word) => PAIR_NOUNS.has(word) || (!timed && word === noun)) || /\bpairs?\b/.test(w)
  )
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

const SIZES: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
}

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

export const point = (n: number): Span => ({ low: n, high: n })
export const times = (a: Span, b: Span): Span => ({
  low: a.low * b.low,
  high: a.high * b.high,
})
export const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))
export const holds = (s: Span, q: number) =>
  (q > s.low && q < s.high) || near(q, s.low) || near(q, s.high)
export const isPoint = (s: Span) => near(s.low, s.high)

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

/** A count of things, with the word after it, which says what it counts. */
export interface AskedCount extends Span {
  /** The word right after the count, in lower case, such as "h100s" in "8 H100s", or null. */
  next: string | null
  /**
   * Whether the number measures a thing rather than counting it: written with k or M, as in "1M
   * tokens", or followed by a word for a measure, as in "12 pages" and "5,000 rows".
   */
  measure: boolean
}

/** Words a measure is written in, which say how big a thing is and never how many there are. */
const MEASURE_WORDS = new Set(
  'token tokens word words page pages line lines row rows character characters char chars'.split(
    ' ',
  ),
)

/** The numbers the words write with k, M, thousand or million, as they read once scaled. */
function scaledIn(text: string): Set<number> {
  const out = new Set<number>()
  for (const m of text.matchAll(SIZED)) {
    out.add(Number(m[1]) * (m[2] === 'M' ? 1e6 : 1e3))
  }
  for (const m of text.matchAll(
    new RegExp(`(?:(?<![\\w.])(${NUMERAL}|an?)\\s+)?\\b(thousand|million|billion)s?\\b`, 'gi'),
  )) {
    const n = m[1] === undefined || /^an?$/i.test(m[1]) ? 1 : Number(m[1])
    out.add(n * (SIZES[(m[2] as string).toLowerCase()] ?? 1))
  }
  return out
}

/** The numbers a request's words name, each read as one kind of thing. */
export interface AskedNumbers {
  /** Counts of things, a range among them as its two ends. */
  counts: AskedCount[]
  lengths: AskedLength[]
  totals: AskedTotal[]
  /**
   * Whether a determiner such as "a", "my" or "the" leads the thing, standing before any number,
   * right before no number that counts and right before a word that names what `what` names, so
   * "a translation of my 12-page contract" against `translation` is led by "a", and "review my 3
   * PRs" and "My boss wants 5 logos" by none.
   */
  articleLed: boolean
  /**
   * Whether the words say there is one thing when they give no count: "a", "an" or "single" stands
   * in them, or `what`'s thing in the singular, and no plural or word such as "both", "several",
   * "some" or "a node of" says there may be more. Only a thing sold by time reads it.
   */
  oneImplied: boolean
  /**
   * Whether a count of containers holds a count of things, as in "2 nodes of 8 H100s" and "a pair
   * of nodes with 8 H100s each", so the things are the two counts multiplied.
   */
  nested: boolean
}

/** A count of containers, then a count of things in each. */
const NESTED =
  /(?<![\w.])\d+(?:\.\d+)?\s+(?:nodes?|servers?|machines?|boxes|racks?|clusters?|instances?|pods?|vms?)\s+(?:of|with|each\s+with|holding|carrying)\s+\d/i

/** A unit of size a thing may be sold by, such as the GB in "GB month". */
export type SizeUnit = 'kb' | 'mb' | 'gb' | 'tb' | 'pb' | 'kib' | 'mib' | 'gib' | 'tib'

/** How many bytes one of each unit of size is. */
const BYTES: Record<SizeUnit, number> = {
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  pb: 1e15,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
}

const SIZE_WORDS = 'kib|mib|gib|tib|kb|mb|gb|tb|pb'

/** The unit of size a thing's name says it's sold by, such as gb for "GB month", or null. */
export function sizeUnitOf(name: string): SizeUnit | null {
  const m = new RegExp(`(?:^|[^a-z])(${SIZE_WORDS})(?![a-z])`, 'i').exec(name)
  return m ? ((m[1] as string).toLowerCase() as SizeUnit) : null
}

/** A size such as "500 GB" or "10TB", which counts a thing sold by a unit of size. */
const SIZE = new RegExp(`(?<![\\w.])(\\d+(?:\\.\\d+)?)\\s?(${SIZE_WORDS})\\b`, 'gi')

/** Words that say there may be more than one thing, with no count. */
const MANY_WORDS =
  /\b(?:both|several|few|some|many|multiple|various|nodes?|clusters?|racks?|handful|bunch|lots?|dozens|hundreds|thousands|pairs|fleet|batch)\b/i

/**
 * Two lengths joined by "and", a comma or nothing, such as "1 day and 12 hours", "2 days, 6 hours",
 * "3 hours 30 minutes" and "1h30m", unless a rate, a deadline or a limit follows the second, as in
 * "2 days, 6 hours a day", "a day, 48 hours notice" and "2 days, 1 hour minimum".
 */
const JOINED = new RegExp(
  `(?<![\\w.])(an?|\\d+(?:\\.\\d+)?)\\s*(${UNIT_WORDS}|h)(?:\\s+and\\s+|\\s*,\\s*|\\s*)(an?|\\d+(?:\\.\\d+)?)\\s*(${UNIT_WORDS}|m)\\b(?!\\s+(?:a|an|per|each|every)\\b)(?![\\s-]*(?:notice|turnaround|deadline|delivery|shipping|lead\\s+time|sla|response|from\\s+now|later|ahead|away|out|ago|before|minimum|min|maximum|max|of\\s+setup|setup)\\b)`,
  'gi',
)

/**
 * Two joined lengths written as one, in the smaller unit, so "1 day and 12 hours" reads as 36
 * hours. Lengths in a month, a year or a night, which are no fixed length, stay as written, and
 * so do two lengths in the same unit.
 */
function joinedLengths(text: string): string {
  return text.replace(JOINED, (match, a: string, ua: string, b: string, ub: string) => {
    // "1h30m" writes an hour as h and a minute as m.
    const unitOf = (u: string) => (u.toLowerCase() === 'm' ? 'minute' : unitNamed(u))
    const first = unitOf(ua)
    const second = unitOf(ub)
    const big = first === null ? null : MINUTES[first]
    const small = second === null ? null : MINUTES[second]
    if (big === null || small === null || big <= small || second === null) return match
    const n = (x: string) => (/^an?$/i.test(x) ? 1 : Number(x))
    return `${numberWords((n(a) * big) / small + n(b))} ${second}s`
  })
}

/**
 * Reads the counts, lengths of time and stated totals out of a person's request. A size in
 * `sizeUnit`'s family, such as "10 TB" where a thing is sold by the GB month, is a count in that
 * unit, and any other size is set aside.
 */
export function askedNumbers(
  words: string,
  what = '',
  sizeUnit: SizeUnit | null = null,
): AskedNumbers {
  let text = ` ${words} `
    .replace(/×/g, ' x ')
    // "50,000" is one number, "2x8" is two, and "8xH100" is 8 of them.
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*x\s*(?=\d)/gi, '$1 ')
    .replace(/(?<![\w.])(\d+(?:\.\d+)?)\s*x\s*(?=[a-z])/gi, '$1 ')
  text = joinedLengths(numberWordsAsDigits(text, what))
  // Whether the words say there may be more than one thing, before any count is read.
  const many = MANY_WORDS.test(text)
  const nested = NESTED.test(text)
  const articleLed = determinerLeads(text, what)
  text = withoutModelNumbers(text, what)
  const scaled = scaledIn(text)
  const measured = (n: number, next: string | null) =>
    scaled.has(n) || (next !== null && MEASURE_WORDS.has(next))
  if (sizeUnit !== null) {
    text = text.replace(SIZE, (_, n: string, unit: string) =>
      numberWords((Number(n) * BYTES[unit.toLowerCase() as SizeUnit]) / BYTES[sizeUnit]),
    )
  }
  for (const pattern of SET_ASIDE) text = text.replace(pattern, ASIDE)
  text = sizesAsNumbers(text, what)
  const lengths: AskedLength[] = []
  const totals: AskedTotal[] = []
  const counts: AskedCount[] = []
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
        lengths.push({
          amount: span,
          unit: named,
          words: match.trim(),
          kind: 'use',
        })
        return ASIDE
      }
      if (DEADLINE_BEFORE.test(before) || !thingAfter(after)) return ASIDE
      const next = wordAfter(after)
      counts.push({ ...span, next, measure: measured(span.high, next) })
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
    lengths.push({
      amount: point(1),
      unit: 'night',
      words: 'overnight',
      kind: 'use',
    })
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
    const next = wordAfter(text.slice((m.index as number) + m[0].length))
    if (Number.isFinite(n) && n > 0) counts.push({ ...point(n), next, measure: measured(n, next) })
  }
  return {
    counts,
    lengths,
    totals,
    articleLed,
    oneImplied: oneImplied(text, what, many),
    nested,
  }
}

const DETERMINER = /\b(?:an?|my|our|your|their|his|her|its|the|this|these|those|that)\b/gi

/**
 * A number right after a determiner that counts the thing, as the 3 in "my 3 PRs". One joined to a
 * word by a hyphen describes it, as in "a 3-day workshop" and "my 12-page contract", and so does a
 * date, a time or a length of time.
 */
const COUNT_AFTER_DETERMINER = new RegExp(
  `^\\s+\\d+(?:\\.\\d+)?(?![\\w.%:/-])(?!\\s*(?:${UNIT_WORDS})\\b)`,
  'i',
)

/** The word after a determiner, past any number joined to a word that describes it: "12-page". */
const LED_WORD = /^\s+(?:\d+(?:\.\d+)?-[a-z]+\s+)*([a-z][a-z-]*)/i

/** A word with a plural's or a verb's ending taken off, so "audits" and "audit" read as one. */
const stem = (word: string) => word.toLowerCase().replace(/(?:es|s|ing|ed)$/, '')

/** The words in a name, in lower case, with a hyphen splitting them as a space does. */
const partsOf = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((p) => p.length >= 2)

/** Whether two words are one word by their stems, or share their first five letters. */
const sameWord = (a: string, b: string) =>
  stem(a) === stem(b) || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5))

/**
 * Whether `word` names what `what` names, whole, by its stem or by a part of it joined by a hyphen,
 * as "translation" names `translation` and "fine-tuning" names `fine-tuning run`.
 */
function inWhat(word: string, what: string): boolean {
  const named = partsOf(what)
  return partsOf(word).some((w) => named.some((n) => sameWord(w, n)))
}

/**
 * Whether a determiner leads the thing, as "a" leads "translation" in "a translation of my 12-page
 * contract" against `translation`. One does when it stands before the first number, no number
 * that counts comes right after it, and the word after it names what `what` names. "my" in "review
 * my 3 PRs" leads the 3, and "My" in "My boss wants 5 logos" leads the boss, so those words count
 * the thing.
 */
function determinerLeads(text: string, what: string): boolean {
  const digit = text.search(/\d/)
  for (const m of text.matchAll(DETERMINER)) {
    const at = m.index as number
    if (digit !== -1 && at > digit) break
    const after = text.slice(at + m[0].length)
    if (COUNT_AFTER_DETERMINER.test(after)) continue
    const word = LED_WORD.exec(after)?.[1]
    if (word !== undefined && inWhat(word, what)) return true
  }
  return false
}

/**
 * Whether words that give no count say there is one thing, read from what's left once every
 * number and length was set aside. "An H100 for 24 hours" and "H100 for a day" say one. "H100s
 * for 24 hours", "GPUs for a 24-hour run", "both H100s" and "a node of H100s" don't.
 */
function oneImplied(text: string, what: string, many: boolean): boolean {
  if (many) return false
  const plain = text.toLowerCase()
  const thing = thingOf(what).toLowerCase()
  const at = thing === '' ? -1 : plain.indexOf(thing)
  if (at !== -1) {
    // "H100s" and "H100 GPUs" name more than one, and "H100 for a day" one.
    const after = plain.slice(at + thing.length)
    const next = wordAfter(after)
    return (
      !/^s\b/.test(after) && !(next !== null && !FUNCTION_WORDS.has(next) && /[^s]s$/.test(next))
    )
  }
  // Otherwise the thing is the last word that names something before the first length or number
  // set aside, as "GPUs" in "GPUs for a 24-hour run", and one needs it in the singular after "a".
  const named = (plain.split('§')[0] ?? '')
    .split(/[^\w-]+/)
    .filter((w) => w !== '' && !FUNCTION_WORDS.has(w))
  const last = named[named.length - 1]
  if (last !== undefined && /[^s]s$/.test(last)) return false
  return /\b(?:an?|single)\b/.test(plain)
}

/** A number as written, with no more than four places after the point. */
export const numberWords = (n: number) => (Number.isInteger(n) ? String(n) : String(+n.toFixed(4)))

/**
 * What `what` counts without its unit of time, "H100" for "H100 hour", "hourly H100" and "H100 per
 * hour", or '' when it names nothing else.
 */
export function thingOf(what: string): string {
  return what
    .replace(UNIT_AS_RATE, '')
    .replace(/\b(?:hourly|daily|weekly|monthly|yearly)\b/gi, '')
    .replace(UNIT_AT_END, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * `n` of `noun` with a plain "s" added, such as "192 H100 hours", or null when the noun would take
 * another ending, or already ends in one, so nothing guesses at an irregular plural. A unit of
 * size takes none, as in "500 GB".
 */
export function plainPlural(n: number, noun: string): string | null {
  if (n === 1 || sizeUnitOf(noun) === noun.toLowerCase())
    return `${numberWords(n)} ${shownText(noun)}`
  if (/(s|x|z|ch|sh|[^aeiou]y)$/i.test(noun) || !/[a-z0-9]$/i.test(noun)) return null
  return `${numberWords(n)} ${shownText(noun)}s`
}

/** `n` of what a want asks for, number included. */
export const countOf = (n: number, what: string) =>
  plainPlural(n, what) ?? `${numberWords(n)} × ${quotedText(what)}`

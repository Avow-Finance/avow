import { quotedText, type WantReason } from '@avow-finance/spec'
import type { Want } from './want.js'
import {
  type AskedCount,
  type AskedNumbers,
  askedNumbers,
  countOf,
  holds,
  isPoint,
  MINUTES,
  near,
  numberWords,
  point,
  type SizeUnit,
  type Span,
  sizeUnitOf,
  type TimeUnit,
  thingOf,
  times,
  timeUnitOf,
} from './want-numbers.js'
import type { MeantSeller, SellerFacts } from './want-seller.js'

/**
 * The check that holds a want's quantity to its person's own words before anything is ordered,
 * proposed in a setup or bargained for. A seller sells compute by the hour, so "8 H100s for 24
 * hours" is 192 H100 hours, and a want that asks for 8 of them would book a twenty-fourth of what
 * the person meant.
 *
 * The check reads the agent's one-line phrasing of the request with `want-numbers.ts`. It reads
 * numbers and never meaning, so it can't place every phrasing, and what it does with one it can't
 * place depends on what the thing is sold by.
 *
 * A thing sold by time fails closed. It is one when `what` names a unit of time ("H100 hour"), or
 * when the offer the want would book does and `what` names none ("H100" against "Test H100
 * hour"). Its quantity passes only when
 * - the words state it as a total in the seller's unit, such as "192 H100 hours",
 * - it is a count from the words times a length of time they give, where the count is 1 only
 *   when the words give none, state no total and say there is one thing ("an H100", "H100" in
 *   the singular), or
 * - the words hold no number at all.
 * A count with no length is refused, asking how long, and a length with no count and no word for
 * one thing is refused, asking how many ("H100s for 24 hours", "both H100s", "a node of H100s").
 * So is a quantity that is a count alone, a product of counts or a range of them when the words
 * name a length longer than one unit, and one outside the ends of a range. Everything else is
 * refused too, and the refusal says to state the total in the seller's unit. A size in the unit
 * of size the thing is sold by, such as "500 GB" for a GB month, is a count.
 *
 * A thing sold by the piece stays easy. Its quantity passes as a count from the words, as 1 when
 * a determiner leads the thing ("a translation of my 12-page contract") or every number in the
 * words is a measure, written with k or M or followed by tokens, words, pages, lines, rows or
 * characters ("1M tokens of embeddings" for an embedding job), and when the words hold no count.
 * "Transcribe 5 interviews" sent as 1 is refused, asking how many.
 * Lengths of time describe it or say how long it's wanted, and count nothing.
 *
 * So for a thing sold by time the check refuses a right reading whenever it can't read the
 * length, such as "all day", "for the weekend" and "for a quarter", or the count, such as "a few"
 * and "several", when the quantity is also a product of the counts in the words, when a total is
 * said per day or per run with no count ("8 GPU hours a day for 3 days" sent as 24), and for a
 * month, a year or "overnight" against another unit. Stating the total gets each through. A thing
 * whose name ends in a unit of time and is sold by the piece all the same reads as sold by time,
 * and is refused until the total is stated in that unit.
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
 * - 1 of a thing sold by the piece when a determiner leads a word `what` names and they meant
 *   more, as in "an interview transcription for 5 founders" sent as 1 interview transcription.
 */

/**
 * Why a want doesn't hold up against its person's words, said to the agent: its quantity doesn't
 * account for them, or the seller they name can't be settled on, as `want-seller.ts` says.
 */
export interface WantWordsProblem {
  code: Extract<
    WantReason,
    | 'want.unit_missing'
    | 'want.length_unclear'
    | 'want.quantity_unaccounted'
    | `want.seller_${string}`
  >
  detail: string
  /** The sellers the person's words could mean, for `want.seller_unclear`. */
  sellers?: SellerFacts[]
  /** The one seller a short name fits, which the person can say yes to. */
  meant?: MeantSeller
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
  // A year is twelve months, though neither is a fixed number of hours.
  if (from === 'year' && unit === 'month') return amount * 12
  if (from === 'month' && unit === 'year') return amount / 12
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
  /** The reason code, where every refusal carries one, so the next step for it can be read. */
  readonly reason: WantWordsProblem['code']

  constructor(problem: WantWordsProblem) {
    super(problem.detail)
    this.name = 'WantWordsRefused'
    this.problem = problem
    this.reason = problem.code
  }
}

/** What the offer with item `item` is sold by, or null when its name names no unit of time. */
export function soldByOf(item: string): SoldBy | null {
  const unit = timeUnitOf(item)
  return unit === null ? null : { unit, item }
}

const NOTHING_SENT = 'Nothing was booked or sent.'

const spanWords = (s: Span) =>
  isPoint(s) ? numberWords(s.low) : `${numberWords(s.low)} to ${numberWords(s.high)}`

/** The one count the words give as it stands, or null when they give none or more. */
const one = (counts: Span[]): number | null =>
  counts.length === 1 && isPoint(counts[0] as Span) ? (counts[0] as Span).low : null

/** A unit of size as people write it, GB and GiB. */
const sizeWords = (unit: SizeUnit) =>
  unit.length === 2 ? unit.toUpperCase() : `${unit[0]?.toUpperCase()}i${unit[2]?.toUpperCase()}`

/** Every number the words hold, which an example built apart from them leaves out. */
function numbersIn(read: AskedNumbers): Set<number> {
  const out = new Set<number>()
  for (const c of read.counts) out.add(c.low).add(c.high)
  for (const l of read.lengths) out.add(l.amount.low).add(l.amount.high)
  for (const t of read.totals) out.add(t.amount)
  return out
}

/** Counts and lengths an example built apart from the words takes from, in this order. */
const EXAMPLE_COUNTS = [2, 3, 4, 5, 6, 7]
const EXAMPLE_LENGTHS = [10, 6, 7, 9, 5, 11]

/** The first count from `EXAMPLE_COUNTS` that neither it nor its product with `length` is in `avoid`. */
const exampleCount = (avoid: Set<number>, length: number) =>
  EXAMPLE_COUNTS.find((c) => !avoid.has(c) && !avoid.has(c * length)) ?? 2

/**
 * Whether the word after a count names what `what` names, as "tokens" names a token, so 500k
 * tokens of a token is a count of it.
 */
function countsWhat(next: string | null, what: string): boolean {
  if (next === null) return false
  const stem = (w: string) =>
    w
      .toLowerCase()
      .replace(/(s|x|z|ch|sh)es$/, '$1')
      .replace(/([^s])s$/, '$1')
  const names = what
    .toLowerCase()
    .split(/[^\w]+/)
    .filter((w) => w.length > 1)
    .map(stem)
  return names.includes(stem(next))
}

/** How a thing sold by time is named in what's said back: its unit, `what` with it, a total and a count. */
export interface UnitWords {
  unit: TimeUnit
  /** `what` with the unit of time it's counted in, such as "H100 hour" for "H100" sold by the hour. */
  item: string
  /** A total in the seller's unit, such as "192 H100 hours" and "3000 GB months". */
  total: (n: number) => string
  /** A count of the thing, such as "8 H100s" and "500 GB". */
  pieces: (n: number) => string
  /** The unit of size it's sold by, whose sizes in the words count it, or null. */
  size: SizeUnit | null
}

/**
 * The words for a thing sold by time, by the unit `what` names or, for a `what` that names none,
 * the unit `sold` gives, or null for a thing sold by the piece. A size it's sold by names it, so
 * "storage" sold by the GB-month counts in GB months.
 */
export function unitWords(what: string, sold: SoldBy | null): UnitWords | null {
  const named = timeUnitOf(what)
  const unit = named ?? sold?.unit ?? null
  if (unit === null) return null
  const own = sizeUnitOf(what)
  const size = own ?? (sold ? sizeUnitOf(sold.item) : null)
  const sizeName = size === null ? null : sizeWords(size)
  const item =
    named !== null
      ? what
      : `${what}${sizeName !== null && own === null ? ` ${sizeName}` : ''} ${unit}`
  const thing = sizeName ?? thingOf(what)
  return {
    unit,
    item,
    total: (n) => countOf(n, thing === '' ? unit : `${thing} ${unit}`),
    pieces: (n) => countOf(n, thing === '' ? what : thing),
    size,
  }
}

/**
 * How a total the words state splits, or null unless they also give exactly one count and one
 * length that multiply to it, as "192 H100 hours (8 H100s for 24 hours)" does. The total alone
 * passed the quantity, so this only says it back and never decides what passes.
 */
function splitOfTotal(read: AskedNumbers, total: number, unit: TimeUnit): QuantitySplit | null {
  const [counted] = read.counts
  const count = one(read.counts)
  const [length] = read.lengths
  if (!counted || counted.measure || count === null) return null
  if (!length || read.lengths.length !== 1 || !isPoint(length.amount)) return null
  const inUnit = inUnitOf(length.amount.low, length.unit, unit)
  return inUnit !== null && near(count * inUnit, total) ? { count, length: inUnit, unit } : null
}

/**
 * Whether `want`'s quantity accounts for its person's `words`, and how it splits when the
 * quantity is one count the words gave times one length. The rules are this file's, above.
 */
export function readAskedQuantity(
  want: Pick<Want, 'what' | 'quantity'>,
  words: string,
  sold: SoldBy | null = null,
): { split: QuantitySplit | null } | { problem: WantWordsProblem } {
  const named = timeUnitOf(want.what)
  const sellerWords = unitWords(want.what, sold)
  // A size in the unit of size the thing is sold by counts it, as "500 GB" for a GB month.
  const read = askedNumbers(words, want.what, sellerWords?.size ?? null)
  const q = want.quantity
  if (sellerWords === null) return pieceProblem(read, want) ?? { split: null }
  const { unit, item, total, pieces } = sellerWords
  const units = (n: number) => `${numberWords(n)} ${unit}${near(n, 1) ? '' : 's'}`
  const avoid = numbersIn(read)
  // An example built from none of the words' numbers, for words whose numbers don't combine.
  const apart = (() => {
    const length = EXAMPLE_LENGTHS.find((l) => !avoid.has(l)) ?? 10
    const count = exampleCount(avoid, length)
    return `${total(count * length)} if they mean ${pieces(count)} for ${units(length)}`
  })()
  /** What the agent does next: ask how long, ask how many, or state the total. */
  type Next = 'how_long' | 'how_many' | 'state'
  const refuse = (
    code: WantWordsProblem['code'],
    why: string,
    example: string,
    next: Next = 'state',
  ) => {
    const state = `state the total in the seller's unit in asked_in_words, such as ${example}, and give that total as quantity`
    const after =
      next === 'how_long'
        ? `Ask your person how long they want it for, then ${state}.`
        : next === 'how_many'
          ? `Ask your person how many they want, then ${state}.`
          : `${state[0]?.toUpperCase()}${state.slice(1)}, or ask your person how long they want it for.`
    return {
      problem: {
        code: named === null ? ('want.unit_missing' as const) : code,
        detail: `${
          named === null && sold
            ? `The best fit, ${quotedText(sold.item)}, is sold by the ${unit}, and what names no unit of time, so name it in what, as ${quotedText(item)}, and count quantity in it. `
            : ''
        }${why} ${after} ${NOTHING_SENT}`,
      },
    }
  }
  if (read.counts.length + read.lengths.length + read.totals.length === 0) return { split: null }
  const stated: number[] = []
  for (const t of read.totals) {
    const inUnit = t.unit === null ? t.amount : inUnitOf(t.amount, t.unit, unit)
    if (inUnit === null) continue
    if (near(inUnit, q)) return { split: splitOfTotal(read, q, unit) }
    stated.push(inUnit)
  }
  // A total the words state in the seller's unit is no count of things, and the one to suggest.
  // Beside a length it may be a total per day or per run, so the person is the one to say.
  const statedExample =
    stated[0] === undefined
      ? null
      : `${total(stated[0])}${read.lengths.length > 0 ? ' if that is all they want' : ''}`
  const statedWhy = `Your person's words state ${read.totals.map((t) => t.words).join(' and ')}, and quantity ${q} isn't that total.`
  const counts = read.counts
  const said = counts.map(spanWords).join(' and ')
  // Counts of things in counts of containers say one count, their product.
  const only =
    read.nested && counts.every(isPoint) ? counts.reduce((p, c) => p * c.low, 1) : one(counts)
  const first = read.lengths[0]
  if (first === undefined) {
    if (counts.length === 0) {
      return refuse('want.quantity_unaccounted', statedWhy, statedExample ?? apart)
    }
    const length =
      EXAMPLE_LENGTHS.find((l) => !avoid.has(l) && (only === null || !avoid.has(only * l))) ?? 10
    return refuse(
      'want.quantity_unaccounted',
      `Your person's words name ${said} and no length of time this check can read, so quantity ${q} of ${quotedText(item)} can't be told from them.`,
      only === null
        ? apart
        : `${total(only * length)} if they mean ${pieces(only)} for ${units(length)}`,
      'how_long',
    )
  }
  // With a total stated and no count, the total is what the person counted, and no length of use
  // is taken to stand for it: "48 GPU hours over 3 days" is 48 and never 72.
  if (counts.length === 0 && statedExample !== null) {
    return refuse('want.quantity_unaccounted', statedWhy, statedExample)
  }
  if (counts.length > COUNTS_TRIED || read.lengths.length > LENGTHS_TRIED) {
    return refuse(
      'want.quantity_unaccounted',
      `Your person's words hold more numbers than this check reads against a quantity.`,
      apart,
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
          detail: `Your person's words name a length of time, ${l.words}, which is no fixed number of ${unit}s, so quantity ${q} of ${quotedText(item)} can't be checked against it. Ask your person how long they mean in ${unit}s, then state the total in the seller's unit in asked_in_words, such as ${apart}, and give that total as quantity. ${NOTHING_SENT}`,
        },
      }
    }
    counted.push({ amount: l.amount, inUnit: { low, high } })
  }
  const length =
    counted.length === 1 && isPoint((counted[0] as CountedLength).inUnit)
      ? (counted[0] as CountedLength).inUnit.low
      : null
  // With no count, the count is 1 only where the words say there is one thing.
  if (counts.length === 0 && !read.oneImplied) {
    const c = exampleCount(avoid, length ?? 1)
    return refuse(
      'want.quantity_unaccounted',
      `Your person's words name a length of time, ${first.words}, and don't say how many, so quantity ${q} of ${quotedText(item)} can't be told from them.`,
      length === null
        ? apart
        : `${total(c * length)} if they mean ${pieces(c)} for ${units(length)}`,
      'how_many',
    )
  }
  // Counts of things in counts of containers multiply, so "2 nodes of 8 H100s" is 16 and never 8.
  const bare =
    counts.length === 0
      ? [point(1)]
      : read.nested
        ? [counts.reduce<Span>((p, c) => times(p, c), point(1))]
        : productsOf(counts)
  // What the words come to when they give one count, or say one thing, and one length.
  const example =
    statedExample ??
    (length === null || (only === null && counts.length > 0)
      ? apart
      : `${total((only ?? 1) * length)} (${pieces(only ?? 1)} for ${units(length)})`)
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
function pieceProblem(
  read: AskedNumbers,
  want: Pick<Want, 'what' | 'quantity'>,
): { problem: WantWordsProblem } | null {
  const q = want.quantity
  // A total in a unit of time is a count here, as in "5 meeting minutes".
  const totals: AskedCount[] = read.totals.map((t) => ({
    ...point(t.amount),
    next: t.words.split(/\s+/)[1]?.toLowerCase() ?? null,
    measure: false,
  }))
  const counts = [...read.counts, ...totals]
  if (counts.length === 0 || counts.length > COUNTS_TRIED) return null
  if (productsOf(counts).some((p) => holds(p, q))) return null
  // One piece, when a determiner leads it or every number in the words measures it, as "1M
  // tokens" and "12 pages" do, unless the measure is what's own unit, as tokens are a token's.
  const measures = counts.every((c) => c.measure && !countsWhat(c.next, want.what))
  if (q === 1 && (read.articleLed || measures)) return null
  // A count that names what itself, as "500k tokens" names a token, is the example to give.
  const named = counts.filter((c) => isPoint(c) && countsWhat(c.next, want.what))
  const own = named.length === 1 ? (named[0] as AskedCount).low : null
  return {
    problem: {
      code: 'want.quantity_unaccounted',
      detail: `Your person's words name ${counts.map(spanWords).join(' and ')}, and quantity ${q} is none of them. Ask your person how many they want, or state the count outright in asked_in_words, such as ${countOf(own ?? 1, want.what)}, and give that count as quantity. ${NOTHING_SENT}`,
    },
  }
}

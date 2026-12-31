import {
  formatUsd,
  lengthOf,
  offerDeliveryAfter,
  offerQuote,
  quotedText,
  type ServiceOfferVersion,
  shownText,
} from '@avow-finance/spec'
import { testBusinessName } from './test-business-name.js'
import { momentWords } from './time-words.js'
import type { Want } from './want.js'
import { opensPrice } from './want-opening.js'
import { type WantWordsProblem, WantWordsRefused } from './want-quantity.js'

/**
 * How a want hears the seller its person named, as in "from Practice GPU Co". A seller's name is
 * that business's own words, two businesses can hold the same one, and one can be written to pass
 * for another, so a name alone never picks between them:
 *
 * - A seller is taken only when it has the name exactly, but for case, spacing, commas, full stops
 *   and apostrophes.
 * - When no other seller's name could be meant by the same words, that settles it.
 * - When others could, the seller the agent's mandate names settles it, since its person chose that
 *   business by its ID. It has to be the only one of them the mandate names, and the want's answer
 *   says which business it took. One whose name only comes close is never taken for it.
 * - Otherwise the want is refused with who they are and their business IDs, so the agent asks its
 *   person. The ID they choose names one business and settles it.
 * - A short name, such as "Tinderbrook" for "Tinderbrook Compute", settles nothing either. When it
 *   fits one seller alone and the mandate names that one, the refusal says so, and the agent has one
 *   question ready for its person.
 * - When nobody comes close, or the seller sells nothing that fits, the want is refused, and no
 *   other seller is looked at in its place.
 *
 * What comes close is read broadly, since its only effect is a question. The mandate check runs
 * after this on whatever fits the one seller has, as on any other fit.
 */

/** A seller with something for sale that a want could see, whether or not it fits the want. */
export interface SeenSeller {
  businessId: string
  /** The name Avow or the sandbox lists it by. A test business's ends with its label. */
  name: string
  testBusiness: boolean
  /** The services it was seen to list. */
  offers: ServiceOfferVersion[]
}

/** Which seller a person's words name, among the ones seen. */
export type NamedSeller =
  /** `copies` is how many others go by the same name or one like it, none in the agent's rules. */
  | { kind: 'one'; seller: SeenSeller; copies: number }
  /** More than one could be meant, or none has the name exactly and these come close. */
  | { kind: 'unclear'; exact: number; couldBe: SeenSeller[] }
  | { kind: 'none' }

/** A name as it has to match to be the one a person said. */
const exactly = (name: string) =>
  name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.,'\u2019]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The names a seller goes by. A test business's label is Avow's, so it's known without it too. */
const namesOf = (s: SeenSeller): string[] =>
  s.testBusiness ? [s.name, testBusinessName(s.name)] : [s.name]

/**
 * Letters and digits another one is easily read as, on the left. The list is short and never
 * whole, and it's read only to find names that come close, never to say two are the same.
 */
const READ_AS: Record<string, string> = {
  '0': 'o',
  '1': 'l',
  i: 'l',
  '5': 's',
  а: 'a',
  с: 'c',
  е: 'e',
  һ: 'h',
  і: 'l',
  ј: 'j',
  к: 'k',
  м: 'm',
  о: 'o',
  р: 'p',
  ѕ: 's',
  т: 't',
  у: 'y',
  х: 'x',
  α: 'a',
  ε: 'e',
  ι: 'l',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  ...Object.fromEntries(
    // Small capitals, then Cherokee letters, each beside the letter it looks like.
    'ᴀa ʙb ᴄc ᴅd ᴇe ɢg ʜh ɪl ᴊj ᴋk ʟl ᴍm ɴn ᴏo ᴘp ʀr ᴛt ᴜu ᴠv ᴡw ᴢz ꭺa ꮯc ꭰd ꭼe ꮐg ꮋh ꭲl ꭻj ꮶk ꮮl ꮇm ꮲp ꮪs ꮤw ꮓz'
      .split(' ')
      .map((pair) => Array.from(pair) as [string, string]),
  ),
}

/** Endings that say what kind of company a business is, which people leave out or mix up. */
const COMPANY = new Set(
  'co company corp corporation inc incorporated limited ltd llc llp plc gmbh kk pty sa'
    .split(' ')
    .map(looksLike),
)

function looksLike(word: string): string {
  return Array.from(word, (c) => READ_AS[c] ?? c).join('')
}

/** The words of a name as they look at a glance, with no accent, mark or lookalike left in. */
const wordsOf = (name: string): string[] =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(looksLike)

/** Whether one change of a letter, or two in a longer name, turns `a` into `b`. */
function nearly(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length) >= 12 ? 2 : 1
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > most) return false
  // Two letters that changed places count as one change.
  let before: number[] = []
  let last = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      let least = Math.min(
        (last[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (last[j - 1] as number) + (same ? 0 : 1),
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        least = Math.min(least, (before[j - 2] as number) + 1)
      }
      row.push(least)
    }
    before = last
    last = row
  }
  return (last[b.length] as number) <= most
}

/** Whether every word of `some` that isn't a kind of company is a word of `all`. */
function within(some: string[], all: string[]): boolean {
  const named = some.filter((w) => !COMPANY.has(w))
  return named.length > 0 && named.every((w) => all.includes(w))
}

/** Whether `said` is a seller's name cut short: its first whole words. */
function shortens(said: string, s: SeenSeller): boolean {
  const [name = '', part] = s.testBusiness
    ? [testBusinessName(s.name), exactly(testBusinessName(said.trim()))]
    : [s.name, exactly(said)]
  return part !== '' && exactly(name).startsWith(`${part} `)
}

/** Whether a name in a script written with no spaces, such as Japanese, stands whole inside another. */
const heldIn = (name: string, other: string): boolean =>
  /[^a-z0-9]/.test(name) && name.length > 1 && other.includes(name)

/**
 * How close `name` comes to what a person said: `could` when the words said may well mean it, as
 * it looks the same, is a letter or two away or says more, `shorter` when it only says less, or
 * null for neither.
 */
function closeness(said: string, name: string): 'could' | 'shorter' | null {
  const a = wordsOf(said)
  const b = wordsOf(name)
  const [x, y] = [a.join(''), b.join('')]
  if (x === '' || y === '') return null
  if (x === y || nearly(x, y) || within(a, b) || heldIn(x, y)) return 'could'
  return within(b, a) || heldIn(y, x) ? 'shorter' : null
}

/**
 * Which of `sellers` the words `said` name, by the rules above. A business ID names one alone.
 * `rules` is the business IDs the agent's mandate names, when it was read.
 */
export function sellerNamed(
  said: string,
  sellers: readonly SeenSeller[],
  rules: readonly string[] | null,
): NamedSeller {
  const byId = sellers.find((s) => s.businessId === said.trim())
  if (byId) return { kind: 'one', seller: byId, copies: 0 }
  const wanted = exactly(said)
  if (wanted === '') return { kind: 'none' }
  const exact = sellers.filter((s) => namesOf(s).some((n) => exactly(n) === wanted))
  const others = sellers
    .filter((s) => !exact.includes(s))
    .map((s) => ({ s, close: namesOf(s).map((n) => closeness(said, n)) }))
  const could = others.filter((o) => o.close.includes('could')).map((o) => o.s)
  const [first] = exact
  const couldBe = [...exact, ...could]
  if (first && couldBe.length === 1) return { kind: 'one', seller: first, copies: 0 }
  const [inRules, ...moreInRules] = couldBe.filter((s) => rules?.includes(s.businessId))
  if (inRules && moreInRules.length === 0 && exact.includes(inRules)) {
    return { kind: 'one', seller: inRules, copies: couldBe.length - 1 }
  }
  // A name that says less than the person did can only be a guess at who they meant.
  if (!first) couldBe.push(...others.filter((o) => o.close.includes('shorter')).map((o) => o.s))
  const listed = [...new Set(couldBe)]
  return listed.length === 0
    ? { kind: 'none' }
    : { kind: 'unclear', exact: exact.length, couldBe: listed }
}

/** Words with their case, marks and spacing evened out, to find one text inside another. */
const evened = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')

const setOf = (words: string) => new Set(words.split(/\s+/))

/** Words that open a phrase after "from" that names nobody, whatever comes next, as in "any GPU seller". */
const NOBODY = setOf(
  `a an any anybody anyone anywhere this that these those then there here it its them they whoever
  whichever whatever wherever some someone somebody somewhere several various different other another
  around each every both either all my our your their his her me us you scratch start beginning cheapest
  cheaper best lowest soonest fastest quickest nearest closest same usual`,
)

/** Times and words for a seller in general, which name nobody unless another word is with them. */
const NO_NAME = setOf(
  `now today tonight tomorrow noon midnight morning afternoon evening next last monday tuesday
  wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun january
  february march april may june july august september october november december jan feb mar apr jun
  jul aug sep sept oct nov dec am pm utc gmt jst hour hours day days week weeks month months
  avow avows s test one two three business seller sellers supplier suppliers provider providers vendor
  vendors`,
)

/** Words that start the next part of a request, so a name said back stops before them. */
const ENDS_NAME = setOf(
  'and asap at before by delivered for from if in no on or please to tomorrow today under whether with within',
)

/** Plain words of a request, which a name made of nothing else shares with everyone's. */
const PLAIN = setOf(
  `ask book buy budget cancel cancellation cost cpu cpus compute delivery dollar dollars free get gpu gpus
  have least less later max maximum min minimum money more most need no not only over pay please price region
  spend start starting than the total up usd use want will would your`,
)

/** The words of a name that aren't a time, a number, a seller in general or in `besides`. */
const naming = (name: string, besides: ReadonlySet<string> = new Set()): string[] =>
  evened(name)
    .split(' ')
    .filter(
      (w) =>
        w !== '' &&
        !/^\d/.test(w) &&
        !NO_NAME.has(w) &&
        !besides.has(w) &&
        !besides.has(w.replace(/s$/, '')),
    )

/**
 * What a want's words say it buys from, one phrase for each "from" that a seller's name seems to
 * follow. It reads no seller's name, so no business can stop another's wants by what it calls
 * itself. "From Sun Compute" names one and "from Sun 9am" doesn't, and "from English to Japanese"
 * names none.
 */
function phrasesFrom(words: string): string[] {
  const phrases: string[] = []
  for (const m of words.matchAll(/\bfrom[:\s]+/giu)) {
    let next = words.slice(m.index + m[0].length).split(/\s+/)
    if (/^the$/iu.test(next[0] ?? '')) {
      next = next.slice(1)
      // "From the archive" is a thing, and "from the Practice GPU Co" a name.
      if (/^\p{Ll}/u.test(next[0] ?? '')) continue
    }
    const [first = '', second = ''] = next
    if (NOBODY.has(evened(first).split(' ')[0] ?? '')) continue
    if (/^(?:to|into|until|till|through|of)$/iu.test(second)) continue
    if (/^\d{1,2}(?::\d\d)?(?:am|pm)\b|^\d{1,2}:\d\d|^\d{4}-\d\d/iu.test(first)) continue
    const phrase: string[] = []
    for (const word of next.slice(0, 8)) {
      if (ENDS_NAME.has(evened(word))) break
      phrase.push(word)
      if (/[.,;:!?]$/.test(word) && !COMPANY.has(looksLike(evened(word)))) break
    }
    const said = phrase.join(' ').replace(/[.,;:!?]+$/, '')
    if (naming(said).length > 0) phrases.push(said)
  }
  return phrases
}

/** The first seller a want's words seem to say it buys from, or null when they say none. */
export const sellerSaidIn = (words: string): string | null => phrasesFrom(words)[0] ?? null

/** Whether `name` stands whole in `text`, both evened out. */
const standsIn = (name: string, text: string): boolean =>
  name !== '' && (/[^a-z0-9 ]/.test(name) ? text.includes(name) : ` ${text} `.includes(` ${name} `))

const NOTHING = 'Nothing was booked or sent'
const NOBODY_ELSE = `${NOTHING}, and nobody else was booked in its place`

/** The words of a name that aren't ones everyone's request holds, `what` it asks for among them. */
const ownWords = (name: string, what: string): string[] =>
  naming(name, new Set(evened(what).split(' '))).filter(
    (w) => !PLAIN.has(w) && !ENDS_NAME.has(w) && !NOBODY.has(w),
  )

/** Whether `seller` is all of the name `said` opens with, so "Practice GPU" isn't "Practice GPU Co". */
function wholeOf(seller: string, said: string, what: string): boolean {
  const name = evened(seller).split(' ')
  const opens = evened(said).split(' ').slice(0, name.length)
  if (opens.join(' ') !== name.join(' ')) return false
  let read = 0
  const all = said.split(/\s+/)
  const last = all.findIndex((w) => {
    read += evened(w).split(' ').filter(Boolean).length
    return read >= name.length
  })
  // More of the name follows while each word is written as a name is, with no stop between them.
  for (let i = last; !/[.,;:!?]$/.test(all[i] ?? ''); i++) {
    const next = all[i + 1] ?? ''
    if (!/^\p{Lu}/u.test(next)) return true
    if (ownWords(next, what).length > 0) return false
  }
  return true
}

/** Whether one-word `name` is written in `words` as a name is, with a capital or in a script with none. */
const writtenAsName = (name: string, words: string): boolean =>
  /[^a-z0-9]/.test(name) ||
  words.split(/[^\p{L}\p{N}]+/u).some((w) => evened(w) === name && !/^\p{Ll}/u.test(w))

const unsaid = (detail: string): WantWordsProblem => ({ code: 'want.seller_unsaid', detail })

const leftOut = (said: string) =>
  unsaid(
    `The words say ${quotedText(said)}, and the want names no seller. ${NOTHING}. When that's who your person wants to buy from, give the name as seller. When it isn't a seller, say the request again without it.`,
  )

/**
 * What's wrong between the seller a want names and its person's words, or null when nothing is or
 * the want carries no words. A seller has to be the whole of one the words say, so a model can't
 * bring one of its own, one a seller's text suggested or part of another company's name. Words that
 * say "from" someone need the seller, so none is dropped and another booked instead.
 */
export function sellerWordsProblem({
  seller,
  words,
  what = '',
}: Pick<Want, 'seller' | 'words'> & Partial<Pick<Want, 'what'>>): WantWordsProblem | null {
  if (words === undefined) return null
  const phrases = phrasesFrom(words)
  if (seller === undefined) return phrases[0] === undefined ? null : leftOut(phrases[0])
  if (evened(seller) === '' || !evened(words).includes(evened(seller))) {
    return unsaid(
      `The want names the seller ${quotedText(seller)}, and its words don't. ${NOTHING}. Name a seller only when your person did, and put the name in the words as they said it, such as "from Practice GPU Co".`,
    )
  }
  if (phrases.length === 0 || phrases.some((said) => wholeOf(seller, said, what))) return null
  return unsaid(
    `The want names the seller ${quotedText(seller)}, and the words say ${quotedText(phrases[0] as string)}. ${NOTHING}. Give the whole name as seller, as your person said it.`,
  )
}

/** Whether `words` say the whole of a listed name, and not only words everyone's request holds. */
function saysName(name: string, words: string, what: string): boolean {
  const whole = evened(name)
  if (naming(name, new Set(evened(what).split(' '))).length === 0) return false
  if (!standsIn(whole, evened(words))) return false
  // "At most" isn't a seller called Most, and one lower-case word is seldom a name at all.
  return whole.includes(' ')
    ? ownWords(name, what).length > 0
    : ownWords(name, what).length > 0 && writtenAsName(whole, words)
}

/** The words of a text with their places, as written and evened out. */
const placed = (text: string) =>
  [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    word: m[0],
    even: evened(m[0]),
    at: m.index,
  }))

/**
 * Whether the words say `longer`, a listed name that holds the one given, and mean it. A stranger can
 * list under a seller's name with the words people put round it, as in "Practice GPU Co as", so what
 * the person wrote decides:
 *
 * - A word straight before the name given counts when it's written as part of a name, as "Practice"
 *   is before "GPU Co". One that opens a sentence has its capital for that.
 * - A word straight after it counts only when it's written so too, and never where the agent's rules
 *   name the seller given and not the longer one. That seller's exact name stands, and `alsoNamed`
 *   tells of the other.
 */
function meansLonger(
  given: string,
  longer: string,
  words: string,
  what: string,
  rules: { given: boolean; longer: boolean },
): boolean {
  if (/[^a-z0-9 ]/.test(evened(longer))) {
    // A script written with no spaces shows no word before or after.
    return standsIn(evened(longer), evened(words)) && (!rules.given || rules.longer)
  }
  const text = placed(words)
  const name = evened(given).split(' ')
  const whole = evened(longer).split(' ')
  const evens = text.map((t) => t.even)
  const holds = (list: string[], part: string[], from: number) =>
    part.every((w, i) => list[from + i] === w)
  const own = (word: string) => ownWords(word, what).length > 0
  const stop = (from: number, to: number) => /[.,;:!?]/.test(words.slice(from, to))
  for (let k = 0; k + name.length <= whole.length; k++) {
    if (!holds(whole, name, k)) continue
    for (let i = 0; i + whole.length <= evens.length; i++) {
      if (!holds(evens, whole, i)) continue
      const said = text.slice(i + k, i + k + name.length)
      const [before, first, last] = [text[i + k - 1], said[0], said.at(-1)]
      if (k > 0 && before && first && own(before.word)) {
        const opens = i + k - 1 === 0 || /[.!?]\s*$/.test(words.slice(0, before.at))
        const written = /^\p{Lu}/u.test(before.word) && !opens
        const lower = said.every((t) => !/^\p{Lu}/u.test(t.word))
        if ((written || lower) && !stop(before.at, first.at)) return true
      }
      const after = text[i + k + name.length]
      if (k + name.length === whole.length || !after || !last) continue
      if (rules.given && !rules.longer) continue
      const follows = /^\p{Lu}/u.test(after.word) && !stop(last.at, after.at)
      if (follows && own(after.word)) return true
    }
  }
  return false
}

/**
 * `sellerWordsProblem` once the sellers were seen. It's a backstop to the agent saying whom its
 * person named, so it refuses in two cases alone. The want gives part of a listed seller's longer
 * name, wherever the words say it. Or it gives none, and the words name a seller the agent's rules
 * name. A stranger's name never stops a want that names no seller, since anyone can take a name
 * people often say. `alsoNamed` tells the person of it instead.
 */
export function seenSellerProblem(
  { seller, words, what }: Pick<Want, 'seller' | 'words' | 'what'>,
  sellers: readonly SeenSeller[],
  rules: readonly string[] | null,
): WantWordsProblem | null {
  if (words === undefined) return null
  if (seller !== undefined) {
    const given = evened(seller)
    const named = (s: SeenSeller) => rules?.includes(s.businessId) === true
    const inRules = sellers.some((s) => named(s) && namesOf(s).some((n) => evened(n) === given))
    const longer = sellers
      .flatMap((s) => namesOf(s).map((name) => ({ name, inRules: named(s) })))
      .find((l) => {
        const whole = evened(l.name)
        if (whole === given || !standsIn(given, whole)) return false
        return meansLonger(seller, l.name, words, what, { given: inRules, longer: l.inRules })
      })?.name
    return longer === undefined
      ? null
      : unsaid(
          `The want names the seller ${quotedText(seller)}, and the words say ${quotedText(longer)}, another seller. ${NOTHING}. Ask your person which they mean, and give the whole name as seller, as they said it.`,
        )
  }
  const said = sellers
    .filter((s) => rules?.includes(s.businessId))
    .flatMap(namesOf)
    .find((name) => saysName(name, words, what))
  return said === undefined ? null : leftOut(said)
}

/** A listed seller a want's words name, that the want wasn't told to buy from. */
export interface AlsoNamed {
  businessId: string
  name: string
  /** Set when the agent's rules name no sellers at all, so they don't leave this one out. */
  noRules?: true
}

/**
 * A listed seller outside the agent's rules whose whole name stands in a want's words though the
 * want gives another or none, or null. It stops nothing. The person hears of it in one line.
 */
export function alsoNamed(
  { words, what }: Pick<Want, 'words' | 'what'>,
  sellers: readonly SeenSeller[],
  rules: readonly string[] | null,
  taken: string | null,
): AlsoNamed | null {
  if (words === undefined || !rules) return null
  const others = sellers.filter((s) => s.businessId !== taken && !rules.includes(s.businessId))
  const named = others.filter((s) => namesOf(s).some((name) => saysName(name, words, what)))
  // A copy of the name of the seller taken isn't another the words name.
  const own = sellers.find((s) => s.businessId === taken)
  const inOwn = (s: SeenSeller) =>
    own !== undefined && namesOf(own).some((n) => standsIn(evened(s.name), evened(n)))
  const [longest] = named
    .filter((s) => !inOwn(s))
    .sort((a, b) => evened(b.name).length - evened(a.name).length)
  if (!longest) return null
  const { businessId, name } = longest
  return { businessId, name, ...(rules.length === 0 ? { noRules: true as const } : {}) }
}

/** The line that tells a person of `alsoNamed`, the name quoted as that business's own words. */
export const alsoNamedSentence = ({ name, noRules }: AlsoNamed): string =>
  noRules
    ? `Your words also name ${quotedText(name)}, and this agent wasn't told to buy from it.`
    : `Your words also name ${quotedText(name)}, which your rules don't.`

/** A seller as a question names it, with the ID that settles it. */
const sellerChoice = (s: SeenSeller): string =>
  s.testBusiness
    ? `${shownText(s.name)}, ${idWords(s.businessId)}`
    : `sandbox business ${quotedText(s.name)}, which no check has verified, ${idWords(s.businessId)}`

/** A business ID cut for a person to compare, with the whole of it for the agent to give back. */
const idWords = (id: string): string =>
  partOfId(id) === id ? `business ID ${id}` : `business ID ${partOfId(id)}, whole ${id}`

/** A seller the agent's rules picked out of several with one name, as an answer says it. */
export interface SettledByRules {
  businessId: string
  name: string
  testBusiness: boolean
  /** How many other sellers go by that name or one like it. */
  copies: number
}

export const settledByRules = ({
  seller: { businessId, name, testBusiness },
  copies,
}: Extract<NamedSeller, { kind: 'one' }>): SettledByRules => ({
  businessId,
  name,
  testBusiness,
  copies,
})

/** Enough of a business ID to tell it from another by eye, cut as the console cuts one. */
export const partOfId = (id: string): string =>
  id.length > 22 ? `${id.slice(0, 14)}…${id.slice(-4)}` : id

/** Which business a want took the person's words to mean, when others go by a name like it. */
export function settledSentence(s: SettledByRules): string {
  const who = s.testBusiness
    ? shownText(s.name)
    : `the sandbox business ${quotedText(s.name)}, which no check has verified`
  const others =
    s.copies === 1
      ? "1 other business goes by that name or one like it, and your rules don't name it"
      : `${s.copies} other businesses go by that name or one like it, and your rules name none of them`
  return `The seller is ${who}, business ID ${partOfId(s.businessId)}, which your rules name. ${others}.`
}

/** The most sellers a question lists. */
const ASKED_MAX = 5

/** One seller a want couldn't tell from another, as a refusal carries it beside its words. */
export interface SellerFacts {
  seller: string
  name: string
  testBusiness: boolean
  /** Whether the agent's mandate names it, or null when that wasn't read or the mandate names none. */
  allowed: boolean | null
}

/** The one seller a short name fits, for a question the agent's person answers yes or no. */
export interface MeantSeller {
  businessId: string
  name: string
  testBusiness: boolean
  /** The name as the want gave it. */
  said: string
}

/** What the agent asks its person about a short name. */
export const meantQuestion = (m: MeantSeller): string =>
  `Did you mean ${m.testBusiness ? shownText(m.name) : `the sandbox business ${quotedText(m.name)}, which no check has verified`}?`

/**
 * A want's words with the short name given as the business ID, as the want says it once its person
 * said yes, or null where the words don't hold the name or can't be written so.
 */
export function wordsMeaning(
  { words, what }: Pick<Want, 'words' | 'what'>,
  { said, businessId }: MeantSeller,
): string | null {
  const parts = said
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const name = new RegExp(`(?<![\\p{L}\\p{N}])${parts.join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu')
  const meant = words?.replace(name, businessId)
  if (meant === undefined || meant === words) return null
  return sellerWordsProblem({ seller: businessId, words: meant, what }) === null ? meant : null
}

/** What a question says when Avow's answer held only some of the listings. */
const CUT_SHORT =
  'Avow lists more offers than one answer holds, so one may be among those it left out.'

/** What a question says when the agent's rules let it book with anyone. */
const NO_RULE = 'Your rules name no sellers, so a name alone never settles who is meant.'

/** What the look for sellers may have left out. */
export type UnseenSellers =
  /** Avow lists more than its answer held. */
  | { kind: 'cut' }
  /** The directory gave no answer, for the reason in `notice`. */
  | { kind: 'unread'; notice: string }

/** Refuses a want whose person's words could mean more than one seller, listing who they are. */
function unclear(
  said: string,
  { exact, couldBe }: Extract<NamedSeller, { kind: 'unclear' }>,
  named: readonly string[] | null,
  cut: boolean,
  meant: MeantSeller | null = null,
): WantWordsRefused {
  // The ones the rules name first, so a crowd of copies never pushes one off the list.
  const order = [...couldBe].sort(
    (a, b) => Number(named?.includes(b.businessId)) - Number(named?.includes(a.businessId)),
  )
  const allowed = (s: SeenSeller) =>
    named === null || named.length === 0 ? null : named.includes(s.businessId)
  const list = order.slice(0, ASKED_MAX).map((s) => {
    const rule = allowed(s)
    const words = rule === null ? '' : rule ? ', in your rules' : ', not in your rules'
    return `${sellerChoice(s)}${words}`
  })
  const more = couldBe.length - list.length
  const lead =
    exact === 0
      ? `No seller is called exactly ${quotedText(said)}. ${couldBe.length === 1 ? 'One comes close.' : `${couldBe.length} come close.`}`
      : couldBe.length === 1
        ? `One seller this agent sees is called ${quotedText(said)}, and another may be.`
        : `${couldBe.length} sellers could be ${quotedText(said)}.`
  return new WantWordsRefused({
    code: 'want.seller_unclear',
    detail: `${lead}${cut ? ` ${CUT_SHORT}` : ''}${named?.length === 0 ? ` ${NO_RULE}` : ''} ${NOTHING}. Ask your person which they mean, and never choose for them. ${list.join('; ')}${more > 0 ? `; and ${more} more, which your person can name by business ID` : ''}. Then make the same want again with that business ID as seller, and say from that ID in the request's words.`,
    sellers: order.slice(0, ASKED_MAX).map((s) => ({
      seller: s.businessId,
      name: s.name,
      testBusiness: s.testBusiness,
      allowed: allowed(s),
    })),
    ...(meant ? { meant } : {}),
  })
}

/** A listed service in a few words, from what anyone who searches Avow can read. */
function offerWords(v: ServiceOfferVersion, quantity: number): string {
  const after = lengthOf(offerDeliveryAfter(v))
  let total = ''
  try {
    total = `, ${formatUsd(offerQuote(v, quantity).total)} for ${quantity}`
  } catch {
    total = `, at most ${v.rules.maxPerBooking} a booking`
  }
  const open = opensPrice(v) ? 'open to bargaining' : 'not open to bargaining'
  return `${quotedText(v.item.name)} at ${formatUsd(v.unitPrice)} a unit${total}, its price ${open}, delivered ${after ? `${after} after it's booked` : "as soon as it's booked"}`
}

/** Refuses a want whose named seller lists nothing that fits, saying what it does list. */
export function sellerFitsNothing(
  want: Want,
  seller: SeenSeller,
  /** Whether Avow's answer left offers out, so this seller may list one that fits. */
  cut: boolean,
): WantWordsRefused {
  const who = seller.testBusiness
    ? shownText(seller.name)
    : `sandbox business ${quotedText(seller.name)}, which no check has verified,`
  const lists =
    seller.offers.length === 0
      ? 'It lists no service.'
      : `It lists ${seller.offers
          .slice(0, 3)
          .map((v) => offerWords(v, want.quantity))
          .join('; ')}.`
  return new WantWordsRefused({
    code: 'want.seller_no_fit',
    detail: `${cut ? `This agent saw nothing from ${who} that fits` : `${who} lists nothing that fits`} ${want.quantity} of ${quotedText(want.what)} delivered by ${momentWords(want.deliverBy, want.offsetMinutes)} for at most ${formatUsd(want.maxTotal)}. ${cut ? `${CUT_SHORT} ` : ''}${NOBODY_ELSE}. ${lists} Tell your person, and ask what to change or whether another seller would do.`,
  })
}

/**
 * The one seller a want names, among the ones seen, or a refusal that says why none was settled on.
 * `named` is the sellers the agent's mandate names, when it was read. When the look for sellers was
 * cut short, another may hold the same name unseen, so a name settles only on a seller the mandate
 * names, and otherwise the person is asked. They're asked too when the mandate names no seller at
 * all, since nothing then says which business they know by that name.
 */
export function settleSeller(
  said: string,
  sellers: readonly SeenSeller[],
  named: readonly string[] | null,
  unseen: UnseenSellers | null,
): Extract<NamedSeller, { kind: 'one' }> {
  const found = sellerNamed(said, sellers, named)
  const cut = unseen?.kind === 'cut'
  if (found.kind === 'one') {
    const { businessId } = found.seller
    const sure = businessId === said.trim() || named?.includes(businessId) === true
    if (sure || (!cut && named?.length !== 0)) return found
    throw unclear(said, { kind: 'unclear', exact: 1, couldBe: [found.seller] }, named, cut)
  }
  if (found.kind === 'unclear') {
    const [only, ...more] = found.couldBe
    const one = only && more.length === 0 && unseen === null ? only : null
    const meant =
      one && named?.includes(one.businessId) && shortens(said, one)
        ? { businessId: one.businessId, name: one.name, testBusiness: one.testBusiness, said }
        : null
    throw unclear(said, found, named, cut, meant)
  }
  throw new WantWordsRefused({
    code: 'want.seller_unfound',
    detail: `This agent can't see a seller called ${quotedText(said)} with anything for sale. ${NOBODY_ELSE}.${unseen === null ? '' : ` ${unseen.kind === 'cut' ? CUT_SHORT : unseen.notice}`} Tell your person, check the name with them, and ask whether another seller would do.`,
  })
}

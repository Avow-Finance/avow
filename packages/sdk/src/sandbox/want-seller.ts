import {
  formatUsd,
  lengthOf,
  offerDeliveryAfter,
  offerQuote,
  quotedText,
  type ServiceOfferVersion,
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

/**
 * Words that follow "from" and name no seller: a time, or any seller at all. A word that starts
 * with a digit is a time too.
 */
const NO_SELLER = new Set(
  `a an any anybody anyone anywhere the this that these those next now today tonight tomorrow noon
  midnight morning afternoon evening then there here it its them they whoever whichever whatever
  wherever some someone somebody somewhere one two three several various different other another each
  every both either all my our your their his her me us you scratch start beginning avow avows test
  sellers seller monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur
  thurs fri sat sun january february march april may june july august september october november
  december jan feb mar apr jun jul aug sep sept oct nov dec`.split(/\s+/),
)

/** Words that start the next part of a request, so a name said back stops before them. */
const ENDS_NAME = new Set(
  'and at before by delivered for in no on or tomorrow today under with within'.split(' '),
)

/**
 * The words after "from" that look like a seller's name in a want's words, or null when none do.
 * It reads no seller's name, so no business can stop another's wants by what it calls itself.
 * "From English to Japanese" and "from Tokyo to Osaka" name none.
 */
export function sellerSaidIn(words: string): string | null {
  for (const m of words.matchAll(/\bfrom\s+(\S+)((?:\s+\S+){0,3})/giu)) {
    const [, first = '', rest = ''] = m
    const word = evened(first).split(' ')[0] ?? ''
    if (word === '' || /^\d/.test(word) || NO_SELLER.has(word)) continue
    if (/^\s+(?:to|into|until|till|through)\s/iu.test(`${rest} `)) continue
    const after = rest.trim() === '' ? [] : rest.trim().split(/\s+/)
    const name = [first]
    for (const next of after) {
      if (/[.,;:!?]$/.test(name.at(-1) as string) || ENDS_NAME.has(next.toLowerCase())) break
      name.push(next)
    }
    return name.join(' ').replace(/[.,;:!?]+$/, '')
  }
  return null
}

const NOTHING = 'Nothing was booked or sent'
const NOBODY_ELSE = `${NOTHING}, and nobody else was booked in its place`

/**
 * What's wrong between the seller a want names and its person's words, or null when nothing is or
 * the want carries no words. A seller has to be one the words say, so a model can't bring one of
 * its own or one a seller's text suggested, and words that say "from" someone need the seller, so
 * none is dropped and another booked instead.
 */
export function sellerWordsProblem({
  seller,
  words,
}: Pick<Want, 'seller' | 'words'>): WantWordsProblem | null {
  if (words === undefined) return null
  if (seller !== undefined) {
    if (evened(seller) !== '' && evened(words).includes(evened(seller))) return null
    return {
      code: 'want.seller_unsaid',
      detail: `The want names the seller ${quotedText(seller)}, and its words don't. ${NOTHING}. Name a seller only when your person did, and put the name in the words as they said it, such as "from Practice GPU Co".`,
    }
  }
  const said = sellerSaidIn(words)
  if (said === null) return null
  return {
    code: 'want.seller_unsaid',
    detail: `The words say from ${quotedText(said)}, and the want names no seller. ${NOTHING}. When that's who your person wants to buy from, give the name as seller. When it isn't a seller, say the request again without "from".`,
  }
}

/** A seller as a question names it, with the ID that settles it. */
const sellerChoice = (s: SeenSeller): string =>
  s.testBusiness
    ? `${s.name}, business ID ${s.businessId}`
    : `sandbox business ${quotedText(s.name)}, which no check has verified, business ID ${s.businessId}`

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
  const who = s.testBusiness ? s.name : quotedText(s.name)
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

/** What a question says when Avow's answer held only some of the listings. */
const CUT_SHORT =
  'Avow lists more offers than one answer holds, so a seller may be among the ones it left out.'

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
): WantWordsRefused {
  const allowed = (s: SeenSeller) =>
    named === null || named.length === 0 ? null : named.includes(s.businessId)
  const list = couldBe.slice(0, ASKED_MAX).map((s) => {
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
    detail: `${lead}${cut ? ` ${CUT_SHORT}` : ''} ${NOTHING}. Ask your person which they mean, and never choose for them. ${list.join('; ')}${more > 0 ? `; and ${more} more` : ''}. Then make the same want again with that business ID as seller, and say from that ID in the request's words.`,
    sellers: couldBe.slice(0, ASKED_MAX).map((s) => ({
      seller: s.businessId,
      name: s.name,
      testBusiness: s.testBusiness,
      allowed: allowed(s),
    })),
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
export function sellerFitsNothing(want: Want, seller: SeenSeller): WantWordsRefused {
  const who = seller.testBusiness
    ? seller.name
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
    detail: `${who} lists nothing that fits ${want.quantity} of ${quotedText(want.what)} delivered by ${momentWords(want.deliverBy, want.offsetMinutes)} for at most ${formatUsd(want.maxTotal)}. ${NOBODY_ELSE}. ${lists} Tell your person, and ask what to change or whether another seller would do.`,
  })
}

/**
 * The one seller a want names, among the ones seen, or a refusal that says why none was settled on.
 * `named` is the sellers the agent's mandate names, when it was read. When the look for sellers was
 * cut short, another may hold the same name unseen, so a name settles only on a seller the mandate
 * names, and otherwise the person is asked.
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
    if (!cut || businessId === said.trim() || named?.includes(businessId)) return found
    throw unclear(said, { kind: 'unclear', exact: 1, couldBe: [found.seller] }, named, cut)
  }
  if (found.kind === 'unclear') throw unclear(said, found, named, cut)
  throw new WantWordsRefused({
    code: 'want.seller_unfound',
    detail: `This agent can't see a seller called ${quotedText(said)} with anything for sale. ${NOBODY_ELSE}.${unseen === null ? '' : ` ${unseen.kind === 'cut' ? CUT_SHORT : unseen.notice}`} Tell your person, check the name with them, and ask whether another seller would do.`,
  })
}

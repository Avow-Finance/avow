import { readJson, type SandboxStore, write } from './store.js'

/**
 * How an agent picks between sellers alone, the one rule and the one set of words both kinds of
 * want use: a want with no business choosing what its setup carries, and a want with authority
 * choosing what it books. A person picks the cheapest or the soonest. Picking by what's held
 * upfront waits for per-seller payment terms.
 */

/** How a person asked the agent to pick between sellers. */
export type WantPick = 'cheapest' | 'soonest'
export const WANT_PICKS: readonly WantPick[] = ['cheapest', 'soonest']

/** Whether a value is a way to pick. */
export const isWantPick = (v: unknown): v is WantPick =>
  typeof v === 'string' && (WANT_PICKS as readonly string[]).includes(v)

/**
 * Why the agent picked alone: the person said how in this want, set it once for a weekly budget,
 * or set nothing while the agent acts under a weekly budget, when it books the cheapest.
 */
export type WantPickedHow = 'asked' | 'preference' | 'budget_default'

/** What a pick reads of each fit or option. */
export interface PickFacts {
  /** The whole booking's price, agreed or listed. */
  total: bigint
  /** When it delivers. */
  deliverBy: bigint
}

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The item `pick` chooses from `items`, given best first by the want's usual ranking: the lowest
 * total for `cheapest`, the earliest delivery for `soonest`, the usual ranking breaking a tie. It
 * reads every item it's given, so a caller passes every one it checked.
 */
export function pickOf<T>(items: readonly T[], pick: WantPick, facts: (t: T) => PickFacts): T {
  const [first, ...rest] = items
  if (first === undefined) throw new RangeError('A pick needs something to pick from')
  const key = (t: T) => (pick === 'soonest' ? facts(t).deliverBy : facts(t).total)
  return rest.reduce((best, t) => (cmp(key(t), key(best)) < 0 ? t : best), first)
}

const PICKED_AS: Record<WantPick, string> = {
  cheapest: 'the cheapest',
  soonest: 'the soonest delivered',
}

const WHY: Record<WantPickedHow, string> = {
  asked: 'as your person asked',
  preference: 'as your person set for this weekly budget',
  budget_default: 'as it does under this weekly budget when your person set no way to pick',
}

/**
 * The sentence an answer and a receipt say for a pick the agent made alone, naming each fit it
 * checked and passed over as `passedOver` words it.
 */
export function pickedSentence(
  pick: WantPick,
  how: WantPickedHow,
  passedOver: readonly string[],
): string {
  const passed = passedOver.length > 0 ? `, and passed over ${passedOver.join(' and ')}` : ''
  return `This agent picked ${PICKED_AS[pick]}, ${WHY[how]}${passed}.`
}

const EACH = "(?:which|what|who)ever(?: one| seller)?(?: is|'s| can| could| will)?(?: be)?"
const DOES =
  '(?: do| delivers?| arrives?| comes?| gets?| sends?| provides?)?(?: it| them| this| me| here)*'
/** What may follow "fastest" when it's about the delivery. "The fastest GPUs" is about the machine. */
const ENDS =
  '(?= *(?:$|[.,;!?)]|(?:and|for|at|by|please|within|under|on|with|wins|delivery|one)\\b))'
const POSSIBLE = '(?:possible|you can|you could|they can|we can|it can be)'
const FASTEST = '(?:sooner|soonest|faster|fastest|quicker|quickest|earlier|earliest)'

/**
 * Words that say each way to pick. A superlative of price or time says it, and a comparative only
 * where it chooses, as in "whichever is cheaper". "Earlier than Friday" is a deadline and "cheaper
 * than $400" a budget, so neither is here.
 */
const SAID: Record<WantPick, RegExp> = {
  cheapest: new RegExp(
    [
      '\\b(?:cheapest|least expensive|(?:lowest|best) (?:price|cost|total|priced))\\b',
      `\\bas cheap(?:ly)? as ${POSSIBLE}\\b`,
      `\\b${EACH}${DOES}(?: the)? (?:cheaper|lowest|least expensive)\\b`,
      '\\bthe cheaper(?: one| option)?\\b|\\bcheaper is better\\b',
    ].join('|'),
  ),
  soonest: new RegExp(
    [
      '\\bsoonest\\b|\\basap\\b|\\bsooner is better\\b|\\bthe sooner the better\\b',
      `\\bas (?:soon|fast|quickly|early) as ${POSSIBLE}\\b`,
      '\\b(?:fastest|quickest|earliest) (?:delivery|delivered|available|option|one|you can|to (?:deliver|arrive))\\b',
      `\\b(?:delivered|delivers|arrives|(?:get|have) (?:it|them))(?: the)? (?:fastest|quickest|earliest)${ENDS}`,
      `\\b${EACH}${DOES}(?: the)? ${FASTEST}${ENDS}`,
    ].join('|'),
  ),
}

/** Limits a person states with a "no" or a "not" that say nothing of how to pick. */
const LIMITS =
  /\b(no|not|nothing) (more|later|longer|higher|less|fewer|over|above|exceeding|to exceed)( than)?\b|\b(don't|do not) (go over|go above|exceed|spend (more than|over|above))\b/g

/** A request put as a question, "can you get me the cheapest?", whose question mark doubts nothing. */
const REQUEST = /\b((?:can|could|would|will) you|can (?:i|we)|may i)\b([^?]*)\?/g

/** "No rush", which says nothing against the cheapest and speaks against the soonest. */
const NO_RUSH = /\bno (?:rush|hurry)\b/g

/**
 * Words that turn a way to pick round, hedge it, ask for one of several or keep the choice with the
 * person, and comparatives that only bound a price or a date.
 */
const UNSURE =
  /\b(not|no|never|nor|neither|without|avoid|ignore|skip|cannot|unless|except|if|but|rather than|instead of|other than|show|let me|ask me|tell me|compare|among|one of|(two|three|few|second|next|2|3|2nd|3rd) (cheapest|soonest|fastest|earliest|quickest)|(cheapest|soonest|fastest|earliest|quickest) (two|three|few|2|3)|at (the|its|their) (earliest|soonest|cheapest))\b|n't\b|\?|\b(cheaper|sooner|faster|earlier|quicker) than\b/

/** A person's words as the patterns here read them. */
const plain = (words: string): string => words.toLowerCase().replaceAll('\u2019', "'")

/** Whether `words` say `pick` plainly, and no other way to pick beside it. */
function saysPick(pick: WantPick, words: string): boolean {
  const said = plain(words).replace(LIMITS, ' ').replace(REQUEST, '$1$2')
  const read = pick === 'cheapest' ? said.replace(NO_RUSH, ' ') : said
  if (UNSURE.test(read)) return false
  return WANT_PICKS.every((p) => SAID[p].test(read) === (p === pick))
}

/**
 * Why `pick` can't be taken from a want whose person's words are `words`, or null when it can. The
 * words have to say that way to pick plainly, as a quantity is held to them, so an agent can't pick
 * for its person when they said nothing of how. Words that could mean something else, that negate
 * or hedge the pick, or that say both ways don't say it. A want goes on without such a pick only where
 * its person will choose from the bookings on the setup page, and is refused for it anywhere else.
 */
export function pickWordsProblem(pick: WantPick, words: string | undefined): string | null {
  if (words !== undefined && saysPick(pick, words)) return null
  return `Your person won't choose between sellers for this want, so pick ${pick} needs your person's words in asked_in_words to say so plainly, such as ${pick === 'cheapest' ? '"just get the cheapest"' : '"whichever is soonest"'}. Leave pick out when they didn't say how to pick, or when it isn't plain. Nothing was booked or sent.`
}

/** What a person calls the way to pick they set: the way itself, or the picking. */
const WAY =
  '(?:(?:cheapest|cheaper|least expensive|lowest price|soonest|sooner|fastest|quickest|earliest)(?! (?:date|day))|(?:way|how) (?:to|i|you|we) pick|way of picking|pick|preference(?! for)|(?:picking|choosing)(?= for me| alone| *$| *[.,;]))'

/** The few words that may stand between "forget" or "stop" and the way to pick it's about. */
const ABOUT =
  '(?: (?:about|what|i|said|always|the|my|that|this|kept|old|to|for|get|getting|pick|picking|choose|choosing|buy|buying|book|booking|take|taking|go|going|want|need|prefer|use|using))*'

/**
 * Words that say to stop picking the way a person set once. Each is tied to the picking, so
 * "forget the $300 limit" and "no longer by Friday" forget nothing.
 */
const FORGETS = [
  new RegExp(`\\b(?:forget|stop|no longer|(?:not|don't|do not) always)${ABOUT} ${WAY}\\b`),
  new RegExp(
    `\\b(?:not|don't|do not)${ABOUT} ${WAY}\\b[^.,;]*\\b(?:any ?more|any longer|from now on)\\b(?! than)`,
  ),
  /\b(?:i'll|i will|let me|i want to|i'd like to) (?:pick|choose|decide)(?: (?:the|a|which|between))?(?: sellers?| one)?(?: myself)? (?:from now on|again|each time|every time)\b/,
  /\b(?:clear|reset|drop|remove) (?:the|my|that|this)(?: kept| old| cheapest| soonest)? (?:pick|preference(?! for)|way (?:to pick|of picking))\b/,
]
const KEEPS = /\b(?:don't|do not|never) (?:forget|clear|reset|drop|remove|stop)\b/

/**
 * Whether the person's words say to forget the way to pick they set once. Anything short of saying
 * so leaves it kept, since an agent never undoes what its person set by itself.
 */
export function saysForget(words: string | undefined): boolean {
  if (words === undefined) return false
  const said = plain(words)
  return !KEEPS.test(said) && FORGETS.some((f) => f.test(said))
}

/**
 * Words that limit a way to pick to this time. "By this time tomorrow" is a deadline and "from now
 * on" sets it for later, so neither is here.
 */
const ONLY_NOW = new RegExp(
  [
    '\\bthis once\\b|\\b(?:just|only) once\\b|\\bonce only\\b|\\bone[- ]off\\b|\\bone-time\\b|\\btemporarily\\b',
    '(?<!\\b(?:by|before|at|around|about|until|till|after) )\\bthis (?:one )?time\\b(?! (?:tomorrow|next|on|of)\\b)',
    '\\bfor (?:now(?! on)|the moment|the time being)\\b',
    '\\b(?:just|only) (?:for )?(?:today|tonight|this week)\\b',
    '\\b(?:today|tonight|this week) only\\b',
    '\\b(?:just|only|for) this (?:one|want|booking|order|purchase)\\b',
    '\\bthis (?:one|want|booking|order|purchase) (?:only|alone)\\b',
  ].join('|'),
)

/**
 * Whether the person's words limit their way to pick to this time, such as "just this once", so
 * the folder doesn't keep it. Words that do count over any that would keep it, since a pick kept
 * wrongly books later wants a way nobody asked for.
 */
export const saysOnlyNow = (words: string | undefined): boolean =>
  words !== undefined && ONLY_NOW.test(plain(words))

/**
 * The way to pick the person set once, which the folder keeps, or null when they set none. A want
 * reads it only while the agent acts under a weekly budget.
 */
export async function loadWantPreference(store: SandboxStore): Promise<WantPick | null> {
  const text = await store.read('want-pick')
  if (text === null) return null
  const { pick } = readJson(text, 'want-pick')
  return isWantPick(pick) ? pick : null
}

/** Keeps the way to pick the person set once, or forgets it with null. */
export const saveWantPreference = (store: SandboxStore, pick: WantPick | null) =>
  write(store, 'want-pick', { pick })

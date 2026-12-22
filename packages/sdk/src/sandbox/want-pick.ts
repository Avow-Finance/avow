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

/**
 * Words that say each way to pick. A superlative of price or time says it, and a comparative only
 * where it chooses, as in "whichever is cheaper". "Earlier than Friday" is a deadline and "cheaper
 * than $400" a budget, and "fastest GPUs" is about the machine, so none of them is here.
 */
const SAID: Record<WantPick, RegExp> = {
  cheapest:
    /\b(cheapest|least expensive|(lowest|best) (price|cost|total|priced)|as cheap(ly)? as possible|(which|what)ever( one)?( is|'s) (the )?(cheaper|cheapest|lowest|least expensive)|the cheaper( one| option)?|cheaper is better|the cheaper the better)\b/,
  soonest:
    /\b(soonest|as (soon|fast|quickly|early) as possible|asap|(fastest|quickest|earliest) (delivery|delivered|available|option|one|you can|to (deliver|arrive))|(delivered|delivers|arrives|get it|get them|have it|have them) (the )?(fastest|quickest|earliest)|(which|what)ever( one)?( is|'s| arrives| delivers| comes| can deliver)? (the )?(sooner|soonest|faster|fastest|quicker|quickest|earlier|earliest)|sooner is better|the sooner the better)\b/,
}

/** Limits a person states with a "no" or a "not" that say nothing of how to pick. */
const LIMITS =
  /\b(no|not|nothing) (more|later|longer|higher|less|fewer|over|above|exceeding|to exceed)( than)?\b|\b(don't|do not) (go over|go above|exceed|spend (more than|over|above))\b/g

/**
 * Words that turn a way to pick round, hedge it, ask for one of several or keep the choice with the
 * person, and comparatives that only bound a price or a date.
 */
const UNSURE =
  /\b(not|no|never|nor|neither|without|avoid|ignore|skip|cannot|unless|except|if|but|rather than|instead of|other than|show|let me|ask me|tell me|compare|among|one of|(two|three|few|second|next|2|3|2nd|3rd) (cheapest|soonest|fastest|earliest|quickest)|(cheapest|soonest|fastest|earliest|quickest) (two|three|few|2|3)|at (the|its|their) (earliest|soonest|cheapest))\b|n't\b|\?|\b(cheaper|sooner|faster|earlier|quicker) than\b/

/** Whether `words` say `pick` plainly, and no other way to pick beside it. */
function saysPick(pick: WantPick, words: string): boolean {
  const said = words.toLowerCase().replaceAll('\u2019', "'").replace(LIMITS, ' ')
  if (UNSURE.test(said)) return false
  return WANT_PICKS.every((p) => SAID[p].test(said) === (p === pick))
}

/**
 * Why `pick` can't be taken from a want whose person's words are `words`, or null when it can. The
 * words have to say that way to pick plainly, as a quantity is held to them, so an agent can't pick
 * for its person when they said nothing of how. Words that could mean something else, that negate
 * or hedge the pick, or that say both ways are refused, since the person then chooses for
 * themselves.
 */
export function pickWordsProblem(pick: WantPick, words: string | undefined): string | null {
  if (words !== undefined && saysPick(pick, words)) return null
  return `pick ${pick} needs your person's words in asked_in_words to say so, such as ${pick === 'cheapest' ? '"just get the cheapest"' : '"whichever is soonest"'}. Leave pick out when they didn't say how to pick, or when it isn't plain. Nothing was booked or sent.`
}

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

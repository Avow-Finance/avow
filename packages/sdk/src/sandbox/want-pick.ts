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

/** Words in a person's request that say each way to pick. */
const SAID: Record<WantPick, RegExp> = {
  cheapest:
    /\b(cheapest|cheaper|cheap|lowest|lower price|least expensive|best price|lowest price|less money)\b/i,
  soonest: /\b(soonest|sooner|fastest|faster|earliest|earlier|quickest|quicker|asap|as soon as)\b/i,
}

/**
 * Why `pick` can't be taken from a want whose person's words are `words`, or null when it can. The
 * words have to say that way to pick, as a quantity is held to them, so an agent can't pick for
 * its person when they said nothing of how.
 */
export function pickWordsProblem(pick: WantPick, words: string | undefined): string | null {
  if (words !== undefined && SAID[pick].test(words)) return null
  return `pick ${pick} needs your person's words in asked_in_words to say so, such as ${pick === 'cheapest' ? '"just get the cheapest"' : '"whichever is soonest"'}. Leave pick out when they didn't say how to pick. Nothing was booked or sent.`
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

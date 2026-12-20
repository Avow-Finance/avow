import {
  formatUsd,
  SETUP_OPTIONS_MAX,
  type SetupBuyer,
  type SetupOptionFacts,
  setupOptionFacts,
} from '@avow-finance/spec'
import type { FirmQuoteAsker, FirmQuoteWithdrawn } from './firm-quote-buying.js'
import { readJson, type SandboxStore, write } from './store.js'
import type { WantCandidate } from './want.js'
import type { BookedWant, FirmQuoteNote } from './want-setup.js'

/**
 * The bookings a want with no business brings back when several sellers fit. The agent bargains
 * with at most `WANT_BARGAINS_MAX` sellers at once, ranks every booking it holds on what was
 * agreed, and offers the best `SETUP_OPTIONS_MAX` for its person to pick from on the setup page.
 *
 * It picks alone, offering one booking, in three cases, and names what it passed over:
 *
 * - one booking beats every other on every count, a lower total, an earlier delivery, a later free
 *   cancellation and less held, so the others are worse on everything the page would show;
 * - the person said how to pick, such as "just get the cheapest", which the want carries as `pick`;
 * - the agent acts under a weekly budget with a way to pick its person set once, which the folder
 *   keeps.
 *
 * Whichever way the pick is made, every option not picked is withdrawn with the buyer's withdrawal
 * as soon as the pick is known, so no seller keeps a quote nobody will take.
 */

/** The most sellers a want bargains with at once. */
export const WANT_BARGAINS_MAX = 3

/**
 * How a person asked the agent to pick between sellers. `no_upfront` picks the booking that holds
 * the least, since per-seller payment terms aren't built yet and what's held is the one upfront
 * amount every option shows.
 */
export type WantPick = 'cheapest' | 'soonest' | 'no_upfront'
export const WANT_PICKS: readonly WantPick[] = ['cheapest', 'soonest', 'no_upfront']

/** Whether a value is a way to pick. */
export const isWantPick = (v: unknown): v is WantPick =>
  typeof v === 'string' && (WANT_PICKS as readonly string[]).includes(v)

/** One booking a want could make, with the mandate allowing it once needs and how it was priced. */
export interface WantOption {
  candidate: WantCandidate
  booked: BookedWant
  buyer: SetupBuyer
  /** What came of asking its seller for a firm quote, or null for a booking at its listed price. */
  firmQuote: FirmQuoteNote | null
  /** The id Avow holds its firm quote ask under, which the agent withdraws it by, or null. */
  askId: string | null
  facts: SetupOptionFacts
}

/** An option for `booked`, its facts read from the booking alone as the page reads them. */
export const wantOption = (o: Omit<WantOption, 'facts'>): WantOption => ({
  ...o,
  facts: setupOptionFacts(o.booked.booking),
})

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0)
const deliveryOf = (o: WantOption) => o.facts.deliverBy ?? o.facts.freeCancelBy

/**
 * Options best first: the lowest agreed total, then the earliest delivery, then the latest free
 * cancellation, then the offer's id, so a bargained total ranks on what the seller agreed and
 * never on its listing.
 */
export function rankOptions(options: readonly WantOption[]): WantOption[] {
  return [...options].sort(
    (a, b) =>
      cmp(a.facts.total, b.facts.total) ||
      cmp(deliveryOf(a), deliveryOf(b)) ||
      cmp(b.facts.freeCancelBy, a.facts.freeCancelBy) ||
      (a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0),
  )
}

/** Whether `a` beats `b` on every count the page shows: total, delivery, free cancel and held. */
export const beatsOnEveryCount = (a: WantOption, b: WantOption): boolean =>
  a.facts.total < b.facts.total &&
  deliveryOf(a) < deliveryOf(b) &&
  a.facts.freeCancelBy > b.facts.freeCancelBy &&
  a.facts.held < b.facts.held

/** The option `pick` chooses: the cheapest, the soonest delivered or the one holding least. */
export function pickedBy(options: readonly WantOption[], pick: WantPick): WantOption {
  const ranked = rankOptions(options)
  const key = (o: WantOption) =>
    pick === 'soonest' ? deliveryOf(o) : pick === 'no_upfront' ? o.facts.held : o.facts.total
  return ranked.reduce((best, o) => (key(o) < key(best) ? o : best))
}

/** Why the agent picked one option alone, with what it passed over. */
export type WantPicked =
  /** Only one option was found. */
  | { by: 'only'; option: WantOption; passedOver: [] }
  /** It beats every other on every count. */
  | { by: 'dominant'; option: WantOption; passedOver: WantOption[] }
  /** The person said how to pick, in this want. */
  | { by: 'asked'; pick: WantPick; option: WantOption; passedOver: WantOption[] }
  /** The person set how to pick once, for an agent acting under a weekly budget. */
  | { by: 'preference'; pick: WantPick; option: WantOption; passedOver: WantOption[] }

/** What a want offers: one option the agent picked alone, or several for the person to pick from. */
export type WantOffer =
  | { kind: 'picked'; picked: WantPicked }
  | { kind: 'choose'; options: WantOption[] }

/**
 * What a want offers from every option it holds: the best `SETUP_OPTIONS_MAX` by `rankOptions`,
 * for the person to pick from, unless one beats the rest on every count or the person said how to
 * pick, as `asked`, or set it once under a weekly budget, as `preference`. When a pick is made, the
 * options passed over are the rest of those it would have offered, best first.
 */
export function offerOptions(
  all: readonly WantOption[],
  how: { asked?: WantPick | undefined; preference?: WantPick | undefined } = {},
): WantOffer {
  const ranked = rankOptions(all).slice(0, SETUP_OPTIONS_MAX)
  const [best, ...rest] = ranked
  if (best === undefined) throw new RangeError('A want offers at least one option')
  if (rest.length === 0)
    return { kind: 'picked', picked: { by: 'only', option: best, passedOver: [] } }
  const pick = how.asked ?? how.preference
  if (pick !== undefined) {
    const option = pickedBy(ranked, pick)
    const passedOver = ranked.filter((o) => o !== option)
    return {
      kind: 'picked',
      picked:
        how.asked !== undefined
          ? { by: 'asked', pick, option, passedOver }
          : { by: 'preference', pick, option, passedOver },
    }
  }
  if (rest.every((o) => beatsOnEveryCount(best, o))) {
    return { kind: 'picked', picked: { by: 'dominant', option: best, passedOver: rest } }
  }
  return { kind: 'choose', options: ranked }
}

const PICK_WORDS: Record<WantPick, string> = {
  cheapest: 'the cheapest',
  soonest: 'the soonest delivered',
  no_upfront: 'the one holding least upfront, since per-seller payment terms are not built yet',
}

/**
 * What a want says about a pick it made alone, naming what it passed over, as the answer and the
 * receipt both say it. Each seller is named by `nameOf`, which labels a test seller as a test
 * business.
 */
export function pickedWords(picked: WantPicked, nameOf: (o: WantOption) => string): string | null {
  const n = picked.passedOver.length
  if (n === 0) return null
  const others = n === 1 ? '1 other costs' : `${n} others cost`
  const named = picked.passedOver
    .map((o) => `${nameOf(o)} at ${formatUsd(o.facts.total)}`)
    .join(' and ')
  switch (picked.by) {
    case 'dominant':
      return `${others} more, and none delivers sooner, cancels free for longer or holds less, so this passed over ${named}.`
    case 'asked':
      return `Picked ${PICK_WORDS[picked.pick]}, as your person asked, and passed over ${named}.`
    case 'preference':
      return `Picked ${PICK_WORDS[picked.pick]}, as your person set for this budget, and passed over ${named}.`
    default:
      return null
  }
}

/** What came of withdrawing one option's firm quote ask. */
export interface WantWithdrawal {
  supplier: string
  askId: string
  outcome: FirmQuoteWithdrawn
}

/**
 * Withdraws the firm quote ask of every option in `options` that holds one, with the buyer's
 * withdrawal, all at once, and says what came of each. An asker that can't withdraw leaves each
 * ask to lapse, and says so.
 */
export async function withdrawOptions(
  asker: Pick<FirmQuoteAsker, 'withdraw'> | null,
  options: readonly { askId: string | null; supplier: string }[],
): Promise<WantWithdrawal[]> {
  const held = options.filter((o): o is { askId: string; supplier: string } => o.askId !== null)
  return Promise.all(
    held.map(async ({ askId, supplier }) => ({
      supplier,
      askId,
      outcome: await withdrawOne(asker, askId),
    })),
  )
}

async function withdrawOne(
  asker: Pick<FirmQuoteAsker, 'withdraw'> | null,
  askId: string,
): Promise<FirmQuoteWithdrawn> {
  if (!asker?.withdraw) return { kind: 'unavailable' }
  try {
    return await asker.withdraw(askId)
  } catch {
    // A withdrawal that couldn't be sent is said as failed, and the ask lapses by itself.
    return { kind: 'failed', reason: null }
  }
}

/**
 * The way to pick between sellers the person set once, which the folder keeps, or null when they
 * set none. A want reads it only while the agent acts under a weekly budget, the one mandate under
 * which it books alone with several sellers to choose from.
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

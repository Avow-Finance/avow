import {
  formatUsd,
  SETUP_OPTIONS_MAX,
  type SetupBuyer,
  type SetupOptionFacts,
  setupOptionFacts,
} from '@avow-finance/spec'
import type { FirmQuoteAsker, FirmQuoteWithdrawn } from './firm-quote-buying.js'
import type { WantCandidate } from './want.js'
import {
  type PickFacts,
  pickedSentence,
  pickOf,
  type WantPick,
  type WantPickedHow,
} from './want-pick.js'
import type { BookedWant, FirmQuoteNote } from './want-setup.js'

/**
 * The bookings a want with no business brings back when several sellers fit. The agent bargains
 * with at most `WANT_BARGAINS_MAX` sellers at once, keeps the best booking each seller offers,
 * ranks them on what was agreed, and offers the best `SETUP_OPTIONS_MAX` for its person to pick
 * from on the setup page, where the deployment takes several bookings in one setup.
 *
 * It picks alone, offering one booking, and names what it passed over, when one booking beats
 * every other on every count, a lower total, an earlier delivery, a later free cancellation and
 * less held, when the person said how to pick, as `want-pick.ts` reads it, or when the deployment
 * takes one booking a setup, when it offers the best by agreed total.
 *
 * Whichever way the pick is made, every option not picked is withdrawn with the buyer's withdrawal
 * as soon as the pick is known, so no seller keeps a quote nobody will take.
 */

/** The most sellers a want bargains with at once. */
export const WANT_BARGAINS_MAX = 3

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

/** What `want-pick.ts` reads of an option. */
export const optionPickFacts = (o: WantOption): PickFacts => ({
  total: o.facts.total,
  deliverBy: deliveryOf(o),
})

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

/**
 * The best option each seller offers, best first, so a setup never carries two bookings from one
 * seller, which Avow refuses. The rest are passed over as the seller's own worse offers.
 */
export function bestPerSeller(options: readonly WantOption[]): {
  kept: WantOption[]
  dropped: WantOption[]
} {
  const kept: WantOption[] = []
  const dropped: WantOption[] = []
  for (const o of rankOptions(options)) {
    if (kept.some((k) => k.facts.supplier === o.facts.supplier)) dropped.push(o)
    else kept.push(o)
  }
  return { kept, dropped }
}

/** Whether `a` beats `b` on every count the page shows: total, delivery, free cancel and held. */
export const beatsOnEveryCount = (a: WantOption, b: WantOption): boolean =>
  a.facts.total < b.facts.total &&
  deliveryOf(a) < deliveryOf(b) &&
  a.facts.freeCancelBy > b.facts.freeCancelBy &&
  a.facts.held < b.facts.held

/** Why the agent picked one option alone, with every option it checked and passed over. */
export type WantPicked =
  /** Only one option was found. */
  | { by: 'only'; option: WantOption; passedOver: [] }
  /** It beats every other on every count. */
  | { by: 'dominant'; option: WantOption; passedOver: WantOption[] }
  /** The deployment takes one booking a setup, so the agent offers the best by agreed total. */
  | { by: 'one_per_setup'; option: WantOption; passedOver: WantOption[] }
  /** The person said how to pick. */
  | { by: WantPickedHow; pick: WantPick; option: WantOption; passedOver: WantOption[] }

/** What a want offers: one option the agent picked alone, or several for the person to pick from. */
export type WantOffer =
  | { kind: 'picked'; picked: WantPicked }
  | { kind: 'choose'; options: WantOption[] }

/**
 * What a want offers from every option it holds, the best per seller. A pick the person asked for
 * reads every one of them, the soonest among all and never only among the cheapest few. One
 * option that beats every other on every count is picked alone. Otherwise the person picks from
 * the best `SETUP_OPTIONS_MAX` by `rankOptions` where the deployment takes `several`, and where it
 * doesn't, the best by agreed total is offered alone. A pick passes over every other option.
 */
export function offerOptions(
  all: readonly WantOption[],
  how: { asked?: WantPick | undefined; several: boolean },
): WantOffer {
  const ranked = bestPerSeller(all).kept
  const [best, ...rest] = ranked
  if (best === undefined) throw new RangeError('A want offers at least one option')
  if (rest.length === 0) {
    return { kind: 'picked', picked: { by: 'only', option: best, passedOver: [] } }
  }
  const others = (option: WantOption) => ranked.filter((o) => o !== option)
  if (how.asked !== undefined) {
    const option = pickOf(ranked, how.asked, optionPickFacts)
    return {
      kind: 'picked',
      picked: { by: 'asked', pick: how.asked, option, passedOver: others(option) },
    }
  }
  if (rest.every((o) => beatsOnEveryCount(best, o))) {
    return { kind: 'picked', picked: { by: 'dominant', option: best, passedOver: rest } }
  }
  if (!how.several) {
    return { kind: 'picked', picked: { by: 'one_per_setup', option: best, passedOver: rest } }
  }
  return { kind: 'choose', options: ranked.slice(0, SETUP_OPTIONS_MAX) }
}

/**
 * What a want says about a pick it made alone, naming what it passed over, as the answer and the
 * receipt both say it, or null when it passed over nothing. Each seller is named by `nameOf`,
 * which labels a test seller as a test business.
 */
export function pickedWords(picked: WantPicked, nameOf: (o: WantOption) => string): string | null {
  const n = picked.passedOver.length
  if (n === 0) return null
  const named = picked.passedOver.map((o) => `${nameOf(o)} at ${formatUsd(o.facts.total)}`)
  switch (picked.by) {
    case 'only':
      return null
    case 'dominant':
      return `${n === 1 ? '1 other costs' : `${n} others cost`} more, and none delivers sooner, cancels free for longer or holds less, so this agent passed over ${named.join(' and ')}.`
    case 'one_per_setup':
      return `Avow takes one booking a setup here, so this agent offers the best by agreed total and passed over ${named.join(' and ')}.`
    default:
      return pickedSentence(picked.pick, picked.by, named)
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

const quotes = (n: number) => `${n} firm quote${n === 1 ? '' : 's'}`

/** The sentence for the `n` firm quotes left standing in a setup Avow may hold, or none for none. */
export const leftStandingWords = (n: number): string[] =>
  n === 0
    ? []
    : [
        `Avow may still hold this setup, so this agent left the ${quotes(n)} it carries standing, and ${n === 1 ? 'it lapses by itself' : 'they lapse by themselves'} within minutes, unbooked.`,
      ]

/** `error` with `words` after its own, or as it is with none. Its cause keeps its reason code. */
export function withWords(error: unknown, words: readonly string[]): unknown {
  if (words.length === 0) return error
  const said = error instanceof Error ? error.message : String(error)
  const ended = /[.!?]$/.test(said) ? said : `${said}.`
  return new Error([ended, ...words].join(' '), { cause: error })
}

/**
 * What came of withdrawing the firm quotes the agent won't take, in one sentence, or none when it
 * withdrew nothing. An ask Avow couldn't withdraw lapses by itself, and the sentence says so.
 */
export function withdrawnWords(withdrawn: readonly WantWithdrawal[]): string[] {
  if (withdrawn.length === 0) return []
  const done = withdrawn.filter((w) => w.outcome.kind === 'withdrawn').length
  const left = withdrawn.length - done
  return [
    [
      done > 0 ? `This agent withdrew ${quotes(done)} it won't take.` : '',
      left > 0
        ? `Avow didn't take the withdrawal of ${quotes(left)}, so ${left === 1 ? 'it lapses by itself' : 'they lapse by themselves'} within minutes, unbooked.`
        : '',
    ]
      .filter((w) => w !== '')
      .join(' '),
  ]
}

import type { Due } from '../sandbox/sales-report.js'
import { dateWords, dayOf, momentWords, zoneWords } from '../sandbox/time-words.js'
import { listed } from '../sandbox/words.js'
import { type Allowance, pricesLeft, reservable } from './commitments-allowance.js'
import {
  cancelledLate,
  isComing,
  isOpen,
  isUnaccounted,
  LATE_UNSEEN,
  lateRecordedBy,
  type Row,
  type Telling,
} from './commitments-rows.js'
import { spoken } from './spoken.js'
import { usd } from './tool-answer.js'

/**
 * The one short answer to each question a person asks about what their agent committed them to,
 * written to that person and said aloud as it is, under 40 words whatever states the bookings are
 * in. Each says "I don't know" where a read failed, and never leaves that out for want of room.
 */

export interface Counted extends Telling {
  rows: readonly Row[]
  /** How many of the folder's records say nothing the agent can read on its business's lock. */
  unreadable: number
  /** How many of the folder's bookings another key funded, which aren't counted as this agent's. */
  otherKeys: number
  /** What the business sold through this agent and has to deliver, or null when unread. */
  sales: readonly Due[] | null
  allowance: Allowance
}

/** How many a sentence names before it counts the rest. */
const NAMED_MOST = 3

const bookings = (n: number) => `${n} booking${n === 1 ? '' : 's'}`
const count = (rows: readonly Row[], phase: Row['phase']) =>
  rows.filter((r) => r.phase === phase).length

/** A lead with as many of `items` as fit named after it, then with none. */
const naming = (lead: string, items: readonly string[]): string[] => {
  const most = Math.min(NAMED_MOST, items.length)
  const some = Array.from({ length: most }, (_, i) => most - i).map((n) =>
    n === items.length
      ? `${lead}, ${listed(items)}.`
      : `${lead}, ${items.slice(0, n).join(', ')} and ${items.length - n} more.`,
  )
  return [...some, `${lead}.`]
}

const said = (r: Row) => r.c.bought?.said ?? 'one with no record of what it is'

const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

/**
 * What's said of late cancellations among `rows`: how many Avow or the folder records, which is
 * their word and not the lock's, and whether any other may have been cancelled where nothing here can
 * see it.
 */
function lateSentence(rows: readonly Row[]): string[] {
  const recorded = rows.filter((r) => r.phase === 'cancelled')
  const unseen = rows.filter(
    (r) => r.phase === 'accepted' && cancelledLate(r.c) === 'unknown',
  ).length
  if (recorded.length > 0) {
    const kept = sentence(`${lateRecordedBy(recorded)} ${recorded.length} cancelled late`)
    return [unseen > 0 ? `${kept}. I can't see others.` : `${kept}.`]
  }
  if (unseen === 0) return []
  return [rows.length === 1 ? LATE_UNSEEN : "If you cancelled any late, I can't see that."]
}

/**
 * What an answer says of the folder's bookings another key funded, which it doesn't count. A person
 * who connected their agent again has a new key, and asks about both as one agent.
 */
const otherKeySentence = (n: number): (readonly string[])[] =>
  n === 0
    ? []
    : [
        [
          `This counts one agent key only. Another booked ${n} more, shown on its page in Avow's console.`,
          `Another key booked ${n} more, on its page in Avow's console.`,
          `Another key booked ${n}.`,
        ],
      ]

/** Where an earlier key's bookings are, for an agent with none, whose folder may be a new one. */
export const EARLIER_KEY_WORDS =
  "If you connected an agent before, what it booked is on its own page in Avow's console."

/** What the agent committed the person to that's still open. */
export function committedAnswer(a: Counted): string {
  const { rows, named, sales, otherKeys } = a
  const open = rows.filter(isOpen)
  const lost = rows.filter(isUnaccounted).length + a.unreadable
  const [charged, waiting, returning, ended] = (
    ['charge', 'waiting', 'returning', 'ended'] as const
  ).map((p) => count(rows, p)) as [number, number, number, number]
  const lead = `This agent has committed you to ${open.length} open booking${open.length === 1 ? '' : 's'}`
  const only = open.length === 1 ? open[0] : undefined
  const price = only && only.c.price !== null ? ` for ${usd(only.c.price)}` : ''
  const leads =
    open.length > 0
      ? [
          ...(only
            ? [`${lead}, ${said(only)}, recorded as from ${named.aloud(only.c.supplier)}${price}.`]
            : []),
          ...naming(lead, open.map(said)),
          `It has ${open.length} open booking${open.length === 1 ? '' : 's'}.`,
        ]
      : [
          lost > 0
            ? `I don't know whether this agent has committed you to anything still open, since I can't account for ${bookings(lost)}.`
            : rows.length > 0
              ? 'Nothing this agent booked is still open.'
              : `This agent's current key hasn't committed you to anything.`,
        ]
  return spoken(
    leads,
    [
      ...(open.length > 0 && lost > 0
        ? [`I don't know where ${lost} more ${lost === 1 ? 'stands' : 'stand'}.`]
        : []),
      ...(charged > 0
        ? [`${charged === 1 ? 'A seller' : 'Sellers'} reported a charge on ${charged}.`]
        : []),
      ...lateSentence(open),
      ...(sales === null ? ["I don't know what it sold."] : []),
      ...otherKeySentence(otherKeys),
      ...(rows.length === 0 && lost === 0 && otherKeys === 0 ? [EARLIER_KEY_WORDS] : []),
    ],
    [
      ...(waiting > 0
        ? [`${waiting} still ${waiting === 1 ? 'waits' : 'wait'} for a seller to accept.`]
        : []),
      ...(returning > 0 ? [`The reserve for ${returning} can go back to you.`] : []),
      ...(sales && sales.length > 0
        ? [
            `It also recorded ${sales.length} sale${sales.length === 1 ? '' : 's'} you still have to deliver.`,
          ]
        : []),
      ...(ended > 0 ? [`${ended} earlier ${ended === 1 ? 'one' : 'ones'} ended.`] : []),
    ],
  )
}

/** What's due on the person's tomorrow. */
export function dueAnswer(a: Counted): string {
  const { rows, unreadable, otherKeys, sales, now, offsetAt } = a
  const day = dayOf(now, offsetAt) + 1
  const tomorrow = `tomorrow, ${dateWords(day)} (${zoneWords(offsetAt(now))})`
  const falls = (due: bigint) => dayOf(due, offsetAt) === day
  const dated = rows.flatMap((r) => (isComing(r) && r.c.bought ? [{ r, bought: r.c.bought }] : []))
  const due = dated.filter((d) => falls(d.bought.due))
  const says = ({ r, bought }: (typeof dated)[number]) =>
    `${said(r)}, ${bought.dueIs === 'start' ? 'starting at' : 'due by'} ${momentWords(bought.due, offsetAt(bought.due))}`
  // One due on a day that isn't tomorrow is no question, even where the lock wasn't read.
  const lost =
    unreadable +
    rows.filter(
      (r) =>
        (isUnaccounted(r) || isComing(r)) &&
        (!r.c.bought || (isUnaccounted(r) && falls(r.c.bought.due))),
    ).length
  const waiting = due.filter((d) => d.r.phase === 'waiting').length
  // One recorded as cancelled late is no longer due, and only Avow or the folder says so.
  const cancelled = rows.filter(
    (r) => r.phase === 'cancelled' && r.c.bought !== null && falls(r.c.bought.due),
  )
  const owed = (sales ?? []).filter((s) => falls(s.deliverBy)).length
  const next = dated.find((d) => d.bought.due > now && !falls(d.bought.due))
  const sold = [
    ...(owed > 0 ? [`You deliver ${owed} sale${owed === 1 ? '' : 's'} then.`] : []),
    ...(sales === null ? ["I don't know its sales."] : []),
  ]
  if (due.length > 0) {
    return spoken(
      naming(
        `${bookings(due.length)} ${due.length === 1 ? 'is' : 'are'} due ${tomorrow}`,
        due.map(says),
      ),
      [
        ...(lost > 0 ? [`I don't know about ${lost} more.`] : []),
        ...(waiting > 0
          ? [`${waiting} still ${waiting === 1 ? 'awaits its seller' : 'await their sellers'}.`]
          : []),
        ...lateSentence([...due.map((d) => d.r), ...cancelled]),
        ...sold,
        ...otherKeySentence(otherKeys),
      ],
    )
  }
  const lead =
    lost > 0
      ? `I don't know whether ${bookings(lost)} ${lost === 1 ? 'is' : 'are'} due ${tomorrow}.`
      : `Nothing this agent booked is due ${tomorrow}.`
  // One recorded as cancelled late that the answer goes past is said, since the lock still holds it
  // as due then.
  const passed = rows.filter((r) => {
    const by = r.phase === 'cancelled' ? r.c.bought?.due : undefined
    return by !== undefined && by > now && (falls(by) || !next || by <= next.bought.due)
  })
  const after = next ? [next.r] : []
  const late = lateSentence([...after, ...passed])
  const skips = `This skips ${passed.length} ${lateRecordedBy(passed)} as cancelled late.`
  return spoken(
    next
      ? [
          `${lead} Next is ${says(next)}.`,
          `${lead} The next ${next.bought.dueIs === 'start' ? 'starts' : 'is due'} ${momentWords(next.bought.due, offsetAt(next.bought.due))}.`,
          lead,
        ]
      : [lead],
    [
      ...(passed.length > 0 ? [[[...lateSentence(after), skips].join(' '), ...late]] : late),
      ...sold,
      ...otherKeySentence(otherKeys),
    ],
  )
}

/** What the person can still cancel free, and until when. */
export function cancelAnswer(a: Counted): string {
  const { rows, unreadable, otherKeys, now, offsetAt } = a
  const free = rows
    .flatMap((r) =>
      isOpen(r) && r.c.cancellation?.kind === 'free' && r.c.cancellation.until > now
        ? [{ r, until: r.c.cancellation.until }]
        : [],
    )
    .sort((a, b) => (a.until < b.until ? -1 : a.until > b.until ? 1 : 0))
  const lost = unreadable + rows.filter(isUnaccounted).length
  const at = (unix: bigint) => momentWords(unix, offsetAt(unix))
  const first = free[0]
  if (!first) {
    return spoken(
      [
        lost > 0
          ? `I don't know whether anything can still be cancelled free, since I can't account for ${bookings(lost)}.`
          : 'Nothing this agent booked can still be cancelled free.',
      ],
      otherKeySentence(otherKeys),
    )
  }
  const lead = `You can still cancel ${bookings(free.length)} free`
  const named = naming(
    lead,
    free.map((f) => `${said(f.r)} until ${at(f.until)}`),
  ).slice(0, -1)
  return spoken(
    [...named, `${lead}, ${free.length === 1 ? '' : 'the first '}until ${at(first.until)}.`],
    [
      ...(lost > 0 ? [`I don't know about ${lost} more.`] : []),
      "You do that in Avow's console.",
      ...otherKeySentence(otherKeys),
    ],
  )
}

/**
 * What the lock holds for this agent's bookings, which is null and incomplete when any of them
 * couldn't be read, since a sum of the others would pass for the whole.
 */
export function heldFacts({ rows, unreadable }: Pick<Counted, 'rows' | 'unreadable'>) {
  const complete = unreadable === 0 && rows.every((r) => r.c.held !== null)
  const micros = rows.reduce((sum, r) => sum + Math.round((r.c.held ?? 0) * 1_000_000), 0)
  return { amount: complete ? micros / 1_000_000 : null, complete, from: 'lock' as const }
}

/** How much is held for this agent's bookings, and how much more it can reserve. */
export function heldAnswer(a: Counted): string {
  const { amount } = heldFacts(a)
  const lost = a.unreadable + a.rows.filter((r) => r.c.held === null).length
  const unknown = "I don't know how much your lock holds for this agent"
  const holds =
    amount === null
      ? [`${unknown}, since I can't account for ${bookings(lost)}.`, `${unknown}.`]
      : [`Your lock holds ${amount === 0 ? 'nothing' : usd(amount)} for this agent's bookings.`]
  const asks = a.allowance.at === 'open' && a.allowance.asksFirst
  return spoken(
    holds,
    [leftSentence(a.allowance), ...otherKeySentence(a.otherKeys)],
    asks ? ['Some or all bookings need your approval first.'] : [],
  )
}

function leftSentence(a: Allowance): string {
  switch (a.at) {
    case 'stopped':
      return 'It was stopped, so it can reserve nothing more.'
    case 'ended':
      return 'Its authority has ended, so it can reserve nothing more.'
    case 'unread':
      return "I don't know how much more it can reserve."
    case 'open': {
      const now = reservable(a)
      const prices = pricesLeft(a.period)
      if (now === 0) {
        if (a.business?.left === 0) {
          return "It can reserve nothing more, since your agents used up your business's weekly budget."
        }
        return prices === 0
          ? 'It can reserve nothing more, since its limit on prices is used up.'
          : 'It can reserve nothing more right now.'
      }
      // The day's limit is said only where it's the one that leaves the least.
      const today = a.dailyLeft === now && a.dailyLeft < a.left ? ' today' : ''
      const most = `It can reserve up to ${usd(now)} more${today}`
      // The business's budget is said only where it's what holds the price down.
      if (a.business && (a.period === null || (prices !== null && a.business.left < prices))) {
        return `${most}, at prices up to ${usd(a.business.left)}, all your agents have left of your weekly budget.`
      }
      if (a.period === null) return `${most}.`
      return prices === null
        ? `${most}, but I don't know how much its limit on prices still allows.`
        : `${most}, at prices up to ${usd(prices)} by ${a.period.from === 'avow' ? "Avow's" : 'its own'} count.`
    }
  }
}

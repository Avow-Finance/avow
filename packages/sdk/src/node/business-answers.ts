import { quotedText } from '@avow-finance/spec'
import type { BusinessBookingRecord } from '../sandbox/business-bookings.js'
import { clockWords, dateWords, dayOf, momentWords, zoneWords } from '../sandbox/time-words.js'
import type { Allowance } from './commitments-allowance.js'
import { leftSentence, naming } from './commitments-answers.js'
import {
  isComing,
  isOpen,
  isUnaccounted,
  type Phase,
  phaseOf,
  type Telling,
} from './commitments-rows.js'
import { spoken } from './spoken.js'
import { usd } from './tool-answer.js'

/**
 * The one short answer to each question a person asks about what all of their agents committed them
 * to, said aloud as it is, under 40 words. What couldn't be read, what Avow didn't list and what the
 * lock holds beyond the list are each said, and none of them is ever left out for want of room.
 */

export interface BusinessRow {
  c: BusinessBookingRecord
  phase: Phase
}

export interface BusinessCounted extends Pick<Telling, 'now' | 'offsetAt'> {
  rows: readonly BusinessRow[]
  more: boolean
  unlisted: number | null
  /** What this agent itself can still reserve. Nobody else's limits are read. */
  allowance: Allowance
}

/** The bookings in the order a sentence names them, the open ones by when they're due. */
export function businessRowsOf(records: readonly BusinessBookingRecord[], now: bigint) {
  const due = (r: BusinessRow) => r.c.bought?.due ?? null
  return records
    .map((c): BusinessRow => ({ c, phase: phaseOf(c, now) }))
    .sort((a, b) => {
      const rank = (r: BusinessRow) => (isOpen(r) ? 0 : r.phase === 'ended' ? 2 : 1)
      if (rank(a) !== rank(b)) return rank(a) - rank(b)
      const [x, y] = [due(a), due(b)]
      return x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1
    })
}

/**
 * How an answer names each agent: by its own name for itself in quotes, or by its key for one with
 * none. Two that go by one name each say the end of their key too, as after an agent connects again.
 */
export function agentNamer(rows: readonly BusinessRow[]): (r: BusinessRow) => string {
  const keys = new Map<string | null, Set<string>>()
  for (const { c } of rows) {
    keys.set(c.agent.name, (keys.get(c.agent.name) ?? new Set()).add(c.agent.key.toLowerCase()))
  }
  return ({ c: { agent } }) => {
    const end = `key ending ${agent.key.slice(-4)}`
    if (agent.name === null) return `the agent with the ${end}`
    const shared = (keys.get(agent.name)?.size ?? 0) > 1
    return shared ? `${quotedText(agent.name)} (${end})` : quotedText(agent.name)
  }
}

const bookings = (n: number) => `${n} booking${n === 1 ? '' : 's'}`
const said = (r: BusinessRow) => r.c.bought?.said ?? "one whose details I can't see"

/** What the answer can't account for, which it always says. */
function unknowns({ rows, more, unlisted }: BusinessCounted): string[] {
  const lost = rows.filter(isUnaccounted).length
  return [
    ...(lost > 0 ? [`I don't know where ${lost} more ${lost === 1 ? 'stands' : 'stand'}.`] : []),
    ...(more ? ["There are more I couldn't read."] : []),
    ...(unlisted ? [`Your lock holds ${usd(unlisted)} more that I can't account for.`] : []),
    ...(unlisted === null && !more && lost === 0
      ? ["I couldn't check this against your lock."]
      : []),
  ]
}

const lateWords = (rows: readonly BusinessRow[]): string[] => {
  const late = rows.filter((r) => r.phase === 'cancelled').length
  return late > 0 ? [`Avow recorded ${late} cancelled late.`] : []
}

/** Whether nothing was left out, so an answer may say there's nothing. */
const isWhole = (a: BusinessCounted) =>
  !a.more && a.unlisted === 0 && !a.rows.some((r) => isUnaccounted(r))

/** What the business's agents committed the person to that's still open. */
export function businessCommitted(a: BusinessCounted): string {
  const { rows, offsetAt } = a
  const open = rows.filter(isOpen)
  const name = agentNamer(rows)
  const each = new Map<string, number>()
  for (const r of open) each.set(name(r), (each.get(name(r)) ?? 0) + 1)
  const charged = open.filter((r) => r.phase === 'charge').length
  const musts = [
    ...unknowns(a),
    ...(charged > 0 ? [`Sellers reported a charge on ${charged}.`] : []),
    ...lateWords(open),
  ]
  if (open.length === 0) {
    return spoken(
      [
        isWhole(a)
          ? 'Nothing your agents booked is still open.'
          : "I can't say that nothing your agents booked is still open.",
      ],
      musts,
    )
  }
  const n = `${open.length} open booking${open.length === 1 ? '' : 's'}`
  const by = [...each].sort((x, y) => y[1] - x[1]).map(([who, count]) => `${count} by ${who}`)
  const lead =
    each.size === 1
      ? `${sentenceStart([...each.keys()][0] as string)} has committed you to ${n}`
      : `${each.size} agents have committed you to ${n}`
  const whole =
    each.size === 1
      ? `${lead}.`
      : by.length <= 3
        ? `${lead}, ${by.slice(0, -1).join(', ')} and ${by.at(-1)}.`
        : `${lead}.`
  const next = open.find((r) => isComing(r) && r.c.bought && r.c.bought.due > a.now)
  const due = next?.c.bought
  const nextWords =
    next && due
      ? ` The next due is ${said(next)} from ${name(next)}, ${momentWords(due.due, offsetAt(due.due))}.`
      : ''
  return spoken([whole + nextWords, `${lead}.${nextWords}`, whole, `Your agents have ${n}.`], musts)
}

const sentenceStart = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

/** What's due on the person's tomorrow, from any of their agents. */
export function businessDue(a: BusinessCounted): string {
  const { rows, now, offsetAt } = a
  const day = dayOf(now, offsetAt) + 1
  const tomorrow = `tomorrow, ${dateWords(day)} (${zoneWords(offsetAt(now))})`
  const falls = (r: BusinessRow) => r.c.bought !== null && dayOf(r.c.bought.due, offsetAt) === day
  const due = rows.filter((r) => isComing(r) && falls(r))
  const unseen = rows.filter((r) => isComing(r) && r.c.bought === null).length
  const name = agentNamer(rows)
  const says = (r: BusinessRow) => {
    const b = r.c.bought as NonNullable<BusinessBookingRecord['bought']>
    const when = `${b.dueIs === 'start' ? 'at' : 'by'} ${clockWords(b.due, offsetAt(b.due))}`
    return `${said(r)} from ${name(r)} ${when}`
  }
  const musts = [
    ...unknowns(a),
    ...(unseen > 0 ? [`I can't see when ${unseen} ${unseen === 1 ? 'is' : 'are'} due.`] : []),
    ...lateWords(rows.filter((r) => r.phase === 'cancelled' && falls(r))),
  ]
  if (due.length > 0) {
    const lead = `${bookings(due.length)} ${due.length === 1 ? 'is' : 'are'} due ${tomorrow}`
    return spoken([...naming(lead, due.map(says)), `${due.length} due ${tomorrow}.`], musts)
  }
  return spoken(
    [
      isWhole(a) && unseen === 0
        ? `Nothing your agents booked is due ${tomorrow}.`
        : `I see nothing due ${tomorrow}.`,
    ],
    musts,
  )
}

/** What the person can still cancel free, and until when, whichever agent booked it. */
export function businessCancel(a: BusinessCounted): string {
  const { rows, now, offsetAt } = a
  const free = rows
    .flatMap((r) =>
      isOpen(r) && r.c.cancellation?.kind === 'free' && r.c.cancellation.until > now
        ? [{ r, until: r.c.cancellation.until }]
        : [],
    )
    .sort((x, y) => (x.until < y.until ? -1 : x.until > y.until ? 1 : 0))
  const first = free[0]
  if (!first) {
    return spoken(
      [
        isWhole(a)
          ? 'Nothing your agents booked can still be cancelled free.'
          : 'I see nothing that can still be cancelled free.',
      ],
      unknowns(a),
    )
  }
  const lead = `You can still cancel ${bookings(free.length)} free`
  const until = momentWords(first.until, offsetAt(first.until))
  const which = `${said(first.r)} from ${agentNamer(rows)(first.r)}`
  return spoken(
    [
      free.length === 1
        ? `${lead}, ${which}, until ${until}.`
        : `${lead}. The first is ${which}, until ${until}.`,
      `${lead}, ${free.length === 1 ? '' : 'the first '}until ${until}.`,
    ],
    [...unknowns(a), "You do that in Avow's console."],
  )
}

/**
 * What the lock holds for every agent's bookings, or null where a sum would pass for the whole: a
 * booking or part of the list wasn't read, or the lock's balance wasn't there to check it against.
 */
export function businessHeld({
  rows,
  more,
  unlisted,
}: Pick<BusinessCounted, 'rows' | 'more' | 'unlisted'>): number | null {
  if (more || unlisted === null || rows.some((r) => r.c.held === null)) return null
  return rows.reduce((sum, r) => sum + Math.round((r.c.held ?? 0) * 1_000_000), 0) / 1_000_000
}

/** How much is held for every agent's bookings, and how much more this agent alone can reserve. */
export function businessHeldAndLeft(a: BusinessCounted): string {
  const held = businessHeld(a)
  return spoken(
    [
      held === null
        ? "I couldn't read how much your lock holds for all your agents."
        : held === 0 && a.unlisted
          ? `Your lock holds ${usd(a.unlisted)} that I can't account for.`
          : `Your lock holds ${held === 0 ? 'nothing' : usd(held)} for your agents' bookings.`,
    ],
    [
      ...(held && a.unlisted ? [`It holds ${usd(a.unlisted)} more that I can't account for.`] : []),
      leftSentence(a.allowance, 'This agent'),
    ],
    ["I can't see what your other agents have left."],
  )
}

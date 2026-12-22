import { wireFacts } from '../json-facts.js'
import type { SandboxCommitmentRecord } from '../sandbox/agent.js'
import { beforeCancelWords, type CancellationStanding } from '../sandbox/cancellation.js'
import { toDollars } from '../sandbox/terms.js'
import { dayOf, momentWords, type OffsetAt } from '../sandbox/time-words.js'
import type { Namer } from './business-words.js'
import { usd } from './tool-answer.js'

/**
 * Each commitment as the `commitments` tool lists it: where it stands on the lock, then what this
 * agent's folder alone says of it, its seller, price and reason among them.
 */

/** The moment and the clock an answer is given at, and how it names a business. */
export interface Telling {
  now: bigint
  offsetAt: OffsetAt
  named: Namer
}

/**
 * Where a commitment stands for the person. `waiting` and `accepted` are open, and so is one with a
 * `charge` reported. One is `cancelled` when this agent cancelled it late, which leaves the lock's
 * state as it was. A `returning` one's reserve can go back now, since its seller let the acceptance
 * deadline pass or its release date came. `absent` is one the lock holds nothing for.
 */
export type Phase =
  | 'waiting'
  | 'accepted'
  | 'charge'
  | 'cancelled'
  | 'returning'
  | 'ended'
  | 'absent'
  | 'unread'

export interface Row {
  c: SandboxCommitmentRecord
  phase: Phase
}

export const isOpen = (r: Row): boolean =>
  r.phase === 'waiting' || r.phase === 'accepted' || r.phase === 'charge'

/** Whether nothing says where the commitment stands. */
export const isUnaccounted = (r: Row): boolean => r.phase === 'unread' || r.phase === 'absent'

/** Whether a commitment can still be delivered, so its due date still counts. */
export const isComing = (r: Row): boolean => r.phase === 'waiting' || r.phase === 'accepted'

function phaseOf(c: SandboxCommitmentRecord, now: bigint): Phase {
  switch (c.state) {
    case 'unread':
      return 'unread'
    case 'none':
      return 'absent'
    case 'reserved':
      // The lock refuses an acceptance from the deadline's own second on.
      return c.acceptBy !== null && now >= c.acceptBy ? 'returning' : 'waiting'
    case 'accepted':
      if (c.reported) return 'charge'
      if (c.releaseDate !== null && now >= c.releaseDate) return 'returning'
      return c.cancelledAt === null ? 'accepted' : 'cancelled'
    case 'charge_pending':
    case 'paused':
      return 'charge'
    case 'released':
    case 'charged':
    case 'resolved':
      return 'ended'
  }
}

/** The records in the order an answer gives them: open ones by when they're due, then the newest. */
export const rowsOf = (records: readonly SandboxCommitmentRecord[], now: bigint): Row[] =>
  records.map((c): Row => ({ c, phase: phaseOf(c, now) })).sort(byStanding)

function byStanding(a: Row, b: Row): number {
  const rank = (r: Row) => (isOpen(r) ? 0 : r.phase === 'ended' ? 2 : 1)
  if (rank(a) !== rank(b)) return rank(a) - rank(b)
  if (rank(a) === 0) {
    const [x, y] = [a.c.bought?.due ?? null, b.c.bought?.due ?? null]
    if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1
  }
  return a.c.madeAt > b.c.madeAt ? -1 : a.c.madeAt < b.c.madeAt ? 1 : 0
}

/**
 * Whether the business cancelled a commitment late. Avow records one, which the lock doesn't show,
 * so once free cancellation of an accepted booking is over, only this agent's own record can say
 * yes, and nothing here can say no.
 */
export function cancelledLate(r: Row): 'yes' | 'no' | 'unknown' {
  if (r.c.cancelledAt !== null) return 'yes'
  return r.c.state === 'reserved' || r.c.cancellation?.kind === 'free' ? 'no' : 'unknown'
}

/** Where a commitment stands on the lock, opening with the lock's own word for its state. */
function standsWords({ c, phase }: Row): string {
  switch (c.state) {
    case 'unread':
      return "I couldn't read it on the lock just now, so I don't know where it stands."
    case 'none':
      return "The lock holds nothing for it, and I don't know what became of it."
    case 'reserved':
      return phase === 'returning'
        ? "On the lock it's reserved, and its seller didn't accept in time, so the reserve can go back to your business."
        : "On the lock it's reserved, and its seller hasn't accepted yet."
    case 'accepted':
      return phase === 'charge'
        ? "On the lock it's accepted, with a charge its seller reported."
        : "On the lock it's accepted by its seller."
    case 'charge_pending':
      return "On the lock it's charge pending, for a charge its seller reported and Avow confirmed."
    case 'paused':
      return "On the lock it's paused, with a reported charge waiting for a ruling."
    case 'released':
      return "On the lock it's released, and its reserve went back to your business."
    case 'charged':
      return "On the lock it's charged, and its seller was paid the charge."
    case 'resolved':
      return "On the lock it's resolved, by a ruling on its charge or by the terms' default."
  }
}

/** What the lock holds for a commitment, and when that goes back while nothing is charged. */
function heldWords({ c, phase }: Row, at: (unix: bigint) => string): string[] {
  if (!c.held) return []
  const { releaseDate } = c
  const back =
    releaseDate === null || c.state !== 'accepted' || phase === 'charge'
      ? ''
      : phase === 'returning'
        ? ` Its release date passed at ${at(releaseDate)}, so the reserve can go back to your business now.`
        : ` The reserve comes back at ${at(releaseDate)} if nothing is charged.`
  return [`It holds ${usd(c.held)}.${back}`]
}

/** When a commitment is due, as a row says it. */
const dueWords = (b: NonNullable<SandboxCommitmentRecord['bought']>, at: string) =>
  b.dueIs === 'start' ? `It starts at ${at}.` : `It's due by ${at}.`

const NO_REASON =
  "This agent's folder holds no reason for choosing this seller, so I don't know why."

/** One commitment, what the lock shows of it first and then what the folder says. */
export function rowLine(r: Row, { offsetAt, named }: Telling): string {
  const { c, phase } = r
  const at = (unix: bigint) => momentWords(unix, offsetAt(unix))
  const cancel =
    c.cancellation && isOpen(r) && phase !== 'charge' ? beforeCancelWords(c.cancellation, at) : null
  const price = c.price === null ? '' : ` for a price of ${usd(c.price)}`
  const reserve = c.state === 'unread' ? ` with ${usd(c.amount)} reserved` : ''
  return [
    c.bought ? `${c.bought.said}.` : "A booking whose record doesn't say what was bought.",
    standsWords(r),
    ...heldWords(r, at),
    ...(cancel ? [cancel] : []),
    ...(isComing(r) && c.bought ? [dueWords(c.bought, at(c.bought.due))] : []),
    `This agent's folder says it booked this from ${named.aloud(c.supplier)} at ${at(c.madeAt)}${price}${reserve}${c.current ? '' : ', under an earlier authority'}.`,
    ...(c.cancelledAt === null
      ? []
      : [`This agent's folder says it was cancelled late at ${at(c.cancelledAt)}.`]),
    c.chosen ?? NO_REASON,
  ].join(' ')
}

/** One commitment as the structured answer gives it. */
export function rowFacts(r: Row, { now, offsetAt, named }: Telling) {
  const { c, phase } = r
  const { bought } = c
  const waits = phase === 'waiting' || phase === 'accepted' || phase === 'cancelled'
  return {
    amount: c.amount,
    supplier: c.supplier,
    supplierName: named.testName(c.supplier) ?? null,
    testBusiness: named.testName(c.supplier) !== undefined,
    state: c.state,
    chargeReported: c.reported,
    cancelledLate: cancelledLate(r),
    open: isUnaccounted(r) ? null : isOpen(r),
    held: c.held,
    current: c.current,
    madeAt: Number(c.madeAt),
    /** When the reserve goes back with nothing charged, while it still waits on that. */
    releaseDate: waits && c.releaseDate !== null ? Number(c.releaseDate) : null,
    cancellation: cancelFacts(c.cancellation),
    bought: bought && {
      item: bought.name,
      quantity: bought.quantity,
      due: Number(bought.due),
      dueIs: bought.dueIs,
      dueAt: momentWords(bought.due, offsetAt(bought.due)),
      /** Days until it's due in the person's zone, or null once nothing of it is known to be due. */
      dueInDays: isComing(r) ? dayOf(bought.due, offsetAt) - dayOf(now, offsetAt) : null,
      matches: isUnaccounted(r) ? ('folder' as const) : ('lock' as const),
    },
    price: c.price,
    whyThisSeller: c.chosen,
    /** Which facts the lock holds, and which only this agent's folder does. */
    fromLock: [
      'state',
      'chargeReported',
      'held',
      'releaseDate',
      'cancellation',
      ...(isUnaccounted(r) ? [] : ['amount']),
    ],
    fromFolder: [
      'supplier',
      'madeAt',
      'price',
      'whyThisSeller',
      'cancelledLate',
      ...(isUnaccounted(r) ? ['amount'] : []),
    ],
    reference: wireFacts(c.reference),
    link: c.link,
    receipt: c.receipt,
  }
}

/** What cancelling one commitment costs now, as the structured answer gives it. */
function cancelFacts(s: CancellationStanding | null) {
  if (!s) return null
  switch (s.kind) {
    case 'free':
      return { standing: s.kind, until: Number(s.until) }
    case 'late':
      return { standing: s.kind, until: Number(s.until), mostCharge: toDollars(s.most) }
    case 'too_late':
      return { standing: s.kind, noShow: toDollars(s.noShow) }
    case 'closed':
      return { standing: s.kind }
  }
}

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
 * `charge` reported. One is `cancelled` when Avow, or this agent's folder, says it was cancelled
 * late. The lock still holds it as accepted, so it stays open and is only said as that record. A
 * `returning` one's reserve can go back now, since its seller let the acceptance deadline pass or its
 * release date came. `absent` is one the lock holds nothing for.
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

export const isOpen = (r: Pick<Row, 'phase'>): boolean =>
  r.phase === 'waiting' || r.phase === 'accepted' || r.phase === 'charge' || r.phase === 'cancelled'

/** Whether nothing says where the commitment stands. */
export const isUnaccounted = (r: Pick<Row, 'phase'>): boolean =>
  r.phase === 'unread' || r.phase === 'absent'

/** Whether a commitment can still be delivered, so its due date still counts. */
export const isComing = (r: Pick<Row, 'phase'>): boolean =>
  r.phase === 'waiting' || r.phase === 'accepted'

/** What a booking's phase rests on, whichever agent made it. */
export type Standing = Pick<
  SandboxCommitmentRecord,
  'state' | 'acceptBy' | 'reported' | 'releaseDate' | 'cancellation' | 'lateCancellation'
>

export function phaseOf(c: Standing, now: bigint): Phase {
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
      return cancelledLate(c) === 'yes' ? 'cancelled' : 'accepted'
    case 'charge_pending':
    case 'paused':
      return 'charge'
    case 'released':
    case 'charged':
    case 'resolved':
      return 'ended'
  }
}

/** The records in the order a sentence names them: open ones by when they're due, then the newest. */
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
 * so once free cancellation of an accepted booking is over, only Avow's answer can say no, and only
 * that or the folder's record can say yes. Before then a cancellation would be on the lock, whatever
 * the folder says.
 */
export function cancelledLate(c: Standing): 'yes' | 'no' | 'unknown' {
  if (c.state === 'reserved' || c.cancellation?.kind === 'free') return 'no'
  const { seen } = c.lateCancellation
  return seen === 'cancelled' ? 'yes' : seen === 'none' ? 'no' : 'unknown'
}

/** Whether Avow, asked for this answer, said if the commitment was cancelled late. */
const avowSaid = ({ lateCancellation: late }: SandboxCommitmentRecord): boolean =>
  late.seen === 'none' || (late.seen === 'cancelled' && late.from === 'avow')

/** Whose record says the bookings in `rows` were cancelled late, with its verb. */
export function lateRecordedBy(rows: readonly Row[]): string {
  const avow = rows.filter((r) => avowSaid(r.c)).length
  if (avow === rows.length) return 'Avow recorded'
  return avow === 0 ? 'its folder records' : 'the records show'
}

/** What an answer says of an open booking that may have been cancelled late, which it can't see. */
export const LATE_UNSEEN = "If you cancelled it late, I can't see that."

/** A place in the list an answer pages through, as `next` gives it and `after` takes it. */
const PLACE = /^(current|ended)-(0x[0-9a-f]{64})$/

const placeOf = (r: Row): string =>
  `${r.phase === 'ended' ? 'ended' : 'current'}-${r.c.reference.commitmentId.toLowerCase()}`

const isNewer = (a: Row, b: Row) =>
  a.c.madeAt !== b.c.madeAt
    ? a.c.madeAt > b.c.madeAt
    : a.c.reference.commitmentId.toLowerCase() > b.c.reference.commitmentId.toLowerCase()

/**
 * One page of the list, after the place `after` names, with the place to read on from. What hasn't
 * ended comes first and what has ended last, each with the newest first. A booking only ever moves
 * from the first part to the last, and where it stands in either never changes, so reading on lists
 * every booking still open however many end between two calls. One that ends meanwhile can come twice.
 */
export function pageOf(
  rows: readonly Row[],
  after: string | null,
  size: number,
): { shown: Row[]; more: number; next: string | null } {
  const newest = [...rows].sort((a, b) => (isNewer(a, b) ? -1 : 1))
  const current = newest.filter((r) => r.phase !== 'ended')
  const ended = newest.filter((r) => r.phase === 'ended')
  const left = (() => {
    if (after === null) return [...current, ...ended]
    const [, part, id] = PLACE.exec(after) ?? []
    const last = rows.find((r) => r.c.reference.commitmentId.toLowerCase() === id)
    if (!last) {
      throw new RangeError(
        'after has to be the place an earlier answer gave in next. Leave it out to read from the start.',
      )
    }
    const older = (part: readonly Row[]) => part.filter((r) => isNewer(last, r))
    return part === 'ended' ? older(ended) : [...older(current), ...ended]
  })()
  const shown = left.slice(0, size)
  const more = left.length - shown.length
  // The place is the part each row was listed in, so one that ends later still reads on from there.
  const end = shown.at(-1)
  return { shown, more, next: more > 0 && end ? placeOf(end) : null }
}

/** Where a commitment stands on the lock, opening with the lock's own word for its state. */
export function standsWords({ c, phase }: { c: Pick<Standing, 'state'>; phase: Phase }): string {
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
  const late = c.lateCancellation
  const at = (unix: bigint) => momentWords(unix, offsetAt(unix))
  const cancel = c.cancellation && isComing(r) ? beforeCancelWords(c.cancellation, at) : null
  const price = c.price === null ? '' : ` for a price of ${usd(c.price)}`
  const reserve = c.state === 'unread' ? ` with ${usd(c.amount)} reserved` : ''
  return [
    c.bought ? `${c.bought.said}.` : "A booking whose record doesn't say what was bought.",
    standsWords(r),
    ...heldWords(r, at),
    ...(cancel ? [cancel] : []),
    ...(isComing(r) && c.bought ? [dueWords(c.bought, at(c.bought.due))] : []),
    `This agent's folder says it booked this from ${named.aloud(c.supplier)} at ${at(c.madeAt)}${price}${reserve}${c.current ? '' : ', under an earlier authority'}.`,
    ...(late.seen === 'cancelled' && cancelledLate(c) === 'yes'
      ? [
          late.from === 'avow'
            ? `Avow recorded it as cancelled late at ${at(late.at)}.`
            : `This agent's folder says it was cancelled late at ${at(late.at)}.`,
        ]
      : []),
    ...(phase === 'accepted' && cancelledLate(c) === 'unknown' ? [LATE_UNSEEN] : []),
    c.chosen ?? NO_REASON,
  ].join(' ')
}

/** One commitment as the structured answer gives it. */
export function rowFacts(r: Row, { now, offsetAt, named }: Telling) {
  const { c, phase } = r
  const { bought } = c
  const waits = isOpen(r) && phase !== 'charge'
  return {
    amount: c.amount,
    supplier: c.supplier,
    supplierName: named.testName(c.supplier) ?? null,
    testBusiness: named.testName(c.supplier) !== undefined,
    state: c.state,
    chargeReported: c.reported,
    cancelledLate: cancelledLate(c),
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
    /** Which facts the lock holds, which Avow told of, and which only this agent's folder does. */
    fromLock: [
      'state',
      'chargeReported',
      'held',
      'releaseDate',
      'cancellation',
      ...(isUnaccounted(r) ? [] : ['amount']),
    ],
    fromAvow: avowSaid(c) ? ['cancelledLate'] : [],
    fromFolder: [
      'supplier',
      'madeAt',
      'price',
      'whyThisSeller',
      ...(avowSaid(c) ? [] : ['cancelledLate']),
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

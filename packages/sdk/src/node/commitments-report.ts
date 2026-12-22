import { formatPeriod } from '@avow-finance/spec'
import { type JsonFacts, wireFacts } from '../json-facts.js'
import type { SandboxAgent, SandboxCommitmentRecord } from '../sandbox/agent.js'
import { beforeCancelWords, type CancellationStanding } from '../sandbox/cancellation.js'
import type { Due } from '../sandbox/sales-report.js'
import { toDollars } from '../sandbox/terms.js'
import { dateWords, dayOf, momentWords, type OffsetAt, zoneWords } from '../sandbox/time-words.js'
import { listed } from '../sandbox/words.js'
import type { Namer } from './business-words.js'
import { type ToolAnswer, usd } from './tool-answer.js'

/**
 * What the `commitments` tool answers when a person asks what their agent committed them to. It
 * opens with one sentence for each question a person asks, written to that person so a model says
 * it as it is: what is committed, what's due tomorrow, what still cancels free, and how much is held
 * and left. Then comes each commitment, with why its seller was chosen. Every sentence keeps what the
 * lock shows apart from what this agent's folder says, and says "I don't know" where a read failed.
 */

/** What the agent can still reserve, or why nothing says so. */
export type Allowance =
  /** The business revoked the agent's key, for good. */
  | { at: 'stopped' }
  | { at: 'ended'; until: bigint }
  /** The mandate, the lock or the keychain couldn't be read. */
  | { at: 'unread' }
  | {
      at: 'open'
      until: bigint
      /** The most the mandate lets it hold at once, and what's free of that, in dollars. */
      atOnce: number
      left: number
      /** What its key can still move, in dollars, today and under a one-time limit, or null for none. */
      dailyLeft: number | null
      oneTimeLeft: number | null
      /** The mandate's limit on prices over a period, with what the folder counts against it. */
      period: { limit: number; periodSeconds: bigint; committed: number | null } | null
      /** Whether a person approves some or all of its bookings first. */
      asksFirst: boolean
    }

/** Reads what the agent can still reserve. A read that fails answers `unread`, never a figure. */
export async function readAllowance(
  agent: SandboxAgent,
  stopped: boolean,
  now: bigint,
): Promise<Allowance> {
  if (stopped) return { at: 'stopped' }
  try {
    if ((await agent.limitsProblem()) !== null) return { at: 'unread' }
    const { until } = await agent.limits()
    if (now >= until) return { at: 'ended', until }
    const [left, dailyLeft, oneTimeLeft, committed] = await Promise.all([
      agent.left(),
      agent.dailyLeft(),
      agent.oneTimeLeft(),
      agent.committedInPeriod(),
    ])
    const period = agent.pricePeriodLimit
    return {
      at: 'open',
      until,
      atOnce: agent.authority,
      left,
      dailyLeft,
      oneTimeLeft,
      period: period && { ...period, committed },
      asksFirst: agent.mandate.message.approvalRule.kind !== 'never',
    }
  } catch {
    return { at: 'unread' }
  }
}

/** The most the agent can reserve now, in dollars, under whichever limit leaves the least. */
const reservable = (a: Extract<Allowance, { at: 'open' }>): number =>
  Math.min(a.left, a.dailyLeft ?? a.left, a.oneTimeLeft ?? a.left)

export interface CommitmentsAsked {
  records: readonly SandboxCommitmentRecord[]
  /** How many of the folder's records of commitments don't read as one. */
  unreadable: number
  /** What the business sold through this agent and has to deliver, or null when unread. */
  sales: readonly Due[] | null
  allowance: Allowance
  now: bigint
  offsetAt: OffsetAt
  /** Whether the person's zone is known. Without it every day and time is said in UTC. */
  zoneKnown: boolean
  named: Namer
  /** The console link where the person stops this agent. */
  stop: string
}

/**
 * Where a commitment stands for the person at `now`. `waiting` and `accepted` are open, and so is
 * one with a `charge` reported. A `missed` one is on its way back, since its seller let the
 * acceptance deadline pass. `absent` is one the folder recorded and the lock holds nothing for.
 */
type Phase = 'waiting' | 'accepted' | 'charge' | 'missed' | 'ended' | 'absent' | 'unread'

function phaseOf(c: SandboxCommitmentRecord, now: bigint): Phase {
  switch (c.state) {
    case 'unread':
      return 'unread'
    case 'none':
      return 'absent'
    case 'reserved':
      return c.acceptBy !== null && now > c.acceptBy ? 'missed' : 'waiting'
    case 'accepted':
      return c.reported ? 'charge' : 'accepted'
    case 'charge_pending':
    case 'paused':
      return 'charge'
    case 'released':
    case 'charged':
    case 'resolved':
      return 'ended'
  }
}

const OPEN: readonly Phase[] = ['waiting', 'accepted', 'charge']

/** Where a commitment stands on the lock, opening with the lock's own word for its state. */
function standsWords({ c, phase }: Pick<Row, 'c' | 'phase'>): string {
  switch (c.state) {
    case 'unread':
      return "I couldn't read it on the lock just now, so I don't know where it stands."
    case 'none':
      return "The lock holds nothing for it, and I don't know what became of it."
    case 'reserved':
      return phase === 'missed'
        ? "On the lock it's reserved, and its seller didn't accept in time, so the reserve goes back to your business."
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

/** How many a sentence names before it counts the rest. */
const NAMED_MOST = 3
/** How many ended commitments the text lists, newest first. The structured answer has them all. */
const ENDED_MOST = 5

const some = (words: readonly string[]) =>
  words.length > NAMED_MOST
    ? `${words.slice(0, NAMED_MOST).join(', ')} and ${words.length - NAMED_MOST} more`
    : listed(words)

const bookings = (n: number) => `${n} booking${n === 1 ? '' : 's'}`

interface Row {
  c: SandboxCommitmentRecord
  phase: Phase
  /** What was bought and from whom, as a sentence names it. */
  said: string
}

/** The answer to `commitments`, from what was read. It reads nothing and asks nothing. */
export function commitmentsReport(asked: CommitmentsAsked): ToolAnswer {
  const { now, offsetAt, named, sales, allowance } = asked
  const at = (unix: bigint) => momentWords(unix, offsetAt(unix))
  const seller = (id: string) => named.testName(id) ?? named.name(id)
  const rows = asked.records
    .map((c): Row => {
      const from = seller(c.supplier)
      return {
        c,
        phase: phaseOf(c, now),
        said: c.bought ? `${c.bought.said} from ${from}` : `a booking with ${from}`,
      }
    })
    .sort(byStanding)
  const answers = {
    committed: committedSentence(rows, asked),
    dueTomorrow: dueSentence(rows, asked),
    cancelFree: cancelSentence(rows, asked),
    heldAndLeft: heldSentence(rows, asked),
  }
  const ended = rows.filter((r) => r.phase === 'ended')
  const shown = rows.filter((r) => r.phase !== 'ended' || ended.indexOf(r) < ENDED_MOST)
  const text = [
    ...Object.values(answers),
    THIS_AGENT_ONLY,
    ...(allowance.at === 'stopped' ? [] : [`Your person can stop this agent at ${asked.stop}`]),
    ...(asked.zoneKnown ? [] : [ZONE_UNKNOWN]),
    ...shown.map((r) => rowLine(r, at)),
    ...(ended.length > ENDED_MOST
      ? [`${ended.length - ENDED_MOST} more ended, which the structured answer lists.`]
      : []),
    ...(rows.length === 0 ? [] : [WHERE_FROM]),
    ...named.words(),
  ].join('\n')
  const structured = {
    answers,
    covers: 'this_agent' as const,
    now: Number(now),
    timeZone: zoneWords(offsetAt(now)),
    unread: rows.filter((r) => r.phase === 'unread').length,
    unreadableRecords: asked.unreadable,
    held: heldFacts(rows),
    allowance: allowanceFacts(allowance),
    commitments: rows.map((r) => rowFacts(r, asked)),
    toDeliver:
      sales?.map((s) => ({
        order: s.orderId,
        item: s.item,
        quantity: s.units,
        price: toDollars(s.price),
        deliverBy: Number(s.deliverBy),
        from: 'folder' as const,
      })) ?? null,
    stop: asked.stop,
  } satisfies JsonFacts
  return { text, structured, isError: false }
}

/** Open commitments first, the soonest due leading, then the rest with the newest first. */
function byStanding(a: Row, b: Row): number {
  const open = (r: Row) => (OPEN.includes(r.phase) ? 0 : r.phase === 'ended' ? 2 : 1)
  if (open(a) !== open(b)) return open(a) - open(b)
  if (open(a) === 0) {
    const due = (r: Row) => r.c.bought?.due ?? null
    const [x, y] = [due(a), due(b)]
    if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1
  }
  return a.c.madeAt > b.c.madeAt ? -1 : a.c.madeAt < b.c.madeAt ? 1 : 0
}

const THIS_AGENT_ONLY =
  "This covers this agent alone. It can't read what another agent of your business or one of its own workers booked, so ask each of those."

const ZONE_UNKNOWN =
  "Times and days here are in UTC, since nobody gave this agent your person's time zone. Call commitments again with timeZone to read tomorrow as their day."

const WHERE_FROM =
  "The lock shows each state, what's held, when cancelling is free and when a reserve comes back. This agent's folder holds the price, when it booked and why it chose a seller, and its copy of what was bought is shown only when it matches the lock's terms hash. Avow keeps its own record of a late cancellation, which the lock doesn't show and this answer can't."

function committedSentence(rows: readonly Row[], asked: CommitmentsAsked): string {
  const open = rows.filter((r) => OPEN.includes(r.phase))
  const count = (p: Phase) => rows.filter((r) => r.phase === p).length
  const said = open.map(({ c, phase, said }) => {
    const price = c.price === null ? `with ${usd(c.amount)} reserved` : `for ${usd(c.price)}`
    const still =
      phase === 'waiting'
        ? ", which its seller hasn't accepted yet"
        : phase === 'charge'
          ? ', where its seller reported a charge'
          : ''
    return `${said} ${price}${still}`
  })
  const ended = count('ended')
  const sales = asked.sales ?? []
  const uncertain = count('unread') + count('absent') + asked.unreadable > 0
  return [
    open.length > 0
      ? `This agent has committed you to ${bookings(open.length)} still open, ${some(said)}.`
      : uncertain
        ? 'I can confirm no open booking by this agent.'
        : rows.length > 0
          ? 'Nothing this agent booked is still open.'
          : "This agent hasn't committed you to anything.",
    ...(ended > 0 ? [`${ended} earlier ${ended === 1 ? 'one has' : 'ones have'} ended.`] : []),
    ...(count('missed') > 0
      ? [
          `${count('missed')} ${open.length > 0 ? 'more ' : ''}${count('missed') === 1 ? "wasn't" : "weren't"} accepted in time, so what's reserved for ${count('missed') === 1 ? 'it' : 'them'} goes back to your business.`,
        ]
      : []),
    ...(count('unread') > 0
      ? [
          `I couldn't read ${count('unread')} ${open.length > 0 ? 'more ' : ''}on the lock just now, so I don't know where ${count('unread') === 1 ? 'it stands' : 'they stand'}.`,
        ]
      : []),
    ...(count('absent') > 0
      ? [
          `The lock holds nothing for ${count('absent')} this agent recorded, and I don't know what became of ${count('absent') === 1 ? 'it' : 'them'}.`,
        ]
      : []),
    ...(asked.unreadable > 0
      ? [
          `${asked.unreadable} of the records in this agent's folder can't be read, so I don't know whether there's another commitment.`,
        ]
      : []),
    ...(sales.length > 0
      ? [
          `By this agent's own records your business also sold ${sales.length === 1 ? '1 order' : `${sales.length} orders`} it still has to deliver.`,
        ]
      : []),
    ...(asked.sales === null
      ? ["I couldn't read what this agent sold for you, so I don't know what you owe there."]
      : []),
  ].join(' ')
}

function dueSentence(rows: readonly Row[], { now, offsetAt, sales }: CommitmentsAsked): string {
  const at = (unix: bigint) => momentWords(unix, offsetAt(unix))
  const day = dayOf(now, offsetAt) + 1
  const tomorrow = `tomorrow, ${dateWords(day)} (${zoneWords(offsetAt(now))})`
  const falls = (due: bigint) => dayOf(due, offsetAt) === day
  // A booking with a charge reported was cancelled late or not used, so nothing of it is still due.
  const coming = rows.filter((r) => r.phase === 'waiting' || r.phase === 'accepted')
  const due = coming.flatMap((r) => (r.c.bought ? [{ ...r, bought: r.c.bought }] : []))
  const says = (r: (typeof due)[number]) =>
    `${r.said}, ${r.bought.dueIs === 'start' ? 'starting' : 'due by'} ${at(r.bought.due)}${r.phase === 'waiting' ? ' if its seller accepts' : ''}`
  const then = due.filter((r) => falls(r.bought.due))
  const next = due.find((r) => r.bought.due > now && !falls(r.bought.due))
  const unsure = rows.filter(
    (r) => r.phase === 'unread' && (r.c.bought === null || falls(r.c.bought.due)),
  ).length
  const undated = coming.length - due.length
  const owed = (sales ?? []).filter((s) => falls(s.deliverBy)).length
  return [
    then.length > 0
      ? `${bookings(then.length)} ${then.length === 1 ? 'is' : 'are'} due ${tomorrow}, ${some(then.map(says))}.`
      : unsure + undated > 0
        ? `I know of nothing due ${tomorrow}.`
        : `Nothing this agent booked is due ${tomorrow}.`,
    ...(then.length === 0 && next ? [`Next is ${says(next)}.`] : []),
    ...(unsure > 0
      ? [
          `I couldn't read ${unsure} on the lock, so I don't know whether ${unsure === 1 ? "it's" : "they're"} due then.`,
        ]
      : []),
    ...(undated > 0
      ? [
          `This agent's folder holds no delivery time for ${undated}, so I don't know when ${undated === 1 ? "it's" : "they're"} due.`,
        ]
      : []),
    ...(owed > 0 ? [`Your business also has ${owed} of its own sales to deliver that day.`] : []),
  ].join(' ')
}

function cancelSentence(rows: readonly Row[], asked: CommitmentsAsked): string {
  const { now, offsetAt, allowance } = asked
  const free = rows.flatMap(({ c, phase, said }) =>
    phase !== 'missed' && c.cancellation?.kind === 'free' && c.cancellation.until > now
      ? [`${said} until ${momentWords(c.cancellation.until, offsetAt(c.cancellation.until))}`]
      : [],
  )
  const unread = rows.filter((r) => r.phase === 'unread').length
  const where =
    allowance.at === 'stopped'
      ? "You do it on its page in Avow's console with your passkey, since an agent can't."
      : "An agent can't cancel. You do it in Avow's console with your passkey, which offers it today once you've stopped this agent."
  return [
    free.length > 0
      ? `You can still cancel ${bookings(free.length)} for free, ${some(free)}, and the whole reserve comes back.`
      : unread > 0
        ? 'I know of nothing you can still cancel for free.'
        : 'Nothing this agent booked can still be cancelled for free.',
    ...(unread > 0
      ? [
          `I couldn't read ${unread} on the lock, so I don't know whether ${unread === 1 ? 'it' : 'they'} can be.`,
        ]
      : []),
    ...(free.length > 0 ? [where] : []),
  ].join(' ')
}

function heldFacts(rows: readonly Row[]) {
  const read = rows.filter((r) => r.c.held !== null)
  const micros = read.reduce((sum, r) => sum + Math.round((r.c.held ?? 0) * 1_000_000), 0)
  return {
    amount: rows.length > 0 && read.length === 0 ? null : micros / 1_000_000,
    /** False when some commitment couldn't be read, so the amount is the least held. */
    complete: read.length === rows.length,
    from: 'lock' as const,
  }
}

function heldSentence(rows: readonly Row[], asked: CommitmentsAsked): string {
  const { offsetAt, allowance: a } = asked
  const held = heldFacts(rows)
  const missing = rows.filter((r) => r.c.held === null).length
  const holds =
    held.amount === null
      ? "I couldn't read what your lock holds for this agent, so I don't know."
      : held.complete
        ? `Your lock holds ${held.amount === 0 ? 'nothing' : usd(held.amount)} for this agent's bookings.`
        : `Your lock holds at least ${usd(held.amount)} for this agent's bookings, and I couldn't read ${missing} more.`
  switch (a.at) {
    case 'stopped':
      return `${holds} This agent was stopped, so it can reserve nothing more, and what it already committed stays in force.`
    case 'ended':
      return `${holds} This agent's authority ended at ${momentWords(a.until, offsetAt(a.until))}, so it can reserve nothing more.`
    case 'unread':
      return `${holds} I couldn't read its limits just now, so I don't know how much of your budget is left.`
    case 'open':
      return [holds, ...leftSentences(a)].join(' ')
  }
}

function leftSentences(a: Extract<Allowance, { at: 'open' }>): string[] {
  const now = reservable(a)
  const bound =
    a.oneTimeLeft !== null && a.oneTimeLeft < a.left && a.oneTimeLeft === now
      ? ', which is all its key has left to move'
      : a.dailyLeft !== null && a.dailyLeft < a.left
        ? ', which is all its key can still move today'
        : ''
  const { period } = a
  return [
    `This agent can reserve ${now === 0 ? 'nothing' : `up to ${usd(now)}`} more right now${bound}, and hold at most ${usd(a.atOnce)} at once.`,
    ...(period === null
      ? []
      : period.committed === null
        ? [
            `Its prices may come to ${usd(period.limit)} within any ${formatPeriod(period.periodSeconds)}, and I don't know how much of that is left.`,
          ]
        : [
            `Of the ${usd(period.limit)} its prices may come to within any ${formatPeriod(period.periodSeconds)}, ${usd(Math.max(0, period.limit - period.committed))} is left by its own count.`,
          ]),
    ...(a.asksFirst ? ['Its limits also send some or all bookings to you to approve first.'] : []),
  ]
}

function allowanceFacts(a: Allowance) {
  switch (a.at) {
    case 'stopped':
    case 'unread':
      return { at: a.at }
    case 'ended':
      return { at: a.at, until: Number(a.until) }
    case 'open':
      return {
        at: a.at,
        until: Number(a.until),
        canReserveNow: reservable(a),
        heldAtOnce: { limit: a.atOnce, left: a.left },
        keyLeftToday: a.dailyLeft,
        keyLeftOnce: a.oneTimeLeft,
        pricePerPeriod: a.period && {
          limit: a.period.limit,
          periodSeconds: Number(a.period.periodSeconds),
          committed: a.period.committed,
          left:
            a.period.committed === null ? null : Math.max(0, a.period.limit - a.period.committed),
          from: 'folder' as const,
        },
        asksFirst: a.asksFirst,
      }
  }
}

const NO_REASON =
  "This agent's folder holds no reason for choosing this seller, so I don't know why."

/** One commitment, what the lock shows of it first and then what the folder says. */
function rowLine({ c, phase, said }: Row, at: (unix: bigint) => string): string {
  const open = OPEN.includes(phase)
  const cancel = c.cancellation && phase !== 'missed' ? beforeCancelWords(c.cancellation, at) : null
  return [
    `${said.charAt(0).toUpperCase()}${said.slice(1)}.`,
    standsWords({ c, phase }),
    ...(c.held
      ? [
          `It holds ${usd(c.held)}${c.releaseDate !== null && (phase === 'waiting' || phase === 'accepted') ? `, which comes back at ${at(c.releaseDate)} if nothing is charged` : ''}.`,
        ]
      : []),
    ...(cancel ? [cancel] : []),
    `This agent's folder says it reserved ${usd(c.amount)} at ${at(c.madeAt)}${c.price === null ? '' : ` for a price of ${usd(c.price)}`}${c.current ? '' : ', under an earlier authority'}.`,
    ...(open && c.bought
      ? [`${c.bought.dueIs === 'start' ? 'It starts' : 'Delivery is due by'} ${at(c.bought.due)}.`]
      : []),
    c.chosen ?? NO_REASON,
    `The receipt is at ${c.receipt}`,
    `Check it at ${c.link}`,
  ].join(' ')
}

function rowFacts({ c, phase }: Row, { now, named, offsetAt }: CommitmentsAsked) {
  const { bought } = c
  return {
    amount: c.amount,
    supplier: c.supplier,
    supplierName: named.testName(c.supplier) ?? null,
    testBusiness: named.testName(c.supplier) !== undefined,
    state: c.state,
    chargeReported: c.reported,
    open: phase === 'unread' ? null : OPEN.includes(phase),
    held: c.held,
    current: c.current,
    madeAt: Number(c.madeAt),
    releaseDate: c.releaseDate === null ? null : Number(c.releaseDate),
    cancellation: cancelFacts(c.cancellation),
    bought: bought && {
      item: bought.name,
      quantity: bought.quantity,
      due: Number(bought.due),
      dueIs: bought.dueIs,
      dueAt: momentWords(bought.due, offsetAt(bought.due)),
      dueInDays: dayOf(bought.due, offsetAt) - dayOf(now, offsetAt),
      matches: phase === 'unread' || phase === 'absent' ? ('folder' as const) : ('lock' as const),
    },
    price: c.price,
    whyThisSeller: c.chosen,
    /** Which facts the lock holds, which only this agent's folder does. */
    fromLock: ['state', 'chargeReported', 'held', 'releaseDate', 'cancellation'],
    fromFolder: ['amount', 'supplier', 'madeAt', 'price', 'whyThisSeller'],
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

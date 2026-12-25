import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import {
  formatUsd,
  type OrderDeclineRequest,
  offerItemOf,
  type ReasonCode,
} from '@avow-finance/spec'
import { loadRequestItem } from '../sandbox/connect.js'
import type { FundedQuoteStep } from '../sandbox/firm-quote-funded.js'
import type { FirmQuoteOptInStep } from '../sandbox/firm-quote-opt-in.js'
import type { FirmQuoteSellStep } from '../sandbox/firm-quote-selling.js'
import { sandboxMailbox } from '../sandbox/mailbox.js'
import type { InboxRead } from '../sandbox/mailbox-context.js'
import { type AskedChange, isUsable } from '../sandbox/requests.js'
import type { BargainPolicy } from '../sandbox/seller-bargain.js'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { type KeptJobSale, keptJobSales } from '../sandbox/seller-sales.js'
import type { Quoted } from '../sandbox/service-quoted.js'
import { SERVICE_ORDERS_UNSERVED, sandboxServices } from '../sandbox/services.js'
import { savedSetup } from '../sandbox/setup-request.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import type { ThreadSellStep } from '../sandbox/thread-selling.js'
import { type AgentPlace, agentPlaceOf, placeOf, runOn } from './agent-home.js'
import { UNNAMED_AGENT } from './agent-name.js'
import { askLines, GUIDED_COMMAND, guidedSetup, soldCategory } from './guided-setup.js'
import { type ListenLock, takeListenLock } from './listen-lock.js'
import { fileStore } from './platform.js'
import { declineSentence } from './services.js'
import { shellLine } from './shell-words.js'
import { threadSellSentence } from './thread-selling-words.js'

/**
 * `avow-sandbox listen`, the seller that quotes and accepts by rule. It reads the business's
 * inboxes every few seconds and takes each order's next step, within each offer's price and daily
 * capacity and, when one is in force, the seller's mandate its own agent holds it to. A thread
 * order is answered by the bargaining rule in `seller-bargain.ts` and accepted on the buyer's lock
 * once it's funded. It keeps one
 * line saying where it stands, and when it stops it says why, what still waits and how to resume.
 *
 * It's safe to restart. Every quote is kept in `.avow` before it's sent and every acceptance is
 * read back from the lock, so a listener that starts again picks up where the last one stopped and
 * never quotes or accepts an order twice. Only one listener runs on a folder at a time, since the
 * day's capacity is counted in the folder.
 */

/** Why a listener stopped. */
export type ListenStopCode =
  /** Ctrl+C or a process manager asked it to stop. */
  | 'listen.stopped'
  /** No business has approved this agent yet, so it has nothing to sell for. */
  | 'listen.not_connected'
  /** The agent in this folder holds no signing key, so it can't quote or accept. */
  | 'listen.not_seller'
  /** Another listener holds the folder, or may. */
  | 'listen.already_running'
  /**
   * Avow holds no seller's mandate for the agent and no ask for one is open, so it can sell
   * nothing: guided setup wasn't finished, or the administrator declined or let the ask lapse.
   */
  | 'listen.no_mandate'
  /** Something it couldn't carry on past, such as a folder it can't read. */
  | 'listen.failed'

export interface ListenStop {
  code: ListenStopCode
  /** What happened, in a sentence. */
  detail: string
  /** The lock file to remove once no other listener runs, for a stop the lock caused. */
  lockFile?: string
}

/**
 * The exit code for each stop. A stop that a restart can't fix exits with 2, which the process
 * manager setups `sell keep-running` prints tell their manager not to restart.
 */
export const LISTEN_EXIT: Record<ListenStopCode, 0 | 1 | 2> = {
  'listen.stopped': 0,
  'listen.failed': 1,
  // An approval that lands later lets a restart go on.
  'listen.not_connected': 1,
  'listen.not_seller': 2,
  'listen.already_running': 2,
  'listen.no_mandate': 2,
}

/** What a listener has done since it started, and when Avow last answered it. */
export interface ListenTally {
  since: Date
  quoted: number
  accepted: number
  declined: number
  /** Steps that failed, counted once an order and reason. */
  failed: number
  lastAnswer: Date | null
  /** Why the latest read failed, or null when it didn't. */
  readError: string | null
}

export const newTally = (since: Date): ListenTally => ({
  since,
  quoted: 0,
  accepted: 0,
  declined: 0,
  failed: 0,
  lastAnswer: null,
  readError: null,
})

/** Counts one step a listener took. A step it doesn't know, such as a compute booking, isn't counted. */
export function countStep(tally: ListenTally, step: { step: string }): void {
  // A seller's acceptance of a thread's proposal signs its agreement to the terms, as a quote does.
  if (step.step === 'quoted' || step.step === 'agreed') tally.quoted += 1
  else if (step.step === 'accepted') tally.accepted += 1
  else if (step.step === 'declined') tally.declined += 1
}

/** Records one read of an inbox. */
export function countRead(tally: ListenTally, read: InboxRead, at: Date): void {
  if (read.ok) {
    tally.lastAnswer = at
    tally.readError = null
  } else {
    tally.readError = read.error instanceof Error ? read.error.message : String(read.error)
  }
}

const clock = (d: Date) => d.toISOString().slice(11, 19)

/** The line a listener keeps up to date, in UTC times. */
export function statusLine(tally: ListenTally): string {
  const counts = `${tally.quoted} quoted, ${tally.accepted} accepted, ${tally.declined} declined, ${tally.failed} failed`
  const answer = tally.readError
    ? `Avow hasn't answered${tally.lastAnswer ? ` since ${clock(tally.lastAnswer)}` : ''}, and it keeps trying (${tally.readError})`
    : tally.lastAnswer
      ? `Avow last answered at ${clock(tally.lastAnswer)}`
      : 'Waiting for the first read'
  return `Listening since ${clock(tally.since)} UTC. ${counts}. ${answer}.`
}

/** An order waiting on this business as supplier, whichever kind of order it is. */
type Waiting = { orderId: string } & (
  | { status: 'requested' | 'expired' | 'quoted' | 'accepted' | 'declined' | 'withdrawn' }
  | { status: 'reserved'; reserve: { acceptBy: bigint } }
)

/** A sale the folder keeps, a service's or a job's, as the stop report reads it. */
interface KeptSale {
  orderId: string
  item: string
  until: bigint
  accepted: boolean
  deliverBy: bigint | null
}

/** The sales the folder keeps, from its services and its jobs. */
export function keptSales(quotes: readonly Quoted[], jobs: readonly KeptJobSale[]): KeptSale[] {
  return [
    ...quotes.map((q) => ({
      orderId: q.orderId,
      item: q.item,
      until: q.until,
      accepted: q.accepted,
      deliverBy: q.sale?.deliverBy ?? null,
    })),
    ...jobs,
  ]
}

/** What still waits when a listener stops, read from the inboxes and the folder. */
export interface Outstanding {
  /** New orders nobody has quoted. */
  toQuote: string[]
  /** Funded orders this business hasn't accepted, with the last moment it can. */
  toAccept: { orderId: string; acceptBy: bigint }[]
  /** Quotes the buyer hasn't funded, with the last moment the order can be accepted. */
  quoted: { orderId: string; item: string; until: bigint }[]
  /** Accepted orders not yet due, which this business has to deliver. */
  owed: { orderId: string; item: string; deliverBy: bigint | null }[]
}

/** What still waits, from the orders waiting on the business and the sales the folder keeps. */
export function outstandingOf(
  waiting: readonly Waiting[],
  sales: readonly KeptSale[],
  now: bigint,
): Outstanding {
  const toQuote = waiting.filter((o) => o.status === 'requested').map((o) => o.orderId)
  const toAccept = waiting.flatMap((o) =>
    o.status === 'reserved' ? [{ orderId: o.orderId, acceptBy: o.reserve.acceptBy }] : [],
  )
  const funded = new Set(toAccept.map((o) => o.orderId))
  const quoted = sales
    .filter((q) => !q.accepted && q.until > now && !funded.has(q.orderId))
    .map((q) => ({ orderId: q.orderId, item: q.item, until: q.until }))
  const owed = sales
    .filter((q) => q.accepted && (q.deliverBy === null || q.deliverBy > now))
    .map((q) => ({ orderId: q.orderId, item: q.item, deliverBy: q.deliverBy }))
  return { toQuote, toAccept, quoted, owed }
}

const when = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString()
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** What a listener says when it stops: why, what still waits, and how to start it again. */
export function stopLines(
  stop: ListenStop,
  outstanding: Outstanding | { unread: string } | null,
  agent: AgentPlace | string,
): string[] {
  const place = placeOf(agent)
  if (stop.code === 'listen.not_connected') {
    return [
      `${stop.detail} The listener didn't start (${stop.code}).`,
      `Once it's approved, run ${runOn(place, 'npx avow-sandbox listen')} again.`,
    ]
  }
  const lines = [`The listener stopped with reason code ${stop.code}. ${stop.detail}`]
  if (outstanding && 'unread' in outstanding) {
    lines.push(
      `It couldn't read what still waits, so it can't say whether anything does (${outstanding.unread}). Funded orders still have to be accepted in time.`,
    )
  } else if (outstanding) {
    const { toQuote, toAccept, quoted, owed } = outstanding
    if (toAccept.length > 0) {
      lines.push(
        `${toAccept.length} funded ${plural(toAccept.length, 'order waits', 'orders wait')} for this business to accept. One not accepted in time sends its reserve back to the buyer.`,
        ...toAccept.map((o) => `  ${o.orderId}, accept by ${when(o.acceptBy)}`),
      )
    }
    if (toQuote.length > 0) {
      lines.push(
        `${toQuote.length} new ${plural(toQuote.length, 'order waits', 'orders wait')} for a quote, and each lapses with nothing reserved if none comes.`,
        ...toQuote.map((id) => `  ${id}`),
      )
    }
    if (quoted.length > 0) {
      lines.push(
        `${quoted.length} ${plural(quoted.length, 'quote waits', 'quotes wait')} for the buyer to fund. A listener has to be running to accept once one is funded.`,
        ...quoted.map((q) => `  ${q.orderId} for ${q.item}, until ${when(q.until)}`),
      )
    }
    if (owed.length > 0) {
      lines.push(
        `${owed.length} accepted ${plural(owed.length, 'commitment stands', 'commitments stand')}, and stopping the listener changes none of them. Deliver each by its deadline.`,
        ...owed.map(
          (o) =>
            `  ${o.orderId} for ${o.item}${o.deliverBy === null ? '' : `, deliver by ${when(o.deliverBy)}`}`,
        ),
      )
    }
    if (toAccept.length + toQuote.length + quoted.length + owed.length === 0) {
      lines.push('Nothing waits on this business.')
    }
  }
  if (stop.code === 'listen.not_seller') {
    lines.push(
      'Connect this agent to sell with npx avow-sandbox connect --sell, then start the listener again.',
    )
  } else if (stop.code === 'listen.no_mandate') {
    lines.push(
      `Run ${runOn(place, GUIDED_COMMAND)} for guided setup of the seller's mandate. Once your administrator has signed it, start the listener again.`,
    )
  } else if (stop.code === 'listen.already_running') {
    lines.push(
      `Stop the other listener first. Once you're sure none runs on this agent, remove ${stop.lockFile ?? join(place.state, 'listen.lock')} and start again.`,
    )
  } else {
    lines.push(
      `To resume, run ${runOn(place, 'npx avow-sandbox listen')}. Every quote and acceptance it made is kept in ${place.state}, so it picks up where it stopped and takes no step twice.`,
    )
  }
  return lines
}

/**
 * A step as `listen` prints it, where an order that waits on an ask whose link was already printed
 * says so instead of printing the link again, since its buyer can send the same order again while
 * the ask waits. `told` holds the asks printed so far.
 */
export function toldOnce(
  told: Set<string>,
  order: { orderId: string },
  step: Parameters<typeof stepLine>[1],
): string {
  const ask = step.step === 'awaiting_approval' ? (step.asked?.request.id ?? step.link) : null
  if (!ask) return stepLine(order, step)
  if (told.has(ask))
    return `${order.orderId}: waits on the same ask to approve this sale as before.`
  told.add(ask)
  return stepLine(order, step)
}

/**
 * A step a listener took, as `listen` prints it. A decline says it as the buyer hears it, with
 * its reason code and what the buyer can do next. An order that waits on a person to approve its
 * sale says where they decide it.
 */
export function stepLine(
  order: { orderId: string },
  step: {
    step: string
    decline?: OrderDeclineRequest
    refusal?: ReasonCode | null
    asked?: AskedChange | null
    link?: string | null
  },
): string {
  if (step.step === 'awaiting_approval') {
    const own = step.asked ? '' : 'Another agent of your business already asked. '
    const where = step.link
      ? `${own}Send your person this link to approve or decline it with their passkey: ${step.link}`
      : `${own}Your person decides it on Avow.`
    return `${order.orderId}: waits for your administrator to approve this one sale, which your seller's mandate hands to a person. ${where} The order stays open and its buyer hears nothing new. An order lasts ten minutes, and its buyer can send the same order again for up to an hour, so the order of this sale open once it's approved is quoted, once, or the buyer's next one within a day. It's declined if the sale is declined or lapses.`
  }
  if (!step.decline) return `${order.orderId}: ${step.step}`
  // The buyer hears only that the seller isn't authorized, and the seller hears which limit.
  const own = step.refusal ? ` Your seller's mandate refused it as ${step.refusal}.` : ''
  return `${order.orderId}: declined. ${declineSentence(step.decline)}${own}`
}

/** Where a listener writes. A terminal keeps the status on one line, and a log gets it when it changes. */
export interface ListenOutput {
  log: (line: string) => void
  error: (line: string) => void
  /** Keeps the status line up to date. */
  status: (line: string) => void
}

/** How often a log that isn't a terminal hears the status when nothing has changed, in ms. */
const LOG_STATUS_EVERY = 15 * 60_000

/** Output to this process's terminal, or to a process manager's log when it isn't one. */
export function processOutput(tty = process.stdout.isTTY === true): ListenOutput {
  if (tty) {
    let shown = false
    const clear = () => {
      if (shown) process.stdout.write('\r\x1b[2K')
      shown = false
    }
    return {
      log: (line) => {
        clear()
        console.log(line)
      },
      error: (line) => {
        clear()
        console.error(line)
      },
      status: (line) => {
        clear()
        process.stdout.write(line.slice(0, Math.max(20, (process.stdout.columns ?? 120) - 1)))
        shown = true
      },
    }
  }
  let last = ''
  let at = 0
  return {
    log: (line) => console.log(line),
    error: (line) => console.error(line),
    status: (line) => {
      // The time Avow last answered changes every read, so only the rest of the line is compared.
      const gist = line.replace(/\d{2}:\d{2}:\d{2}/g, '')
      if (gist === last && Date.now() - at < LOG_STATUS_EVERY) return
      last = gist
      at = Date.now()
      console.log(line)
    },
  }
}

type Mailbox = Pick<
  Awaited<ReturnType<typeof sandboxMailbox>>,
  'businessId' | 'listen' | 'inbox' | 'decline'
>
type Services = Pick<
  Awaited<ReturnType<typeof sandboxServices>>,
  | 'sells'
  | 'listen'
  | 'listenThreads'
  | 'inbox'
  | 'quotes'
  | 'published'
  | 'sellerStanding'
  | 'decline'
  | 'keptSellAsk'
  | 'takeWaitedOrders'
  | 'termsToSell'
  | 'askToSell'
  | 'awaitSellRequest'
>

/** What a listener uses beyond its own logic, which a test replaces. */
export interface ListenDeps {
  /** The agent listening, or a folder agent's working folder, which holds `.avow`. */
  agent: AgentPlace | string
  open: () => Promise<{
    mailbox: Mailbox
    services: Services
    /** The job sales the folder keeps. */
    jobSales: () => Promise<KeptJobSale[]>
  }>
  out: ListenOutput
  /** Aborted with the name of the signal that asks the listener to stop. */
  signal: AbortSignal
  /**
   * Asks one of guided setup's questions on a terminal, or null where nobody can type. `asked`
   * is called once the questions are done, so the terminal goes back to the listener.
   */
  ask?: ((question: string) => Promise<string | null>) | null
  asked?: () => void
  lock?: (dir: string) => Promise<ListenLock>
  now?: () => Date
  /**
   * How the selling agent bargains, which the developer sets. Only `firmQuotes: true` has it answer
   * firm quote asks from buying agents whose person has no business yet.
   */
  policy?: BargainPolicy
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What ends a listener whose ask for a seller's mandate ended with none. */
class NoMandate extends Error {
  constructor() {
    super("The ask for a seller's mandate ended with none signed, so this agent can sell nothing.")
    this.name = 'NoMandate'
  }
}

/** What ends a listener whose agent no business has approved yet. */
export class NotConnected extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotConnected'
  }
}

/**
 * Why the folder's agent can't sell for anyone yet, or null once a business approved it: its ask
 * or its setup may still wait for its person, or it never asked.
 */
export async function notConnectedWords(
  store: SandboxStore,
  place: AgentPlace,
): Promise<string | null> {
  if (await loadAgentItem(store)) return null
  const [ask, setup] = [await loadRequestItem(store), await savedSetup(store)]
  if (ask) {
    // The same words it was asked with, since other ones make another ask with another key.
    const connect = shellLine([
      'connect',
      ...(ask.businessId ? ['--business', ask.businessId] : []),
      ...(ask.label && ask.label !== UNNAMED_AGENT ? ['--name', ask.label] : []),
      ...(ask.signingKey ? ['--sell'] : []),
    ])
    return `Your business hasn't approved this agent yet, so it can't sell. Run ${runOn(place, `npx avow-sandbox ${connect}`)} to see the link to approve it.`
  }
  if (setup?.requestId) {
    return `This agent's setup isn't approved yet, so it can't sell. Run ${runOn(place, 'npx avow-sandbox set-up status')} to see where it stands.`
  }
  return `This agent isn't connected to a business yet, so it can't sell. Run ${runOn(place, 'npx avow-sandbox connect --sell')} and approve it from the link it prints.`
}

/** A service inbox that a sandbox carrying no service orders reads as empty, and fails otherwise. */
const serviceInbox = (services: Services) =>
  services.inbox().catch((error: unknown) => {
    if (error instanceof Error && error.message === SERVICE_ORDERS_UNSERVED) return []
    throw error
  })

/**
 * Runs a listener until it's asked to stop or can't carry on, and answers with why it stopped
 * after saying so, with what still waits.
 */
export async function runListener(deps: ListenDeps): Promise<ListenStop> {
  const now = deps.now ?? (() => new Date())
  const { out } = deps
  const say = (stop: ListenStop, outstanding: Outstanding | { unread: string } | null) => {
    for (const line of stopLines(stop, outstanding, deps.agent)) out.log(line)
    return stop
  }
  let opened: Awaited<ReturnType<ListenDeps['open']>>
  try {
    opened = await deps.open()
  } catch (error) {
    if (error instanceof NotConnected) {
      return say({ code: 'listen.not_connected', detail: error.message }, null)
    }
    return say(
      { code: 'listen.failed', detail: `It couldn't open the folder. ${message(error)}` },
      null,
    )
  }
  const { mailbox, services, jobSales } = opened
  /** What still waits, or why it couldn't be read. A sandbox that carries no service orders has none. */
  const outstanding = () =>
    Promise.all([mailbox.inbox(), serviceInbox(services), services.quotes(), jobSales()]).then(
      ([jobs, orders, quotes, sold]) =>
        outstandingOf(
          [...jobs, ...orders] as Waiting[],
          keptSales(quotes, sold),
          BigInt(Math.floor(now().getTime() / 1000)),
        ),
      (error: unknown) => ({ unread: message(error) }),
    )
  if (!services.sells) {
    return say(
      {
        code: 'listen.not_seller',
        detail:
          'The agent in this folder holds no signing key, so it can quote and accept nothing.',
      },
      null,
    )
  }
  let lock: ListenLock
  try {
    lock = await (deps.lock ?? takeListenLock)(placeOf(deps.agent).state)
  } catch (error) {
    return say(
      { code: 'listen.failed', detail: `It couldn't take the folder's lock. ${message(error)}` },
      await outstanding(),
    )
  }
  if (!lock.ok) {
    return say(
      {
        code: 'listen.already_running',
        detail: `${lock.why} Two listeners could both take the day's last place.`,
        lockFile: lock.file,
      },
      null,
    )
  }
  try {
    const offers = await services.published()
    // Asked once up front, so a sandbox that can't carry service orders is said and not polled.
    const unserved = await services.inbox().then(
      () => null,
      (error: unknown) =>
        error instanceof Error && error.message === SERVICE_ORDERS_UNSERVED ? error.message : null,
    )
    const selling = unserved
      ? `not for services. ${unserved}`
      : offers.length === 0
        ? 'for no services yet, since it has published no offers'
        : `for ${offers.map((v) => offerItemOf(v).name).join(', ')}`
    out.log(`Listening for orders to ${mailbox.businessId}, for jobs and ${selling}`)
    out.log(
      "This is a sandbox business on Tempo's Moderato testnet, a test business that sells for test dollars and isn't verified.",
    )
    const seconds = () => BigInt(Math.floor(now().getTime() / 1000))
    /** The orders that wait for this business's quote, of either kind. */
    const toQuote = async () => ({
      jobs: (await mailbox.inbox()).filter((o) => o.status === 'requested'),
      orders: unserved ? [] : (await services.inbox()).filter((o) => o.status === 'requested'),
    })
    /**
     * Declines every order that waits for a quote, once the agent knows it can get no seller's
     * mandate in time, so each buyer hears why now and can order elsewhere.
     */
    const declineWaiting = async () => {
      const sent = { reason: 'supplier.not_authorized', retryAt: null, available: null } as const
      const waits = await toQuote()
      for (const [kind, id] of [
        ...waits.jobs.map((o) => ['job', o.orderId] as const),
        ...waits.orders.map((o) => ['order', o.orderId] as const),
      ]) {
        const declined = { ...sent, current: null }
        await (kind === 'job'
          ? mailbox.decline(id, declined)
          : services.decline(id, declined)
        ).then(
          () => out.log(`${id}: declined, so its buyer hears supplier.not_authorized now.`),
          (error: unknown) => out.error(`${id}: couldn't be declined. ${message(error)}`),
        )
      }
    }
    /**
     * Says, once, what became of each order that waited when the ask was made: it still waits and
     * is held to the signed limits now, or it lapsed meanwhile and nothing was booked for it. The
     * folder kept those orders with the ask, so a listener that wasn't running when the mandate
     * was signed still says it when it starts.
     */
    const reportWaited = async () => {
      const waited = await services.takeWaitedOrders()
      if (waited.length === 0) return
      const waits = await toQuote()
      const still = new Set([...waits.jobs, ...waits.orders].map((o) => o.orderId))
      for (const id of waited) {
        out.log(
          still.has(id)
            ? `${id}: waited for the mandate, and is held to the signed limits now.`
            : `${id}: lapsed or was withdrawn while the ask waited, so nothing was booked for it.`,
        )
      }
    }
    // Said once up front, and read again before every quote and acceptance. An agent Avow holds
    // no seller's mandate for is led into guided setup, which asks for one or finds the ask.
    let open: AskedChange | null = null
    const standing = unserved ? null : await services.sellerStanding().catch(message)
    if (typeof standing === 'string') out.log(standing)
    else if (standing) {
      out.log(standing.notice)
      const waits = await toQuote()
      const guided = await guidedSetup({
        services,
        category: soldCategory(offers),
        input: {},
        ask: deps.ask ?? null,
        log: out.log,
        now: seconds,
        orders: [...waits.jobs, ...waits.orders].map((o) => o.orderId),
        byName: false,
      }).finally(() => deps.asked?.())
      if (guided.at === 'open') open = guided.asked
      else if (guided.at === 'ready') {
        // Guided setup may have found the mandate signed since the standing above was read.
        if ((await services.sellerStanding()).state === 'in_force') await reportWaited()
      } else {
        await declineWaiting()
        return say(
          {
            code: 'listen.no_mandate',
            detail:
              "Avow holds no seller's mandate for this agent and no ask for one is open, so it can sell nothing.",
          },
          await outstanding(),
        )
      }
    }
    out.log('Stop with Ctrl+C. A process manager stops it the same way.')
    const tally = newTally(now())
    // A step that fails is tried again on every read, so its reason is said once an order.
    const said = new Set<string>()
    const linked = new Set<string>()
    // Both inboxes stop on the caller's signal, and on a failure in either, so none keeps taking
    // steps once the listener says it stopped.
    const running = new AbortController()
    const stopRunning = () => running.abort(deps.signal.reason)
    if (deps.signal.aborted) stopRunning()
    else deps.signal.addEventListener('abort', stopRunning, { once: true })
    const told = {
      signal: running.signal,
      onStep: (
        order: { orderId: string },
        step: {
          step: string
          decline?: OrderDeclineRequest
          first?: boolean
          asked?: AskedChange | null
          link?: string | null
        },
      ) => {
        // An order that waits on a person is found again on every read, and said once.
        if (step.step === 'awaiting_approval' && step.first === false) return
        countStep(tally, step)
        out.log(toldOnce(linked, order, step))
        out.status(statusLine(tally))
      },
      onError: (order: { orderId: string }, error: unknown) => {
        // An order that meets no mandate while the ask is open isn't a failed step. It waits, and
        // is held to the signed limits on the first read after the signature.
        const waits =
          open !== null && error instanceof SellerMandateRefusal && error.of === 'missing'
        const line = waits
          ? `${order.orderId}: waits for the seller's mandate to be signed.`
          : `${order.orderId}: ${message(error)}`
        if (!said.has(line)) {
          if (waits) out.log(line)
          else {
            tally.failed += 1
            out.error(line)
          }
        }
        said.add(line)
      },
      onRead: (read: InboxRead) => {
        countRead(tally, read, now())
        out.status(statusLine(tally))
      },
    }
    out.status(statusLine(tally))
    /**
     * Waits for the administrator's decision on the open ask while the inboxes are read. Once the
     * mandate is in force the orders that waited are quoted on the next read, each under its own
     * id, and one that lapsed meanwhile is said to have. An ask that ends with no mandate
     * declines what waits and stops the listener.
     */
    const awaitMandate = async (asked: AskedChange) => {
      const settled = await services.awaitSellRequest(asked.request.id, { signal: running.signal })
      if (running.signal.aborted) return
      // A request that reads as signed is in force only once Avow serves the mandate.
      const inForce =
        isUsable(settled.request) && (await services.sellerStanding()).state === 'in_force'
      for (const line of askLines(settled, `run ${GUIDED_COMMAND}`, inForce)) out.log(line)
      if (!inForce) {
        await declineWaiting()
        throw new NoMandate()
      }
      await reportWaited()
    }
    const saidOfFunded = new Set<string>()
    // A thread order's steps say what the agent bargained, in their own words.
    const toldThreads = {
      ...told,
      onStep: (order: { orderId: string }, step: ThreadSellStep) => {
        countStep(tally, step)
        out.log(threadSellSentence(order.orderId, step))
        out.status(statusLine(tally))
      },
      ...(deps.policy ? { policy: deps.policy } : {}),
      onFirmQuote: (ask: { id: string }, step: FirmQuoteSellStep) => {
        const line = firmQuoteSellSentence(ask.id, step)
        if (line) out.log(line)
      },
      onFirmQuoteError: (ask: { id: string }, error: unknown) => {
        out.error(`Firm quote ask ${ask.id}: ${message(error)}`)
      },
      // Avow lists a funded quote until it's accepted or declined, so the same line is said once.
      onFundedQuote: (listed: { id: string }, step: FundedQuoteStep) => {
        const line = fundedQuoteSentence(listed.id, step)
        if (!saidOfFunded.has(line)) out.log(line)
        saidOfFunded.add(line)
      },
      onFundedQuoteError: (listed: { id: string }, error: unknown) => {
        const line = `Funded firm quote ${listed.id}: ${message(error)}`
        if (!saidOfFunded.has(line)) out.error(line)
        saidOfFunded.add(line)
      },
      onFirmQuoteOptIn: (sent: { step: FirmQuoteOptInStep | null } | { error: unknown }) => {
        if ('error' in sent) {
          out.error(`Firm quote opt-in: ${message(sent.error)}`)
          return
        }
        const line = firmQuoteOptInSentence(sent.step)
        if (line) out.log(line)
      },
    }
    const loops = [
      mailbox.listen(told),
      ...(unserved ? [] : [services.listen(told), services.listenThreads(toldThreads)]),
      ...(open ? [awaitMandate(open)] : []),
    ]
    try {
      await Promise.all(loops)
    } catch (error) {
      // The other loop stops at its next order, so the listener waits for the step it's taking
      // before it says it stopped, lets the folder go or exits.
      running.abort('failed')
      await Promise.allSettled(loops)
      if (error instanceof NoMandate) {
        return say({ code: 'listen.no_mandate', detail: error.message }, await outstanding())
      }
      throw error
    } finally {
      deps.signal.removeEventListener('abort', stopRunning)
    }
    const asked = deps.signal.reason
    return say(
      {
        code: 'listen.stopped',
        detail: `It was asked to stop${typeof asked === 'string' ? ` with ${asked}` : ''}. It finished the step it was taking and started no other.`,
      },
      await outstanding(),
    )
  } catch (error) {
    return say({ code: 'listen.failed', detail: message(error) }, await outstanding())
  } finally {
    lock.release()
  }
}

/** The signals that ask a listener to stop. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * What a firm quote answer says, or null for an ask the agent left alone. The price is said from
 * the quote the agent signed, and a quote is no sale and holds no capacity.
 */
export function firmQuoteSellSentence(askId: string, step: FirmQuoteSellStep): string | null {
  if (step.step === 'quoted') {
    return `Firm quote ask ${askId}: quoted ${formatUsd(step.total)} for ${step.quote.message.quantity} units to an agent with no business yet. It's no sale and holds none of today's capacity.`
  }
  if (step.step === 'declined') return `Firm quote ask ${askId}: declined as ${step.reason}.`
  return null
}

const FUNDED_LEFT: Record<Extract<FundedQuoteStep, { step: 'left' }>['why'], string> = {
  not_kept: "this folder keeps no such quote signed by its key, so it isn't this agent's to accept",
  not_on_lock: "the buyer's lock isn't one the SDK trusts or holds no such commitment",
  not_reserved: "the reserve was released or cancelled, or it's past its acceptance deadline",
  other_reserve: "the reserve on the buyer's lock isn't the one the quote fixes",
}

/**
 * What came of a firm quote a buyer's passkey funded. It says accepted only once the acceptance is
 * on the buyer's lock, and a decline releases nothing.
 */
export function fundedQuoteSentence(askId: string, step: FundedQuoteStep): string {
  if (step.step === 'accepted') {
    const landed = step.acceptedIn
      ? `in transaction ${step.acceptedIn}`
      : 'by an earlier run of this agent'
    return `Funded firm quote ${askId}: the buyer's passkey reserved it, and this agent accepted on the buyer's lock ${landed}. It's a commitment now.`
  }
  if (step.step === 'declined') {
    const own = step.refusal ? ` This agent's own reason is ${step.refusal}.` : ''
    return `Funded firm quote ${askId}: not accepted, and the buyer hears ${step.reason}.${own} The reserve stays on the buyer's lock until its acceptance deadline or until the buyer takes it back.`
  }
  return `Funded firm quote ${askId}: left alone, since ${FUNDED_LEFT[step.why]}. Nothing was signed.`
}

/**
 * What sending the firm quote opt-in says, or null when nothing was sent. Avow routes asks only
 * while it keeps a signed opt-in from the seller's registered signing key that says it answers.
 */
export function firmQuoteOptInSentence(step: FirmQuoteOptInStep | null): string | null {
  if (!step) return null
  if (step.kind === 'unavailable') {
    return "This sandbox carries no firm quote asks, so the agent's opt-in wasn't kept and no ask will reach it."
  }
  const kept = step.standing.kept?.message
  if (kept?.answers && step.standing.answers) {
    return "Avow keeps this agent's signed opt-in, so it routes firm quote asks from agents whose person has no business yet here, and the agent answers each by its bargaining rule."
  }
  if (kept?.answers) {
    return "Avow keeps this agent's signed opt-in but routes no firm quote asks here, since its signing key isn't the business's registered key or is revoked."
  }
  return 'This agent withdrew its firm quote opt-in, so Avow routes no more asks here.'
}

/** The flag that has `listen` answer firm quote asks, which only a developer turns on. */
export const ANSWER_FIRM_QUOTES_FLAG = '--answer-firm-quotes'

/** What `avow-sandbox listen` takes, read from its arguments, or why it can't run. */
export function readListenArgs(args: readonly string[]): BargainPolicy | { error: string } {
  const unknown = args.filter((a) => a !== ANSWER_FIRM_QUOTES_FLAG)
  if (unknown.length > 0) {
    return { error: `listen takes ${ANSWER_FIRM_QUOTES_FLAG} and nothing else.` }
  }
  return args.includes(ANSWER_FIRM_QUOTES_FLAG) ? { firmQuotes: true } : {}
}

/** `avow-sandbox listen` from a terminal or a process manager, which exits with the stop's code. */
export async function listenCommand(args: readonly string[] = []): Promise<void> {
  const policy = readListenArgs(args)
  if ('error' in policy) {
    console.error(policy.error)
    process.exit(1)
  }
  const stop = new AbortController()
  for (const name of STOP_SIGNALS) process.once(name, () => stop.abort(name))
  const store = fileStore()
  // Guided setup's questions are asked on a terminal, and nowhere else.
  const lines = process.stdin.isTTY
    ? createInterface({ input: process.stdin, output: process.stdout })
    : null
  let closed = lines === null
  lines?.once('close', () => {
    closed = true
  })
  const ended = await runListener({
    ask: lines
      ? (question) => (closed ? Promise.resolve(null) : lines.question(question).catch(() => null))
      : null,
    asked: () => lines?.close(),
    agent: agentPlaceOf(),
    open: async () => {
      const waits = await notConnectedWords(store, agentPlaceOf())
      if (waits) throw new NotConnected(waits)
      const [mailbox, services] = await Promise.all([
        sandboxMailbox({ store }),
        sandboxServices({ store }),
      ])
      const jobSales = () => keptJobSales(store, BigInt(Math.floor(Date.now() / 1000)))
      return { mailbox, services, jobSales }
    },
    out: processOutput(),
    signal: stop.signal,
    policy,
  })
  process.exit(LISTEN_EXIT[ended.code])
}

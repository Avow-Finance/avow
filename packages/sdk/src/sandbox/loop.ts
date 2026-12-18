import {
  type CommitmentReference,
  DEFAULT_CLOCK_MARGIN,
  DEMO_SUPPLIER_NAME,
  type Mandate,
  type RailState,
  type ReasonCode,
  type SandboxDeployment,
  type Terms,
} from '@avow-finance/spec'
import { type LockedBacking, readBacking } from '@avow-finance/verifier'
import { type Hex, zeroAddress } from 'viem'
import { AvowApiError, agentRequestKey, httpAvowApi } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { httpSupplier } from '../supplier.js'
import {
  agentContext,
  Refusal,
  type SandboxAgent,
  type SandboxAgentOptions,
  type SandboxBooking,
  type SandboxCommitment,
  sandboxAgent,
  UnsettledCommitment,
} from './agent.js'
import { type CancellationTerms, cancellationTermsOf, lateWindowOf } from './cancellation.js'
import { askForLateCharge, type LateChargeOutcome, type LateChargeReport } from './late-charge.js'
import { fromDollars, micros, sandboxTerms } from './terms.js'

/**
 * One run of the whole loop on testnet, from an agent its business already approved. The agent
 * books twice with Avow's demo GPU supplier, a test business, within the mandate it holds. It keeps
 * one booking, whose reserve the lock gives back whole at its release date, and cancels the other
 * after free cancellation has ended, so the supplier reports the late-cancellation charge the terms
 * allow and Avow confirms it from its own record of the cancellation. It approves nothing, signs no
 * mandate and never reads the business's key, so a mandate that doesn't allow it stops the run
 * before anything is booked.
 */

/**
 * What each booking asks for, one H100 for four minutes. A window that long gives the no-show charge
 * two minutes' grace, which leaves room to cancel well inside the late window and still finishes
 * the whole loop in about ten minutes.
 */
export const LOOP_RESOURCE = { gpu: 'H100', count: 1, hours: 4 / 60 } as const

/** The reserve of each booking, in dollars, when the run names none. */
export const LOOP_RESERVE = 10

/** Which of the two bookings a step is about. */
export type LoopRole = 'kept' | 'cancelled'

/**
 * What a run books and how long it follows the late cancellation. `loop` books both and stops once
 * Avow confirms the charge. A run that keeps nothing books only the booking it cancels, and one
 * that waits until paid follows a confirmed charge past its contest window until the lock pays it.
 */
export interface LoopShape {
  keep: boolean
  untilPaid: boolean
}

/** The shape `avow-sandbox loop` runs. */
export const WHOLE_LOOP: LoopShape = { keep: true, untilPaid: false }

export type LoopStep =
  | { type: 'booking'; role: LoopRole }
  | {
      type: 'booked'
      role: LoopRole
      link: string
      reference: CommitmentReference
      /** In micros. */
      reserve: bigint
      freeCancelBy: bigint
      releaseDate: bigint
    }
  | { type: 'accepted'; role: LoopRole }
  | {
      type: 'waiting'
      until: bigint
      /**
       * What the run waits for. A run that keeps a booking waits for its release beside the
       * charge's confirmation, and one that follows until paid then waits for the payment.
       */
      for: 'free_cancellation' | 'confirmation' | 'confirmation_and_release' | 'payment'
    }
  /**
   * The run is about to cancel late. `terms` are the booking's enforceable fields and `now` is
   * this machine's time, so a report can say what cancelling costs before it's sent.
   */
  | { type: 'cancelling'; terms: CancellationTerms; now: bigint }
  /** Avow recorded the cancellation at `cancelledAt`, after free cancellation ended. */
  | { type: 'cancelled'; cancelledAt: bigint; terms: CancellationTerms }
  | { type: 'reported'; amount: bigint; transaction: Hex }

/** How the cancelled booking's charge stands when the run stops following it. */
export interface LoopCharge {
  /** In base units of the lock's token. */
  amount: bigint
  transaction: Hex
  /**
   * Where the report stood at the last read. `payment_overdue` is a confirmed charge that a run
   * following it until paid waited for past its payment time, and the lock hadn't paid.
   */
  outcome: LateChargeOutcome | 'payment_overdue'
  /** When the confirmed charge pays the supplier, unless the business contests it first. */
  paysAt: bigint | null
  /**
   * What the lock still held for the booking at the last read, in base units of its token, or
   * null when no read succeeded.
   */
  held: bigint | null
}

export interface LoopOutcome {
  /** The booking the run kept, or null for a run that keeps none. */
  kept: { link: string; reference: CommitmentReference; state: RailState | 'unread' } | null
  cancelled: {
    link: string
    reference: CommitmentReference
    /** In micros. */
    reserve: bigint
    cancelledAt: bigint
    charge: LoopCharge
  }
}

/** A booking the run made, as a run that stops reports what it left in the lock. */
export interface LoopHeld {
  role: LoopRole
  link: string
  reference: CommitmentReference
  /** In micros. */
  reserve: bigint
  /** When the lock gives back what it still holds, at the latest. */
  releaseDate: bigint
  /** Whether the run asked the supplier to report a late-cancellation charge on it. */
  chargeAsked: boolean
  /**
   * `unknown` when the reserve's transaction went out and the chain didn't show whether it landed,
   * so the lock may hold nothing for it.
   */
  landed: 'yes' | 'unknown'
}

/**
 * Why the run stopped before it finished, with the reason code where one applies, and every
 * booking it made before it stopped, each still held in the business's lock.
 */
export class LoopStopped extends Error {
  readonly reason: ReasonCode | null
  readonly held: readonly LoopHeld[]
  constructor(
    message: string,
    reason: ReasonCode | null,
    options: { cause?: unknown; held?: readonly LoopHeld[] } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'LoopStopped'
    this.reason = reason
    this.held = options.held ?? []
  }
}

/**
 * A stop from anything that went wrong once the run had booked, carrying what the lock holds.
 * A refusal keeps its reason code, as does a refusal from Avow's API or a supplier.
 */
function stopWith(error: unknown, held: readonly LoopHeld[]): LoopStopped {
  const copy = held.map((h) => ({ ...h }))
  if (error instanceof LoopStopped) {
    return new LoopStopped(error.message, error.reason, { cause: error.cause, held: copy })
  }
  const message = error instanceof Error ? error.message : String(error)
  const reason =
    error instanceof Refusal ? error.code : error instanceof AvowApiError ? error.reason : null
  return new LoopStopped(`The run stopped: ${message}`, reason, { cause: error, held: copy })
}

/** What the run stands on, which `sandboxLoop` builds from the agent's folder. */
export interface LoopDeps {
  /** Avow's demo GPU supplier, by its business id, and the name it goes by. */
  supplier: { id: string; name: string }
  /** The reserve of each booking, in dollars. */
  reserve: number
  /** What the run books and how long it follows, `WHOLE_LOOP` when left out. */
  shape?: LoopShape
  agent: Pick<
    SandboxAgent,
    'bookable' | 'mandate' | 'mandateHash' | 'check' | 'left' | 'dailyLeft' | 'book'
  >
  /** Asks Avow to record the business cancelling a commitment, with Avow's own time. */
  cancel(commitmentId: Hex): Promise<{ cancelledAt: bigint }>
  /** Asks the demo supplier to report the late-cancellation charge on one of its bookings. */
  askForLateCharge(commitmentId: Hex, mandate: Mandate): Promise<LateChargeReport>
  /** What the business's lock holds for a commitment now, or null when it holds nothing. */
  backing(commitmentId: Hex): Promise<LockedBacking | null>
  /** Seconds Avow keeps a late cancellation from each moment it's measured against. */
  clockMargin: bigint
  /** Unix seconds. */
  now(): bigint
  sleep(ms: number): Promise<void>
  onStep(step: LoopStep): void
}

/** When the late window opens and closes for terms, as `lateWindowOf` reads it. */
const lateWindowOfTerms = (terms: Pick<Terms, 'remedies'>) => lateWindowOf(terms.remedies)

/** Resolution fields the late window doesn't depend on, for reading a booking's window ahead. */
const NO_RESOLUTION = { arbiter: zeroAddress, day90SupplierShareBps: 0 }

/** Seconds the run keeps inside the late window for the cancellation request itself. */
const CANCEL_ROOM = 30n

const POLL_MS = 5000
/** Seconds past a deadline the run waits for Avow's clock, or its settlement service, to act. */
const SLACK = 10n
/** Seconds Avow takes at most to confirm or refer a report on testnet, with a minute to spare. */
const CONFIRM_WITHIN = 360n
/** Seconds past the release date the run waits for the release before it reports where it stands. */
const RELEASE_WITHIN = 300n
/** Seconds past the contest window's close the run waits for the lock to pay a confirmed charge. */
const PAYMENT_WITHIN = 300n

/** Runs the loop, as the module's comment sets out. */
export async function runLoop(d: LoopDeps): Promise<LoopOutcome> {
  const { booking } = await checkLoop(d)
  const held: LoopHeld[] = []
  try {
    return await bookAndFollow(d, d.shape ?? WHOLE_LOOP, booking, held)
  } catch (error) {
    throw stopWith(error, held)
  }
}

/**
 * Everything the loop reads before it books, so nothing is booked for a run that can't finish: the
 * late window against the testnet's clock margin, the demo supplier and the right to cancel in the
 * mandate, the mandate check on one booking, and room for every reserve at once and in the key's
 * day. It throws the `LoopStopped` a run would stop with, and answers with the booking the run
 * makes and how many of them. It signs and sends nothing, so it's also what a dry run reports.
 */
export async function checkLoop(
  d: Omit<LoopDeps, 'cancel' | 'askForLateCharge' | 'backing' | 'now' | 'sleep' | 'onStep'>,
): Promise<{ booking: SandboxBooking; bookings: number }> {
  const { agent, supplier } = d
  const shape = d.shape ?? WHOLE_LOOP
  const reserve = micros(d.reserve, 'reserve')
  const count = shape.keep ? 2n : 1n
  const reserves = shape.keep ? `two reserves of $${d.reserve}` : `a reserve of $${d.reserve}`
  const booking: SandboxBooking = {
    supplier: supplier.id,
    resource: LOOP_RESOURCE,
    reserve: d.reserve,
  }

  // Everything that would stop the run part way is read first, so nothing is booked for a run
  // that can't finish.
  const window = lateWindowOfTerms(
    sandboxTerms({ deployment: NO_RESOLUTION, resource: LOOP_RESOURCE, reserve, now: 0n }),
  )
  if (window.closes - window.opens < 2n * (d.clockMargin + SLACK) + CANCEL_ROOM) {
    throw new LoopStopped(
      `The testnet keeps a clock margin of ${d.clockMargin} seconds, too wide for Avow to confirm a late cancellation inside the run's ${window.closes - window.opens}-second late window, so the run books nothing.`,
      null,
    )
  }
  if (!(await agent.bookable()).some((s) => s.id === supplier.id)) {
    throw new LoopStopped(
      `Your agent's mandate doesn't name ${supplier.name}, ${supplier.id}, so it can't book there. Ask your administrator to add it to the agent's suppliers in the console, then run this again.`,
      'mandate.supplier_not_allowed',
    )
  }
  if (!agent.mandate.message.actions.includes('cancel')) {
    throw new LoopStopped(
      "Your agent's mandate doesn't let it cancel, so it can't show a late cancellation. Ask your administrator for a mandate that does, then run this again.",
      'mandate.action_not_permitted',
    )
  }
  const checked = await agent.check(booking)
  if (!checked.passes) {
    throw new LoopStopped(
      `A $${d.reserve} booking wouldn't pass right now. The ${checked.layer} refuses it with ${checked.code}.`,
      checked.code,
    )
  }
  // The run approves nothing and asks nobody, so a booking the mandate hands to a person stops it.
  if (checked.needsAdministrator) {
    throw new LoopStopped(
      `Your agent's mandate asks your administrator before a $${d.reserve} booking, and this run asks nobody, so it books nothing. Run it with a smaller --reserve, or once your administrator signs a mandate that doesn't ask before a booking this size.`,
      'approval.human_required',
    )
  }
  const [left, dailyLeft] = await Promise.all([agent.left(), agent.dailyLeft()])
  if (fromDollars(left) < count * reserve) {
    throw new LoopStopped(
      `The run books ${reserves}${shape.keep ? ' at once' : ''}, and your agent has $${left} of authority left. Run it with a smaller --reserve.`,
      'mandate.over_open_reserves_cap',
    )
  }
  if (dailyLeft !== null && fromDollars(dailyLeft) < count * reserve) {
    throw new LoopStopped(
      `The run moves ${reserves}, and your agent's key can move $${dailyLeft} more today. Run it with a smaller --reserve, or tomorrow.`,
      'keychain.over_daily_limit',
    )
  }

  return { booking, bookings: Number(count) }
}

/** Everything the run does once its checks pass, adding each booking to `held` as it's made. */
async function bookAndFollow(
  d: LoopDeps,
  shape: LoopShape,
  booking: SandboxBooking,
  held: LoopHeld[],
): Promise<LoopOutcome> {
  const { supplier } = d
  // The booking to cancel goes first, so its free cancellation ends first.
  const late = await book(d, 'cancelled', booking, held)
  const kept = shape.keep ? await book(d, 'kept', booking, held) : null
  const [lateAccepted, keptAccepted] = await Promise.all([
    late.commitment.accepted(),
    kept?.commitment.accepted() ?? null,
  ])
  for (const [role, accepted] of [
    ['cancelled', lateAccepted],
    ...(keptAccepted === null ? [] : [['kept', keptAccepted] as const]),
  ] as const) {
    if (!accepted) {
      throw new LoopStopped(
        `${supplier.name} didn't accept the booking to be ${role} before its deadline, so the lock gives the reserve back and the run stops.`,
        null,
      )
    }
    d.onStep({ type: 'accepted', role })
  }

  // Avow confirms the charge only for a cancellation the clock margin inside the late window, which
  // opens when free cancellation ends and closes when a no-show can be reported, and the margin
  // before the report.
  const opens = late.freeCancelBy + d.clockMargin
  const closes = late.noShowFrom - d.clockMargin
  const margin = d.clockMargin + SLACK
  const cancelFrom = late.freeCancelBy + margin
  const cancelBy = late.noShowFrom - margin
  if (d.now() < cancelFrom) {
    d.onStep({ type: 'waiting', until: cancelFrom, for: 'free_cancellation' })
    await waitUntil(d, cancelFrom)
  }
  if (d.now() > cancelBy) {
    throw new LoopStopped(
      `It's too late to cancel at least ${d.clockMargin} seconds before a no-show can be reported, which Avow needs to confirm a charge, so the run cancels nothing.`,
      null,
    )
  }
  const id = late.commitment.reference.commitmentId
  const lateTerms = cancellationTermsOf(late.commitment.commitment.terms)
  d.onStep({ type: 'cancelling', terms: lateTerms, now: d.now() })
  const { cancelledAt } = await cancelOnce(d, id)
  d.onStep({ type: 'cancelled', cancelledAt, terms: lateTerms })
  // The time that counts is the one Avow recorded, which can sit apart from this machine's clock.
  if (cancelledAt < opens || cancelledAt > closes) {
    throw new LoopStopped(
      `Avow recorded the cancellation at ${new Date(Number(cancelledAt) * 1000).toISOString()}, within its ${d.clockMargin}-second clock margin of the late window's ${cancelledAt < opens ? 'start' : 'end'}, so Avow would refer a charge to a ruling rather than confirm it. The run asks the supplier for no charge.`,
      null,
    )
  }
  await waitUntil(d, cancelledAt + margin)
  const lateHeld = held.find((h) => h.role === 'cancelled')
  if (lateHeld) lateHeld.chargeAsked = true
  const report = await d.askForLateCharge(id, late.mandate).catch((error: unknown) => {
    const reason = error instanceof AvowApiError ? error.reason : null
    throw new LoopStopped(
      `${supplier.name} didn't report the charge: ${error instanceof Error ? error.message : String(error)}`,
      reason ?? 'service.unavailable',
      { cause: error },
    )
  })
  d.onStep({ type: 'reported', amount: report.amount, transaction: report.transaction })

  const confirmBy = d.now() + CONFIRM_WITHIN
  d.onStep({
    type: 'waiting',
    until: confirmBy,
    for: kept ? 'confirmation_and_release' : 'confirmation',
  })
  const [confirmed, keptState] = await Promise.all([
    followCharge(d, id, report, confirmBy, late.contestWindow),
    kept
      ? follow(
          d,
          kept.commitment.reference.commitmentId,
          kept.releaseDate + RELEASE_WITHIN,
          (b) => b?.state === 'released',
        )
      : null,
  ])
  const charge = shape.untilPaid ? await followPayment(d, id, confirmed) : confirmed
  return {
    kept: kept && {
      link: kept.commitment.link,
      reference: kept.commitment.reference,
      state: keptState === undefined ? 'unread' : (keptState?.state ?? 'none'),
    },
    cancelled: {
      link: late.commitment.link,
      reference: late.commitment.reference,
      reserve: late.reserve,
      cancelledAt,
      charge,
    },
  }
}

/**
 * Follows a confirmed charge past its contest window until the lock pays it, or the wait runs
 * out. A charge that wasn't confirmed has no time to pay, so it stands as it was read.
 */
async function followPayment(d: LoopDeps, id: Hex, charge: LoopCharge): Promise<LoopCharge> {
  if (charge.outcome !== 'confirmed' || charge.paysAt === null) return charge
  const due = charge.paysAt + SLACK
  d.onStep({ type: 'waiting', until: due, for: 'payment' })
  await waitUntil(d, due)
  const paid = await follow(d, id, charge.paysAt + PAYMENT_WITHIN, (b) => b?.state === 'charged')
  // A charge still confirmed, or never read again, is past the time it was due to pay.
  if (paid === undefined) return { ...charge, outcome: 'payment_overdue' }
  const outcome = chargeOutcome(paid, 'confirmed')
  return {
    ...charge,
    outcome: outcome === 'confirmed' ? 'payment_overdue' : outcome,
    held: paid?.held ?? 0n,
  }
}

/** One booking, with the mandate it was made under and the times its terms set. */
async function book(d: LoopDeps, role: LoopRole, booking: SandboxBooking, held: LoopHeld[]) {
  d.onStep({ type: 'booking', role })
  const commitment: SandboxCommitment = await d.agent.book(booking).catch((error: unknown) => {
    // A reserve that may sit in the lock is reported as held, though the booking didn't finish.
    if (error instanceof UnsettledCommitment) {
      held.push({
        role,
        link: error.link,
        reference: error.reference,
        reserve: error.amount,
        releaseDate: error.releaseDate,
        chargeAsked: false,
        landed: error.landed,
      })
    }
    throw error
  })
  const { terms, agreement } = commitment.commitment
  const mandate = d.agent.mandate
  const { opens: freeCancelBy, closes: noShowFrom } = lateWindowOfTerms(terms)
  const releaseDate = terms.backing.releaseDate
  d.onStep({
    type: 'booked',
    role,
    link: commitment.link,
    reference: commitment.reference,
    reserve: terms.backing.amount,
    freeCancelBy,
    releaseDate,
  })
  held.push({
    role,
    link: commitment.link,
    reference: commitment.reference,
    reserve: terms.backing.amount,
    releaseDate,
    chargeAsked: false,
    landed: 'yes',
  })
  // The supplier takes a request about a booking only with the mandate its agreement names.
  if (agreement.message.mandateHash.toLowerCase() !== d.agent.mandateHash.toLowerCase()) {
    throw new LoopStopped(
      "Your administrator replaced the agent's mandate while it booked, so the run stops before it cancels anything.",
      null,
    )
  }
  return {
    commitment,
    reserve: terms.backing.amount,
    mandate: mandate.message,
    freeCancelBy,
    noShowFrom,
    releaseDate,
    contestWindow: terms.resolution.contestWindow,
  }
}

/**
 * Asks Avow to record the cancellation, asking again a little later while Avow's clock says free
 * cancellation is still open, since its clock and this machine's can differ by a few seconds.
 */
async function cancelOnce(d: LoopDeps, id: Hex): Promise<{ cancelledAt: bigint }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await d.cancel(id)
    } catch (error) {
      const early = error instanceof AvowApiError && error.reason === 'commitment.cancel_on_lock'
      if (!early || attempt >= 4) {
        const reason = error instanceof AvowApiError ? error.reason : null
        throw new LoopStopped(
          `Avow didn't record the cancellation: ${error instanceof Error ? error.message : String(error)}`,
          reason,
          { cause: error },
        )
      }
      await d.sleep(POLL_MS * 2)
    }
  }
}

async function waitUntil(d: LoopDeps, at: bigint): Promise<void> {
  while (d.now() < at) {
    const ms = Number(at - d.now()) * 1000
    await d.sleep(Math.min(ms, POLL_MS))
  }
}

/**
 * Reads a commitment on the lock until `done` holds or `until` passes, and gives the last read, or
 * undefined when no read succeeded. A read that fails is read again.
 */
async function follow(
  d: LoopDeps,
  id: Hex,
  until: bigint,
  done: (b: LockedBacking | null) => boolean,
): Promise<LockedBacking | null | undefined> {
  let last: LockedBacking | null | undefined
  for (;;) {
    const read = await d.backing(id).catch(() => undefined)
    if (read !== undefined) last = read
    if (read !== undefined && done(read)) return read
    if (d.now() >= until) return last
    await d.sleep(POLL_MS)
  }
}

/** Follows a report until Avow confirms it or refers it to a ruling, or the wait runs out. */
async function followCharge(
  d: LoopDeps,
  id: Hex,
  report: LateChargeReport,
  until: bigint,
  contestWindow: bigint,
): Promise<LoopCharge> {
  const answered = (b: LockedBacking | null) =>
    b !== null && !(b.state === 'accepted' && b.hasReport)
  const held = await follow(d, id, until, answered)
  const outcome = chargeOutcome(held, report.outcome)
  return {
    amount: report.amount,
    transaction: report.transaction,
    outcome,
    paysAt:
      outcome === 'confirmed' && held && held.chargeStart > 0n
        ? held.chargeStart + contestWindow
        : null,
    held: held === undefined ? null : (held?.held ?? 0n),
  }
}

/** What the lock shows of a report, in the supplier's words for it. */
function chargeOutcome(
  held: LockedBacking | null | undefined,
  reported: LateChargeOutcome,
): LateChargeOutcome {
  if (held === undefined) return reported
  if (held === null) return 'ended'
  switch (held.state) {
    case 'accepted':
      return held.hasReport ? 'awaiting_avow' : 'withdrawn'
    case 'charge_pending':
      return 'confirmed'
    case 'charged':
      return 'charged'
    case 'paused':
      return 'ruling'
    default:
      return 'ended'
  }
}

export interface SandboxLoopOptions
  extends Pick<SandboxAgentOptions, 'fetch' | 'store' | 'screenUrl' | 'deployment' | 'log'> {
  /** The reserve of each booking, in dollars, `LOOP_RESERVE` by default. */
  reserve?: number
  /** What the run books and how long it follows, `WHOLE_LOOP` by default. */
  shape?: LoopShape
  onStep?: (step: LoopStep) => void
}

/** The business id of Avow's demo GPU supplier, from the profile it serves where the deployment says. */
export async function demoSupplierId(
  deployment: Pick<SandboxDeployment, 'supplierUrl'>,
  send: typeof fetch,
): Promise<string> {
  return (await httpSupplier(deployment.supplierUrl, send)).profile.businessId
}

/**
 * Runs the loop from the agent in the store, with only the agent's own key, against the demo GPU
 * supplier the deployment names.
 */
export async function sandboxLoop(options: SandboxLoopOptions = {}): Promise<LoopOutcome> {
  return runLoop(await loopDeps(options))
}

/**
 * The loop's checks alone, from the agent in the store, as `checkLoop` runs them. Nothing is
 * booked, signed or sent.
 */
export async function checkSandboxLoop(
  options: SandboxLoopOptions = {},
): Promise<{ booking: SandboxBooking; bookings: number }> {
  return checkLoop(await loopDeps(options))
}

/** What the loop stands on, built from the agent's folder. */
async function loopDeps(options: SandboxLoopOptions): Promise<LoopDeps> {
  // The deployment is read once here and handed on, so the run fetches config.json once.
  const { send, deployment, agentKey, domain, store, screenUrl } = await agentContext(options)
  const supplierId = await demoSupplierId(deployment, send)
  const agent = await sandboxAgent({
    store,
    screenUrl,
    deployment,
    session: null,
    fetch: send,
    ...(options.log ? { log: options.log } : {}),
  })
  const client = moderatoClient(deployment.rpcUrl)
  const records = httpAvowApi({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(agentKey),
    domain,
    retryFor: 120n,
    fetch: send,
  }).records
  return {
    supplier: { id: supplierId, name: DEMO_SUPPLIER_NAME },
    reserve: options.reserve ?? LOOP_RESERVE,
    ...(options.shape ? { shape: options.shape } : {}),
    clockMargin: deployment.clockMargin ?? DEFAULT_CLOCK_MARGIN,
    agent,
    cancel: (commitmentId) => records.cancel({ commitmentId }),
    askForLateCharge: (commitmentId, mandate) =>
      askForLateCharge({
        supplierUrl: deployment.supplierUrl,
        key: agentRequestKey(agentKey),
        domain,
        commitmentId,
        mandate,
        fetch: send,
      }),
    backing: (commitmentId) => readBacking(client, domain.verifyingContract, commitmentId, 'buyer'),
    now: () => BigInt(Math.floor(Date.now() / 1000)),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onStep: options.onStep ?? (() => {}),
  }
}

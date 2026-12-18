import { formatUsd, DEMO_SUPPLIER_NAME as SUPPLIER } from '@avow-finance/spec'
import { moderatoTransactionUrl } from '../moderato.js'
import {
  afterLateCancelWords,
  beforeCancelWords,
  cancellationStanding,
} from '../sandbox/cancellation.js'
import {
  checkSandboxLoop,
  LOOP_RESERVE,
  type LoopHeld,
  type LoopOutcome,
  type LoopStep,
  LoopStopped,
  sandboxLoop,
} from '../sandbox/loop.js'
import { micros } from '../sandbox/terms.js'
import { DRY_RUN_WORDS, seconds, tell, tellReason, usd } from './cli-output.js'
import { fileStore } from './platform.js'

const at = (unix: bigint) => new Date(Number(unix) * 1000).toISOString()

/** What `avow-sandbox loop` takes, read from its arguments, or why it can't run. */
export function readLoopArgs(
  args: readonly string[],
  command = 'loop',
): { reserve: number } | { error: string } {
  let reserve = LOOP_RESERVE
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (flag !== '--reserve') return { error: `${command} doesn't take ${flag}` }
    const value = Number(args[++i])
    try {
      micros(value, 'reserve')
    } catch {
      return { error: '--reserve needs a number of dollars, such as 10 or 12.50' }
    }
    reserve = value
  }
  return { reserve }
}

/** What the run says before it books anything, so nobody is surprised by what it spends. */
export function introLines(reserve: number): string[] {
  const each = micros(reserve, 'reserve')
  return [
    `Your agent books one H100 for four minutes, twice, from ${SUPPLIER}, each backed by a ${formatUsd(each)} reserve in your business's lock. It keeps one and cancels the other late.`,
    `The late cancellation costs your business ${formatUsd(each / 2n)} of its test dollars, the charge its terms allow, and every other dollar comes back. It all runs on Tempo's Moderato testnet, within the limits your administrator signed, and takes about ten minutes.`,
  ]
}

/** What a run says it waits for. */
function waitingLine(step: Extract<LoopStep, { type: 'waiting' }>): string {
  switch (step.for) {
    case 'free_cancellation':
      return `Waiting until ${at(step.until)}, when free cancellation has ended, so the cancellation counts as late.`
    case 'payment':
      return `Waiting until ${at(step.until)}, past the close of the contest window, when the lock pays the charge unless your business contests it first.`
    case 'confirmation':
      return `Waiting for Avow to confirm the charge, by ${at(step.until)}.`
    case 'confirmation_and_release':
      return `Waiting for Avow to confirm the charge, by ${at(step.until)}, and for the kept booking's release.`
  }
}

/** The line a step prints. */
export function stepLine(step: LoopStep): string {
  const which = (role: 'kept' | 'cancelled') =>
    role === 'kept' ? 'the booking it keeps' : 'the booking it cancels'
  switch (step.type) {
    case 'booking':
      return `Booking ${which(step.role)}.`
    case 'booked':
      return `Reserved ${formatUsd(step.reserve)} for ${which(step.role)}, ${step.reference.commitmentId}. Free cancellation ends at ${at(step.freeCancelBy)} and the reserve releases at ${at(step.releaseDate)}. Anyone can check it at ${step.link}`
    case 'accepted':
      return `${SUPPLIER} accepted ${which(step.role)} on the lock.`
    case 'waiting':
      return waitingLine(step)
    case 'cancelling':
      return (
        beforeCancelWords(
          cancellationStanding({ ...step.terms, state: 'accepted', hasReport: false }, step.now),
          at,
        ) ?? 'Cancelling the booking it cancels.'
      )
    case 'cancelled':
      return afterLateCancelWords(step.terms, step.cancelledAt, at).join(' ')
    case 'reported':
      return `${SUPPLIER} reported a late-cancellation charge of ${formatUsd(step.amount)}, the most its terms allow, in ${moderatoTransactionUrl(step.transaction)}`
  }
}

/** What the run prints once it stops following both bookings. */
export function outcomeLines(o: LoopOutcome): string[] {
  const kept =
    o.kept === null
      ? []
      : [
          o.kept.state === 'released'
            ? `The lock gave the kept booking's whole reserve back to your business at its release date. ${o.kept.link}`
            : `The kept booking's release is due and hasn't landed yet. Avow's settlement service sends it, and anyone can, so check it again shortly. ${o.kept.link}`,
        ]
  const c = o.cancelled.charge
  const { reserve } = o.cancelled
  // What the lock was read to hold says what came back, and a run that read nothing says less.
  const whileConfirmed =
    c.held === null
      ? 'the rest of the reserve went back to your business'
      : c.held >= reserve
        ? `the lock holds the whole ${formatUsd(reserve)} reserve until the charge pays`
        : `the lock gave ${formatUsd(reserve - c.held)} of the ${formatUsd(reserve)} reserve back to your business and holds ${formatUsd(c.held)} for the charge`
  const afterPaid =
    c.held === null
      ? 'the rest of the reserve went back to your business'
      : c.held === 0n
        ? `the lock holds nothing more for the booking, so the other ${formatUsd(reserve - c.amount)} of the ${formatUsd(reserve)} reserve is back with your business`
        : `the lock still holds ${formatUsd(c.held)} for the booking`
  const charge = (() => {
    switch (c.outcome) {
      case 'confirmed':
        return `Avow confirmed the ${formatUsd(c.amount)} late-cancellation charge from its own record of the cancellation, and ${whileConfirmed}.${c.paysAt ? ` The charge pays the supplier at ${at(c.paysAt)}, once the contest window closes, unless your business contests it first.` : ''}`
      case 'charged':
        return `The ${formatUsd(c.amount)} late-cancellation charge has paid the supplier, and ${afterPaid}.`
      case 'payment_overdue':
        return `Avow confirmed the ${formatUsd(c.amount)} late-cancellation charge, and its payment to the supplier was due${c.paysAt ? ` at ${at(c.paysAt)}, when the contest window closed,` : ''} and hadn't landed on the lock when the run stopped waiting. Avow's settlement service sends it, and anyone can, so check it again shortly.`
      case 'ruling':
        return `Avow referred the ${formatUsd(c.amount)} late-cancellation charge to a ruling, so the lock holds it until someone rules, and gives it back to your business in full if nobody has by the lock's day-90 deadline, since Avow never confirmed it.`
      case 'awaiting_avow':
        return `The lock holds the ${formatUsd(c.amount)} late-cancellation report, and Avow hadn't answered it when the run stopped waiting.`
      default:
        return `The late-cancellation report stands as ${c.outcome} on the lock.`
    }
  })()
  return [...kept, `${charge} ${o.cancelled.link}`]
}

/**
 * What a run that stopped prints, its reason code and every reserve it left in the lock, with when
 * each comes back and the link to check it.
 */
export function stoppedLines(stop: LoopStopped): string[] {
  const held = (h: LoopHeld) => {
    const which = h.role === 'kept' ? 'the booking it was to keep' : 'the booking it was to cancel'
    const id = h.reference.commitmentId
    const holds =
      h.landed === 'unknown'
        ? `Your business's lock may hold ${formatUsd(h.reserve)} for ${which}, ${id}, since its reserve's transaction went out and the chain didn't show whether it landed. If it did, it comes back whole by its release date, ${at(h.releaseDate)}.`
        : `Your business's lock holds ${formatUsd(h.reserve)} for ${which}, ${id}. It comes back whole by its release date, ${at(h.releaseDate)}${h.chargeAsked ? ', less the late-cancellation charge the run asked the supplier for if Avow confirms it' : ''}.`
    const ruling = h.chargeAsked
      ? " If Avow refers that charge to a ruling instead, the lock keeps it until someone rules, which can be after the release date, and gives it back to your business in full if nobody has by the lock's day-90 deadline."
      : ''
    return `${holds}${ruling} Check it at ${h.link}`
  }
  return [
    stop.message,
    ...(stop.reason ? [`The reason code is ${stop.reason}.`] : []),
    ...(stop.held.length === 0
      ? ['The run booked nothing, so nothing is held.']
      : stop.held.map(held)),
  ]
}

/**
 * `avow-sandbox loop [--reserve <dollars>]`. The agent in this folder, once its business approved
 * it, books twice with Avow's demo GPU supplier, keeps one booking and cancels the other late, and
 * prints what the lock and Avow did with each. It acts with only the agent's key.
 */
export async function loopCommand(args: readonly string[], dryRun = false): Promise<void> {
  const read = readLoopArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  for (const line of introLines(read.reserve)) console.log(line)
  try {
    if (dryRun) {
      // The checks the run makes before it books, and nothing after them.
      const checked = await checkSandboxLoop({ store: fileStore(), reserve: read.reserve })
      const each = micros(read.reserve, 'reserve')
      tell({
        status: 'would_pass',
        supplier: checked.booking.supplier,
        bookings: checked.bookings,
        reserveEach: usd(each),
        lateCharge: usd(each / 2n),
      })
      console.log(
        `Both bookings would pass your agent's mandate check now, with room for every reserve at once and in the key's day. The check can't know Avow's relay budget or the supplier's own answer. ${DRY_RUN_WORDS}`,
      )
      return
    }
    const outcome = await sandboxLoop({
      store: fileStore(),
      reserve: read.reserve,
      onStep: (step) => console.log(stepLine(step)),
    })
    tell(loopFacts(outcome))
    for (const line of outcomeLines(outcome)) console.log(line)
  } catch (error) {
    const lines =
      error instanceof LoopStopped
        ? stoppedLines(error)
        : [error instanceof Error ? error.message : String(error)]
    if (error instanceof LoopStopped) {
      tell({ status: 'stopped', held: error.held.map(heldFacts) })
      if (error.reason) tellReason(error.reason)
    }
    for (const line of lines) console.error(line)
    process.exitCode = 1
  }
}

/** A reserve a stopped run left in the lock, as `--json` gives it. */
const heldFacts = (h: LoopHeld): Record<string, unknown> => ({
  role: h.role,
  commitmentId: h.reference.commitmentId,
  reserve: usd(h.reserve),
  landed: h.landed,
  releaseDate: seconds(h.releaseDate),
  link: h.link,
})

/** How a finished run ended, as `--json` gives it: the kept booking and the cancelled one's charge. */
export function loopFacts(o: LoopOutcome): Record<string, unknown> {
  const c = o.cancelled.charge
  return {
    status: 'finished',
    kept: o.kept && { state: o.kept.state, link: o.kept.link },
    cancelled: {
      reserve: usd(o.cancelled.reserve),
      link: o.cancelled.link,
      charge: {
        outcome: c.outcome,
        amount: usd(c.amount),
        held: c.held === null ? null : usd(c.held),
        paysAt: c.paysAt ? seconds(c.paysAt) : null,
      },
    },
  }
}

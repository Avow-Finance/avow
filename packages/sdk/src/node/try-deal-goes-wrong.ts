import { formatUsd } from '@avow-finance/spec'
import { zeroAddress } from 'viem'
import {
  DEMO_SUPPLIER_NAME,
  LOOP_RESOURCE,
  type LoopShape,
  LoopStopped,
  type SandboxLoopOptions,
  sandboxLoop,
} from '../sandbox/loop.js'
import { micros, sandboxTerms } from '../sandbox/terms.js'
import { outcomeLines, stepLine, stoppedLines } from './loop.js'
import type { TryEnd } from './try-ask.js'

/**
 * `avow-sandbox try deal-goes-wrong`. The agent books once with Avow's demo GPU supplier, a test
 * business, and cancels after free cancellation has ended. The supplier reports the late charge
 * the terms allow, Avow confirms it from its own record of the cancellation, and the run follows
 * the charge past the contest window until the lock pays it and what's left of the reserve is back
 * with the business. It runs the same steps as `loop`, with one booking in place of two.
 */

/** One booking, cancelled late, followed until the lock pays the charge. */
export const DEAL_GOES_WRONG: LoopShape = { keep: false, untilPaid: true }

const minutes = (seconds: bigint) => `${seconds / 60n}-minute`

/** What the run says before it books anything, read from the terms a booking would carry. */
export function dealGoesWrongIntro(reserve: number): string[] {
  const amount = micros(reserve, 'reserve')
  const terms = sandboxTerms({
    deployment: { arbiter: zeroAddress, day90SupplierShareBps: 0 },
    resource: LOOP_RESOURCE,
    reserve: amount,
    now: 0n,
  })
  const late = terms.remedies.charges.find((c) => c.kind === 'lateCancellation')?.amount ?? 0n
  const contest = terms.resolution.contestWindow
  return [
    `Your agent books one H100 for four minutes from ${DEMO_SUPPLIER_NAME}, backed by a ${formatUsd(amount)} reserve in your business's lock, then cancels once free cancellation has ended, which makes the cancellation late.`,
    `The supplier reports the ${formatUsd(late)} late-cancellation charge the terms allow, Avow confirms it from its own record of the cancellation, and the lock pays it to the supplier when the ${minutes(contest)} contest window closes. Your business spends ${formatUsd(late)} of its test dollars, and the other ${formatUsd(amount - late)} comes back.`,
    `Nobody is asked to approve anything. It runs within the limits your administrator already signed, on Tempo's Moderato testnet, and takes about twenty minutes. Contesting the charge is how a business disputes one, and this run leaves it uncontested.`,
  ]
}

/** Runs the scenario, saying each step through `log`. */
export async function runDealGoesWrong(
  options: Pick<SandboxLoopOptions, 'store' | 'reserve'> & {
    reserve: number
    log: (line: string) => void
    run?: typeof sandboxLoop
  },
): Promise<TryEnd> {
  const { log } = options
  for (const line of dealGoesWrongIntro(options.reserve)) log(line)
  try {
    const outcome = await (options.run ?? sandboxLoop)({
      ...(options.store ? { store: options.store } : {}),
      reserve: options.reserve,
      shape: DEAL_GOES_WRONG,
      onStep: (step) => log(stepLine(step)),
    })
    for (const line of outcomeLines(outcome)) log(line)
    // The scenario follows the charge until the lock pays it, and anything short of that is said
    // as it stands above and ends it unfinished.
    const { charge } = outcome.cancelled
    if (charge.outcome === 'charged') return { ok: true }
    return {
      ok: false,
      why:
        charge.outcome === 'payment_overdue'
          ? "The scenario stopped before it saw the lock pay the charge, so it didn't finish."
          : "The charge didn't reach the point where the lock pays it, so the scenario didn't finish.",
      reason: null,
    }
  } catch (error) {
    if (!(error instanceof LoopStopped)) throw error
    return { ok: false, why: stoppedLines(error).join('\n'), reason: error.reason }
  }
}

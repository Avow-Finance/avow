import {
  type Call,
  evidenceNote,
  fileReport,
  type OnSent,
  type ReportOutcome,
  reportOutcome,
} from '@avow-finance/sdk'
import { type ChargeKind, type HashSigner, readCommitmentId } from '@avow-finance/spec'
import {
  type ChainReader,
  formatDuration,
  formatLockAmount,
  type LockedBacking,
  listedToken,
  type ReportConfig,
} from '@avow-finance/verifier'
import type { Hex } from 'viem'
import { showDisclosure } from './disclosure.js'
import type { Booking, SupplierStore } from './store.js'

export { evidenceNote, type ReportOutcome, reportOutcome }

export interface ReportChargeDeps {
  store: SupplierStore
  /** The verifier's settings for a report, with the supplier's signing key. */
  config: ReportConfig
  chain: ChainReader
  signingKey: HashSigner
  /** Sends a call the signing key pays the fee for, and resolves with its receipt once it lands. */
  send: (call: Call, onSent: OnSent) => Promise<{ status: 'success' | 'reverted' }>
  /** The latest block's time, which the lock judges a report's timing by. */
  chainTime: () => Promise<bigint>
  /** The latest finalized block's time. */
  finalizedTime: () => Promise<bigint>
  /** Waits between reads of the lock while Avow decides. */
  wait: () => Promise<void>
  log: (line: string) => void
}

/**
 * What `report` takes, the booking or none for the latest accepted one, and whether it reports a
 * no-show.
 */
export function reportArgs(args: readonly string[]): {
  commitmentId: Hex | null
  kind: ChargeKind
} {
  const flags = args.filter((a) => a.startsWith('--'))
  const ids = args.filter((a) => !a.startsWith('--'))
  const unknown = flags.filter((f) => f !== '--no-show')
  if (unknown.length > 0) throw new Error(`report takes no ${unknown.join(' or ')}`)
  const [id, ...rest] = ids
  if (rest.length > 0) throw new Error('report takes one commitment id at most')
  const commitmentId = id === undefined ? null : readCommitmentId(id)
  if (id !== undefined && !commitmentId) {
    throw new Error(`${id} isn't a commitment id, 32 bytes of hex`)
  }
  return { commitmentId, kind: flags.includes('--no-show') ? 'noShow' : 'lateCancellation' }
}

/**
 * Reports a charge on a booking the supplier accepted, the one named or the latest. It writes the
 * note the report's evidence hash covers to the store, has the verifier build the report from the
 * lock, signs it once its disclosure is shown, and sends it from the signing key, which pays its
 * own fee. The transaction's hash is recorded before its bytes go out. Then it follows the lock
 * until Avow confirms the charge or refers it to a ruling, or the report's deadline passes.
 *
 * A report the store shows sent is never sent twice. Once the lock's report count reaches the
 * report's number, it landed, and this follows it whatever became of it, a withdrawal included.
 * While it may still land, this stops and says so, and only a report that can no longer land gives
 * way to a new one.
 */
export async function reportCharge(
  deps: ReportChargeDeps,
  args: { commitmentId: Hex | null; kind: ChargeKind },
): Promise<ReportOutcome> {
  const { store, chain, log } = deps
  const booking = args.commitmentId ? store.booking(args.commitmentId) : store.latestAccepted()
  if (!booking) {
    throw new Error(
      args.commitmentId
        ? `${store.dir} holds no booking for ${args.commitmentId}`
        : `${store.dir} holds no accepted booking yet`,
    )
  }
  const id = booking.commitmentId
  if (booking.status !== 'accepted') {
    throw new Error(
      `The booking ${id} is ${booking.status}, and only an accepted one takes a report`,
    )
  }

  const { report } = await fileReport(
    {
      ledger: store,
      config: deps.config,
      chain,
      signingKey: deps.signingKey,
      send: deps.send,
      chainTime: deps.chainTime,
      finalizedTime: deps.finalizedTime,
      disclose: (disclosure) => showDisclosure(disclosure, log),
      log,
    },
    {
      lock: booking.lock,
      commitmentId: id,
      kind: args.kind,
      note: (now) => evidenceNote(booking, args.kind, now),
    },
  )
  return follow(deps, booking, report.reportNumber)
}

/**
 * Follows the lock after report `reportNumber` lands, until Avow answers it or the report's
 * deadline passes, and says what became of it. Avow has the confirmation window from the first
 * report of a kind, so a report that landed by now has its deadline no later than a window from
 * now. A read that doesn't show the report yet comes from a node behind its block, so this waits
 * on it, and stops once the deadline passes without the report showing.
 */
async function follow(
  deps: ReportChargeDeps,
  booking: Booking,
  reportNumber: number,
): Promise<ReportOutcome> {
  const { chain, log } = deps
  const id = booking.commitmentId
  const lockInfo = await chain.lock(booking.lock)
  if (!lockInfo) throw new Error(`The lock ${booking.lock} isn't one Avow's factory made`)
  const deadline = (await deps.chainTime()) + lockInfo.timing.confirmWindow
  log(`waiting for Avow to confirm or refer the report on ${id}`)
  for (;;) {
    const held = await chain.backing(booking.lock, id, 'buyer')
    const pastDeadline = (await deps.chainTime()) >= deadline
    const outcome = reportOutcome(held, reportNumber, pastDeadline)
    if (held && outcome) {
      log(say(outcome, id, held, deps.config))
      return outcome
    }
    if (pastDeadline) {
      throw new Error(
        `The report on ${id} landed, but the node still shows the lock without it. Run report again to follow it.`,
      )
    }
    await deps.wait()
  }
}

/** What to tell the supplier a report has come to. */
function say(outcome: ReportOutcome, id: Hex, held: LockedBacking, config: ReportConfig): string {
  const token = listedToken(config.acceptedTokens, config.chainId, held.token)
  switch (outcome) {
    case 'confirmed':
      return `Avow confirmed the charge on ${id}. It pays ${formatLockAmount(held.held, token)} once the contest window of ${formatDuration(held.contestWindow)} closes, unless the business contests it first, and the rest of the reserve went back to the business.`
    case 'charged':
      return `The charge on ${id} has paid out.`
    case 'ruling':
      return `The report on ${id} went to a ruling. Avow referred it, the business contested it, or Avow didn't answer it in time.`
    case 'unanswered':
      return `Avow didn't confirm or refer the report on ${id} before its deadline, so it goes to a ruling.`
    case 'withdrawn':
      return `The supplier account withdrew the report on ${id}, so nothing comes of it.`
    case 'ended':
      return `The lock shows ${id} as ${held.state}.`
  }
}

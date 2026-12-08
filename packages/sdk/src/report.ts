import {
  CHARGE_KINDS,
  type ChargeKind,
  describeReason,
  type HashSigner,
  type ReasonCode,
} from '@avow-finance/spec'
import {
  CHARGE_NAMES,
  type ChainReader,
  type Disclosure,
  formatTime,
  type LockedBacking,
  MAX_REPORTS,
  prepareReport,
  type ReportConfig,
  reportCall,
  signReport,
} from '@avow-finance/verifier'
import { type Address, type Hex, keccak256, stringToHex } from 'viem'
import type { Call } from './lock.js'
import { type OnSent, SendError } from './send.js'

/**
 * A supplier's report of a charge on a commitment it accepted, from its own side: what it files,
 * how it keeps a record of what it sent, and what the lock shows became of it. The supplier
 * adapter and a selling agent in the sandbox both file a report this way, so a report the record
 * shows sent is never sent twice by either.
 */

/**
 * The report of a charge the supplier filed on a commitment. The note says which commitment and
 * kind it reports and when, and the report names the note's keccak256 as its evidence, so the
 * supplier keeps the note to show a ruling.
 */
export interface FiledReport {
  commitmentId: Hex
  /**
   * Which of the commitment's reports it is, 1 or 2. The lock's report count reaches it once the
   * report lands, which tells a landed report from one that never did, even after a withdrawal.
   */
  reportNumber: number
  kind: ChargeKind
  /** Base units of the lock's token. */
  amount: bigint
  note: string
  evidenceHash: Hex
  /** The report transaction last sent, once one has been, recorded before its bytes went out. */
  sent?: { hash: Hex; validBefore: bigint | null }
}

/** The longest note a filed report keeps. */
export const REPORT_NOTE_MAX = 1000

const isBytes32 = (v: unknown): v is string =>
  typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v)
const isDecimal = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).every((k) => keys.includes(k))
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A filed report read back from the JSON it was written as, with `toWire`. It refuses JSON that
 * doesn't hold exactly a report's fields, and a report whose evidence hash isn't its note's
 * keccak256, each with the words a reader says it in.
 */
export function readFiledReport(
  json: unknown,
):
  | { report: FiledReport }
  | { problem: "doesn't hold a report" | "holds an evidence hash its note doesn't give" } {
  const no = { problem: "doesn't hold a report" } as const
  const keys = ['commitmentId', 'reportNumber', 'kind', 'amount', 'note', 'evidenceHash', 'sent']
  if (!isObject(json) || !onlyKeys(json, keys)) return no
  const { commitmentId, reportNumber, kind, amount, note, evidenceHash, sent } = json
  if (!isBytes32(commitmentId) || !isBytes32(evidenceHash) || !isDecimal(amount)) return no
  if (!Number.isInteger(reportNumber) || (reportNumber as number) < 1) return no
  if ((reportNumber as number) > MAX_REPORTS) return no
  if (typeof kind !== 'string' || !Object.hasOwn(CHARGE_KINDS, kind)) return no
  if (typeof note !== 'string' || note.length < 1 || note.length > REPORT_NOTE_MAX) return no
  let sentAs: FiledReport['sent']
  if (sent !== undefined) {
    if (!isObject(sent) || !onlyKeys(sent, ['hash', 'validBefore'])) return no
    if (!isBytes32(sent.hash)) return no
    if (sent.validBefore !== null && !isDecimal(sent.validBefore)) return no
    sentAs = {
      hash: sent.hash.toLowerCase() as Hex,
      validBefore: sent.validBefore === null ? null : BigInt(sent.validBefore),
    }
  }
  const report: FiledReport = {
    commitmentId: commitmentId.toLowerCase() as Hex,
    reportNumber: reportNumber as number,
    kind: kind as ChargeKind,
    amount: BigInt(amount),
    note,
    evidenceHash: evidenceHash.toLowerCase() as Hex,
    ...(sentAs ? { sent: sentAs } : {}),
  }
  if (report.evidenceHash !== keccak256(stringToHex(note))) {
    return { problem: "holds an evidence hash its note doesn't give" }
  }
  return { report }
}

/** Where a supplier keeps the reports it filed, one for each commitment. */
export interface ReportLedger {
  /** The report filed on a commitment, or null when there's none. */
  report(commitmentId: Hex): FiledReport | null | Promise<FiledReport | null>
  /** Saves the report filed on a commitment, in place of any saved for it before. */
  putReport(report: FiledReport): unknown
}

/**
 * What the lock shows became of a report. `confirmed` while the confirmed charge waits for its
 * contest window to close, `charged` once it has paid, `ruling` once it's paused for a ruling,
 * `unanswered` when Avow let the report's deadline pass, `withdrawn` when the supplier account took
 * it back, and `ended` when the commitment ended another way.
 */
export type ReportOutcome =
  | 'confirmed'
  | 'charged'
  | 'ruling'
  | 'unanswered'
  | 'withdrawn'
  | 'ended'

/**
 * What report `reportNumber` has come to on the lock, or null while the read doesn't show it yet or
 * Avow hasn't answered it before its deadline. A node behind the report's block shows fewer reports
 * than its number, and a later report shows the supplier account withdrew it, since the lock takes
 * one at a time. A confirmed charge waits in `charge_pending`, and a referred or contested one in
 * `paused`.
 */
export function reportOutcome(
  held: LockedBacking | null,
  reportNumber: number,
  pastDeadline: boolean,
): ReportOutcome | null {
  if (!held || held.reportCount < reportNumber) return null
  if (held.reportCount > reportNumber) return 'withdrawn'
  switch (held.state) {
    case 'accepted':
      if (!held.hasReport) return 'withdrawn'
      return pastDeadline ? 'unanswered' : null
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

/** The commitment a report is filed on, as far as its evidence note names it. */
export interface ReportedCommitment {
  commitmentId: Hex
  lock: Address
  chainId: number
}

/** The note a report's evidence hash covers, which says what commitment and kind it reports and when. */
export function evidenceNote(c: ReportedCommitment, kind: ChargeKind, at: bigint): string {
  return `${CHARGE_NAMES[kind]} on booking ${c.commitmentId}, lock ${c.lock} on chain ${c.chainId}, reported at ${formatTime(at)}.`
}

/** A report refused before anything was signed, with the reason from the spec's list. */
export class ReportRefusal extends Error {
  readonly reason: ReasonCode
  constructor(reason: ReasonCode, message: string) {
    super(message)
    this.name = 'ReportRefusal'
    this.reason = reason
  }
}

/** What filing a report needs from the chain, with the supplier's signing key. */
export interface ReportChain {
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
}

export interface FileReportDeps extends ReportChain {
  ledger: ReportLedger
  /** Shown the report's disclosure before it's signed. */
  disclose?: (disclosure: Disclosure) => void
  log?: (line: string) => void
}

/** What to file: a charge of one kind on a commitment, for the most its terms allow unless named. */
export interface ReportTarget {
  lock: Address
  commitmentId: Hex
  kind: ChargeKind
  /** Base units of the lock's token. The most the terms let this kind of charge take when left out. */
  amount?: bigint
  /** The note the report's evidence hash covers, written at the chain's time. */
  note: (now: bigint) => string
}

/** A report on the lock: which of the commitment's reports it is, and the transaction that filed it. */
export interface LandedReport {
  report: FiledReport
  /** The transaction this call sent, or null when one sent earlier had already landed. */
  transaction: Hex | null
}

/**
 * Files the report of a charge on a commitment and answers once the lock holds it. It has the
 * verifier build the report from the lock, which refuses with a `ReportRefusal` before anything is
 * signed when the commitment isn't held with this signing key, isn't accepted, has a report open or
 * two already, carries no charge of the kind, or when the amount is more than the terms allow, the
 * charge can't be reported yet or the charge deadline has passed. The report is kept in the ledger
 * before it's signed, and the transaction's hash before its bytes go out.
 *
 * A report the ledger shows sent is never sent twice. Once the lock's report count reaches the
 * report's number it landed, and this answers with it whatever became of it since. While it may
 * still land this throws and says so, and only a report that can no longer land gives way to a new
 * one. The lock itself takes one report at a time and two at most, so no double send can charge
 * twice either.
 */
export async function fileReport(
  deps: FileReportDeps,
  target: ReportTarget,
): Promise<LandedReport> {
  const { ledger, chain } = deps
  const log = deps.log ?? (() => {})
  // Kept in lower case, so a ledger finds the report whatever case the caller wrote the id in.
  const id = target.commitmentId.toLowerCase() as Hex

  const filed = await ledger.report(id)
  if (filed?.sent) {
    // Read before the lock, since a report lands only before its validBefore. Once the finalized
    // time has passed that, a lock read afterwards shows whether it ever landed.
    const finalized = await deps.finalizedTime()
    const held = await chain.backing(target.lock, id, 'buyer')
    if (held && held.reportCount >= filed.reportNumber) {
      log(`the report sent in ${filed.sent.hash} landed on the lock, so no other is sent`)
      return { report: filed, transaction: null }
    }
    const { validBefore } = filed.sent
    if (validBefore === null || finalized <= validBefore) {
      throw new Error(
        `The report sent in ${filed.sent.hash} may still land. Run report again in a minute.`,
      )
    }
    log(`the report sent in ${filed.sent.hash} never landed, so a new one goes`)
  }

  const now = await deps.chainTime()
  const note = target.note(now)
  const evidenceHash = keccak256(stringToHex(note))
  const prepared = await prepareReport(
    {
      lock: target.lock,
      commitmentId: id,
      kind: target.kind,
      evidenceHash,
      now,
      ...(target.amount === undefined ? {} : { amount: target.amount }),
    },
    { config: deps.config, chain },
  )
  if (!prepared.ok) {
    throw new ReportRefusal(
      prepared.reason,
      `The verifier built no report for ${id}: ${describeReason(prepared.reason)} (${prepared.reason})`,
    )
  }
  deps.disclose?.(prepared.disclosure)
  const signed = await signReport(prepared, deps.signingKey, {
    disclosureId: prepared.disclosure.id,
  })
  const report: FiledReport = {
    commitmentId: id,
    reportNumber: prepared.reportNumber,
    kind: target.kind,
    amount: prepared.report.amount,
    note,
    evidenceHash,
  }
  await ledger.putReport(report)
  let transaction: Hex | null = null
  let receipt: { status: 'success' | 'reverted' }
  try {
    receipt = await deps.send(reportCall(signed), async (hash, validBefore) => {
      transaction = hash
      await ledger.putReport({ ...report, sent: { hash, validBefore } })
    })
  } catch (e) {
    if (e instanceof SendError && e.outcome === 'failed') {
      throw new Error(`Sending the report for ${id} failed, so the lock took none: ${e.message}`, {
        cause: e,
      })
    }
    throw e
  }
  if (receipt.status !== 'success') {
    throw new Error(`The report for ${id} reverted, so the lock didn't take it`)
  }
  log(`the lock took the report of ${CHARGE_NAMES[target.kind].toLowerCase()} on ${id}`)
  const kept = await ledger.report(id)
  return { report: kept ?? report, transaction }
}

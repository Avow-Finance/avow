import { type ChargeKind, type ServiceOrder, toWire } from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import {
  evidenceNote,
  type FiledReport,
  fileReport,
  type ReportChain,
  type ReportLedger,
  ReportRefusal,
  readFiledReport,
} from '../report.js'
import { readJson, type SandboxStore, whileReporting, write } from './store.js'

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * A selling agent's report of a charge on a service it sold, from its own folder. The report is
 * signed inside the SDK with the agent's signing key, which never leaves `.avow`, and the folder's
 * `reports` keeps each one so it's never sent twice.
 */

/** What a selling agent asks to report: a charge of one kind on one of its accepted orders. */
export interface ServiceReportRequest {
  orderId: string
  kind: ChargeKind
  /** Base units of the lock's token. The most the agreed terms let this kind take when left out. */
  amount?: bigint
}

/** A report the lock holds, which Avow then confirms or refers to a ruling. */
export interface ServiceReport {
  orderId: string
  commitmentId: Hex
  lock: Address
  kind: ChargeKind
  /** Base units of the lock's token. */
  amount: bigint
  /** Which of the commitment's reports it is, 1 or 2. */
  reportNumber: number
  /** The transaction that filed it, or null when a report sent earlier had already landed. */
  transaction: Hex | null
}

/** The reports a folder keeps, by commitment, read back as they were written. */
export function folderLedger(store: SandboxStore): ReportLedger {
  const all = async (): Promise<FiledReport[]> => {
    const text = await store.read('reports')
    const json = text ? readJson(text, 'reports') : {}
    const kept = Array.isArray(json.reports) ? json.reports : []
    return kept.map((r: unknown) => {
      const read = readFiledReport(r)
      if ('problem' in read) throw new Error(`The folder's reports file ${read.problem}`)
      return read.report
    })
  }
  return {
    report: async (commitmentId) =>
      (await all()).find((r) => r.commitmentId === commitmentId.toLowerCase()) ?? null,
    putReport: async (report) => {
      const id = report.commitmentId.toLowerCase()
      const others = (await all()).filter((r) => r.commitmentId !== id)
      await write(store, 'reports', { reports: toWire([...others, report]) as object })
    },
  }
}

export interface ServiceReportDeps {
  store: SandboxStore
  /** The business this agent sells for. */
  businessId: string
  /** Reads an order from Avow's mailbox. */
  read: (orderId: string) => Promise<ServiceOrder>
  /** The chain side of a report, with the agent's signing key. */
  reporting: () => ReportChain
}

/**
 * Reports a late-cancellation or no-show charge on an order this agent's business accepted. Before
 * anything is signed it refuses with a `ReportRefusal`: an order that isn't accepted as
 * `order.out_of_step`, one sold by another business as `order.supplier_mismatch`, and one whose
 * agreement names another commitment as `order.commitment_mismatch`. Then the verifier reads the
 * buyer's lock and refuses a commitment held for another signing key as `chain.supplier_mismatch`,
 * a kind the agreed terms carry no charge of as `report.kind_not_allowed`, an amount over what they
 * allow as `report.amount_invalid`, a charge that can't be reported yet as `report.too_early`, and
 * one past the charge deadline as `commitment.ended`, among the lock's other reasons.
 *
 * It answers once the lock holds the report, and doesn't wait for Avow's answer. A report the
 * folder shows sent is never sent again, and reports from one folder go one at a time.
 */
export async function reportOnOrder(
  deps: ServiceReportDeps,
  request: ServiceReportRequest,
): Promise<ServiceReport> {
  const chainSide = deps.reporting()
  const order = await deps.read(request.orderId)
  if (order.status !== 'accepted') {
    throw new ReportRefusal(
      'order.out_of_step',
      `The order ${order.orderId} is ${order.status}, and only an accepted order takes a report (order.out_of_step)`,
    )
  }
  const { agreement } = order.quote
  if (
    order.offer.supplier !== deps.businessId ||
    agreement.supplierBusinessId !== deps.businessId
  ) {
    throw new ReportRefusal(
      'order.supplier_mismatch',
      `The order ${order.orderId} was sold by another business, so this agent can't report on it (order.supplier_mismatch)`,
    )
  }
  if (!sameHex(agreement.commitmentId, order.commitmentId)) {
    throw new ReportRefusal(
      'order.commitment_mismatch',
      `The order ${order.orderId} names another commitment than its agreement (order.commitment_mismatch)`,
    )
  }
  // The chain the report is signed for and read on, which the note names whatever the order says.
  const commitment = {
    commitmentId: order.commitmentId,
    lock: order.buyer.lock,
    chainId: chainSide.config.chainId,
  }
  // The mailbox pairs the order with its commitment, so the lock has to hold that commitment under
  // the terms this order agreed, or the charge would fall on another sale. A lock the factory didn't
  // make, or one holding no such commitment, is left to the verifier to refuse.
  if ((await chainSide.chain.lock(commitment.lock))?.fromFactory) {
    const held = await chainSide.chain.backing(commitment.lock, commitment.commitmentId, 'buyer')
    if (held && held.state !== 'none' && !sameHex(held.termsHash, agreement.termsHash)) {
      throw new ReportRefusal(
        'reference.commitment_mismatch',
        `The lock holds ${order.commitmentId} under other terms than the order ${order.orderId} agreed (reference.commitment_mismatch)`,
      )
    }
  }
  return whileReporting(deps.store, async () => {
    const { report, transaction } = await fileReport(
      { ...chainSide, ledger: folderLedger(deps.store) },
      {
        lock: commitment.lock,
        commitmentId: commitment.commitmentId,
        kind: request.kind,
        ...(request.amount === undefined ? {} : { amount: request.amount }),
        note: (now) => evidenceNote(commitment, request.kind, now),
      },
    )
    return {
      orderId: order.orderId,
      commitmentId: report.commitmentId,
      lock: commitment.lock,
      kind: report.kind,
      amount: report.amount,
      reportNumber: report.reportNumber,
      transaction,
    }
  })
}

import { formatUsd } from '@avow-finance/spec'
import { type SalesReport, salesReport } from '../sandbox/sales-report.js'
import type { SandboxStore } from '../sandbox/store.js'
import { seconds, tell, usd, usdOrNull } from './cli-output.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * `avow-sandbox sales [--since <time>]`: what the selling agent in this folder sold, at what price,
 * how much of each offer's day is committed and what the business has to deliver by when. It reads
 * the folder alone, so it signs and sends nothing, and it says the same whether or not a listener
 * is running.
 */

const when = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString()
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Reads `--since`, an ISO time such as 2026-12-11T09:00:00Z, into unix seconds. */
export function readSince(args: readonly string[]): { since: bigint | null } | { error: string } {
  const at = args.indexOf('--since')
  const rest = at === -1 ? args : args.filter((_, i) => i !== at && i !== at + 1)
  if (rest.length > 0) return { error: `sales takes only --since <time>, and not ${rest[0]}.` }
  if (at === -1) return { since: null }
  const text = args[at + 1]
  const ms = text === undefined ? Number.NaN : Date.parse(text)
  if (!text || Number.isNaN(ms)) {
    return { error: '--since takes a time such as 2026-12-11T09:00:00Z.' }
  }
  return { since: BigInt(Math.floor(ms / 1000)) }
}

/** The report in lines, with every time in UTC. */
export function salesLines(r: SalesReport): string[] {
  const lines: string[] = []
  if (r.sales.length === 0) {
    lines.push(`Nothing was quoted from this folder since ${when(r.since)}.`)
  } else {
    const accepted = r.sales.filter((s) => s.state === 'accepted')
    const total = accepted.reduce((sum, s) => sum + s.price, 0n)
    lines.push(
      `Since ${when(r.since)}, ${plural(accepted.length, 'sale was', 'sales were')} accepted, ${formatUsd(total)} in all.`,
    )
    for (const s of r.sales) {
      const listed =
        s.listedUnitPrice === null || s.listedUnitPrice === s.unitPrice
          ? ''
          : `, listed now at ${formatUsd(s.listedUnitPrice)}`
      const state =
        s.state === 'accepted'
          ? `Accepted, deliver by ${when(s.deliverBy)}.`
          : s.state === 'quoted'
            ? 'Quoted, waiting on the buyer to reserve and on this agent to accept, so nothing is committed yet.'
            : 'Quoted and lapsed, so nothing was committed.'
      lines.push(
        `  ${s.item}, ${plural(s.units, 'unit', 'units')} at ${formatUsd(s.unitPrice)} each${listed}, ${formatUsd(s.price)} in all. ${state} Order ${s.orderId}.`,
      )
    }
  }
  if (r.reachesPastKept) {
    lines.push(
      `The folder keeps a quote for a day and an accepted sale until it's due, so a sale already delivered more than a day ago isn't shown.`,
    )
  }
  if (r.offers.length > 0) {
    lines.push('Capacity over the last day:')
    for (const o of r.offers) {
      const held = o.held > 0 ? `, and ${o.held} more held by quotes that can still be funded` : ''
      lines.push(
        `  ${o.item} at ${formatUsd(o.listedUnitPrice)}: ${o.committed} of ${o.dailyCapacity} committed${held}.`,
      )
    }
  }
  if (r.due.length === 0) {
    lines.push('Nothing accepted waits to be delivered.')
  } else {
    lines.push(
      `${plural(r.due.length, 'commitment', 'commitments')} to deliver, soonest first. Each stands whether or not a listener runs.`,
    )
    for (const d of r.due) {
      lines.push(
        `  ${d.item}, ${plural(d.units, 'unit', 'units')} for ${formatUsd(d.price)}, by ${when(d.deliverBy)}. Order ${d.orderId}.`,
      )
    }
  }
  return lines
}

/** The sales report as `--json` gives it, with each amount a decimal string of dollars. */
export function salesFacts(r: SalesReport): Record<string, unknown> {
  return {
    since: seconds(r.since),
    reachesPastKept: r.reachesPastKept,
    sales: r.sales.map((s) => ({
      order: s.orderId,
      item: s.item,
      at: seconds(s.at),
      units: s.units,
      price: usd(s.price),
      unitPrice: usd(s.unitPrice),
      listedUnitPrice: usdOrNull(s.listedUnitPrice),
      state: s.state,
      deliverBy: seconds(s.deliverBy),
    })),
    offers: r.offers.map((o) => ({
      item: o.item,
      listedUnitPrice: usd(o.listedUnitPrice),
      dailyCapacity: o.dailyCapacity,
      committed: o.committed,
      heldByQuotes: o.held,
    })),
    due: r.due.map((d) => ({
      order: d.orderId,
      item: d.item,
      units: d.units,
      price: usd(d.price),
      deliverBy: seconds(d.deliverBy),
    })),
  }
}

/** Everything `sales` prints for a folder's store, which `sell-loop` prints too once it sells. */
export async function salesOutput(
  store: SandboxStore,
  now: bigint,
  since?: bigint,
): Promise<string[]> {
  return [
    `From ${SANDBOX_DIR} in this folder. Buyers aren't named, since the folder doesn't keep them.`,
    ...salesLines(await salesReport(store, now, since)),
  ]
}

export async function salesCommand(args: readonly string[]): Promise<void> {
  const read = readSince(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const now = BigInt(Math.floor(Date.now() / 1000))
  const store = fileStore()
  tell(salesFacts(await salesReport(store, now, read.since ?? undefined)))
  for (const line of await salesOutput(store, now, read.since ?? undefined)) console.log(line)
}

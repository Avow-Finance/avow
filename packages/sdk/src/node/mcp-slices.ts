import type { Address } from 'viem'
import type { AgentDelegation, DelegatedWorker, WorkerLimitsAsk } from '../sandbox/delegation.js'
import { toDollars } from '../sandbox/terms.js'
import { AGENT_ENV, type AgentPlace } from './agent-home.js'
import { delegationIn, workerFolders } from './delegation.js'
import type { McpWorkers } from './mcp-host.js'
import { HELD_BY, type SliceTool } from './slice-tool-defs.js'
import type { ToolAnswer } from './tool-answer.js'

const shownLimits = (w: DelegatedWorker) => {
  if (!w.held.ok) return null
  const level = w.held.answer.slices.levels[w.held.answer.slices.levels.length - 1]
  const s = level?.current.message
  if (!s) return null
  const at = w.held.answer.holdings.openReserves.slices.length - 1
  return {
    perCommitment: toDollars(s.capPerCommitment),
    atOnce: toDollars(s.capOpenReserves),
    held: toDollars(w.held.answer.holdings.openReserves.slices[at] ?? 0n),
    inPeriod: s.pricePeriodLimit
      ? {
          most: toDollars(s.pricePeriodLimit.amount),
          days: Number(s.pricePeriodLimit.period) / 86_400,
          committed: toDollars(
            (w.held.answer.holdings.committedInPeriod.slices[at] as bigint | undefined) ?? 0n,
          ),
        }
      : null,
    suppliers: [...s.suppliers],
    until: new Date(Number(s.expiry) * 1000).toISOString(),
    heldBy: 'the SDK and Avow only',
  }
}

/**
 * The slice tools for the agent at `place`. The agent's signer for its workers starts with the first
 * of them, or with `start` when the server finds workers already in the folder, and serves the
 * socket in `.avow` until the server stops.
 */
export function sliceTools(place: AgentPlace, options: { fetch?: typeof fetch } = {}): McpWorkers {
  let running: Promise<AgentDelegation & { close(): Promise<void> }> | null = null
  const delegation = () => {
    running ??= delegationIn(place.state, options).catch((error: unknown) => {
      running = null
      throw error
    })
    return running
  }

  async function delegate(args: Record<string, unknown>): Promise<ToolAnswer> {
    const suppliers = Array.isArray(args.suppliers)
      ? args.suppliers.filter((s): s is string => typeof s === 'string')
      : undefined
    const label =
      typeof args.label === 'string' && args.label.trim() !== '' ? args.label.trim() : null
    const ask: WorkerLimitsAsk & { label: string | null } = { label }
    if (typeof args.perCommitment === 'number') ask.perCommitment = args.perCommitment
    if (typeof args.atOnce === 'number') ask.atOnce = args.atOnce
    if (typeof args.days === 'number') ask.days = args.days
    if (typeof args.inPeriod === 'number') ask.inPeriod = args.inPeriod
    if (typeof args.periodDays === 'number') ask.periodDays = args.periodDays
    if (suppliers) ask.suppliers = suppliers
    const handed = await (await delegation()).delegate(ask)
    const s = handed.slice.message
    return {
      text: `Handed worker ${handed.id}${label ? ` ("${label}")` : ''} a slice: up to ${toDollars(s.capPerCommitment)} dollars a commitment and ${toDollars(s.capOpenReserves)} dollars at once, until ${new Date(Number(s.expiry) * 1000).toISOString()}. Start it on this machine with ${place.kind === 'home' ? `sandboxWorkerOnThisMachine('${handed.id}'), with ${AGENT_ENV}=${place.name} set so it finds this agent` : `sandboxWorkerOnThisMachine('${handed.id}', ${JSON.stringify(place.folder)}), which names this agent's folder whatever ${AGENT_ENV} says`}, and keep this server running so its bookings can be signed. ${HELD_BY}`,
      structured: {
        id: handed.id,
        subKey: handed.subKey,
        perCommitment: toDollars(s.capPerCommitment),
        atOnce: toDollars(s.capOpenReserves),
        until: Number(s.expiry),
        heldBy: 'the SDK and Avow only',
      },
      isError: false,
    }
  }

  async function slices(): Promise<ToolAnswer> {
    const workers = await (await delegation()).workers()
    if (workers.length === 0) {
      return {
        text: 'You have handed no worker a slice. delegate hands one out.',
        structured: { workers: [] },
        isError: false,
      }
    }
    const rows = workers.map((w) => ({
      id: w.id,
      label: w.label,
      subKey: w.subKey,
      limits: shownLimits(w),
      problem: w.held.ok ? null : w.held.problem,
    }))
    const lines = rows.map((r) =>
      r.limits
        ? `${r.id}${r.label ? ` ("${r.label}")` : ''}: up to ${r.limits.perCommitment} a commitment, ${r.limits.held} of ${r.limits.atOnce} dollars held, until ${r.limits.until}.`
        : `${r.id}: ${r.problem}`,
    )
    return { text: `${lines.join(' ')} ${HELD_BY}`, structured: { workers: rows }, isError: false }
  }

  async function endSlice(args: Record<string, unknown>): Promise<ToolAnswer> {
    const id = typeof args.id === 'string' ? args.id : ''
    const ended: { revoked: Address } = await (await delegation()).end(id)
    return {
      text: `Ended worker ${id}'s key ${ended.revoked}, its slice and every slice below it, for good. Commitments it made keep their terms.`,
      structured: { id, revoked: ended.revoked },
      isError: false,
    }
  }

  return {
    ids: () => workerFolders(place.state).ids(),
    /** Starts the signer at once when the folder already holds workers. */
    async start(): Promise<void> {
      const ids = await workerFolders(place.state).ids()
      if (ids.length > 0) await delegation()
    },
    /** Closes the signer once every worker's request on its socket is answered. */
    async stop(): Promise<void> {
      const served = await running?.catch(() => null)
      await served?.close()
    },
    async call(name: SliceTool, args: Record<string, unknown>): Promise<ToolAnswer> {
      if (name === 'delegate') return delegate(args)
      if (name === 'slices') return slices()
      return endSlice(args)
    },
  }
}

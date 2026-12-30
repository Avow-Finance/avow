import type { Address } from 'viem'
import { approvalLink, connectToBusiness, savedRequest } from '../sandbox/connect.js'
import { folderKeyStanding, type KeyStanding } from '../sandbox/key-standing.js'
import { onlySells } from '../sandbox/only-sells.js'
import { type AgentItem, loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import type { ConnectProposal } from '../sandbox/trial.js'
import { UNNAMED_AGENT } from './agent-name.js'
import { waitFor } from './carry-on.js'

/** Where this folder's agent stands with a business, as the connect and status tools tell it. */
export type Connection =
  | { at: 'none' }
  /**
   * A request this folder made earlier, which nothing in this server is waiting on now. Its
   * business is null when it named none.
   */
  | { at: 'saved'; businessId: string | null; label: string | null }
  | {
      at: 'waiting'
      /** The business it asked, or null while it waits for whoever approves it. */
      businessId: string | null
      label: string
      /** This agent's key, the public address the console shows, which the link names. */
      agentKey: Address
      pairingCode: string
      link: string
      /** When Avow lets the request lapse, in seconds since 1970. */
      expiresAt: number
    }
  /** Approved, and picking up its authority from Avow. */
  | { at: 'enrolling'; businessId: string; agentId: string }
  | {
      at: 'connected'
      businessId: string
      agentId: string
      expiry: number
      /** Set for an agent that only sells, whose key can pay for nothing. */
      onlySells?: true
    }
  /**
   * The folder holds an agent whose key the chain shows its business revoked, which stops it for
   * good, so this folder can never connect again.
   */
  | { at: 'revoked'; businessId: string; agentId: string }
  | { at: 'failed'; businessId: string | null; reason: string }

export interface ConnectAsk {
  /** The business to ask, or null to ask whoever opens the link and approves. */
  businessId: string | null
  label: string | null
  sell: boolean
  /** Whether the request carries Avow's trial proposal, which the SDK builds. */
  trial?: boolean
  /** What an agent that only sells proposes to sell, with its reason, in place of any buying. */
  selling?: ConnectProposal
}

const connected = (item: AgentItem): Extract<Connection, { at: 'connected' }> => {
  const m = item.mandate.message
  return {
    at: 'connected',
    businessId: m.businessId,
    agentId: m.agentId,
    expiry: Number(m.expiry),
    ...(onlySells(item) ? { onlySells: true as const } : {}),
  }
}

/**
 * The agent's connection to its business, for an MCP server that stays running while the
 * administrator approves. `start` asks the business and answers as soon as Avow holds the request,
 * with the pairing code and the approval link, and keeps waiting in the background. The agent's key
 * stays in the store the whole time, and nothing here returns it.
 *
 * It asks one business at a time. Asking the same business again while it waits answers with the
 * same request, and asking again after a restart resumes the request saved in the folder, with the
 * same key and pairing code.
 */
export function mcpConnection(o: {
  store: SandboxStore
  /** The name it asks under when the model gives none, read when it asks. */
  unnamed?: () => string
  connect?: typeof connectToBusiness
  /** Reads where the folder's agent key stands on the chain, which a test replaces. */
  keyStanding?: (item: AgentItem) => Promise<KeyStanding>
  fetch?: typeof fetch
  pollEvery?: number
}) {
  const connect = o.connect ?? connectToBusiness
  const standingOf =
    o.keyStanding ??
    ((item: AgentItem) => folderKeyStanding(item, o.fetch ? { fetch: o.fetch } : {}))
  /** The key last read as revoked, which stays so, since a revoked key never comes back. */
  let revokedKey: string | null = null

  /**
   * A connected answer checked against the chain, so a folder whose key was revoked hears that in
   * place of connected. A read that fails leaves the answer as it was.
   */
  async function checked(c: Connection): Promise<Connection> {
    if (c.at !== 'connected') return c
    const item = await loadAgentItem(o.store)
    if (!item) return c
    const key = item.mandate.message.agentKey.toLowerCase()
    if (revokedKey !== key) {
      if ((await standingOf(item).catch(() => 'unread' as const)) !== 'revoked') return c
      revokedKey = key
    }
    return { at: 'revoked', businessId: c.businessId, agentId: c.agentId }
  }
  let run: {
    businessId: string | null
    started: Promise<Connection>
    /** Settles once the ask ends, connected or failed. */
    finished: Promise<void>
  } | null = null
  let latest: Connection | null = null

  async function state(): Promise<Connection> {
    if (latest && latest.at !== 'failed' && latest.at !== 'connected') return latest
    const item = await loadAgentItem(o.store)
    if (item) return connected(item)
    if (latest) return latest
    const saved = await savedRequest(o.store)
    return saved
      ? { at: 'saved', businessId: saved.businessId, label: saved.label }
      : { at: 'none' }
  }

  function begin(ask: ConnectAsk): { started: Promise<Connection>; finished: Promise<void> } {
    let finished: Promise<void> = Promise.resolve()
    const started = new Promise<Connection>((resolve, reject) => {
      let answered = false
      let asked: { agentKey: Address; pairingCode: string; link: string; label: string } | null =
        null
      const tell = (c: Connection) => {
        latest = c
        if (!answered) {
          answered = true
          resolve(c)
        }
      }
      const go = async () => {
        const item = await loadAgentItem(o.store)
        if (item) return tell(connected(item))
        const saved = await savedRequest(o.store)
        const label =
          ask.label ??
          (saved?.businessId === ask.businessId ? saved.label : null) ??
          (o.unnamed ?? (() => UNNAMED_AGENT))()
        // The business it asked, or once an approval binds a request that named none, that one.
        let business = ask.businessId
        const done = await connect({
          store: o.store,
          ...(ask.businessId ? { businessId: ask.businessId } : {}),
          label,
          sell: ask.sell,
          ...(ask.trial ? { proposal: 'try' as const } : {}),
          ...(ask.selling ? { proposal: ask.selling } : {}),
          ...(o.fetch ? { fetch: o.fetch } : {}),
          ...(o.pollEvery ? { pollEvery: o.pollEvery } : {}),
          onEvent: (e) => {
            if (e.type === 'asked') {
              // The name as the request carries it, which connect may have trimmed or respaced.
              asked = {
                agentKey: e.agentKey,
                pairingCode: e.pairingCode,
                link: approvalLink(e.agentKey),
                label: e.label,
              }
            } else if (e.type === 'waiting' && asked) {
              tell({
                at: 'waiting',
                businessId: business,
                ...asked,
                expiresAt: Number(e.expiresAt),
              })
            } else if (e.type === 'bound') {
              business = e.businessId
            } else if (e.type === 'approved' && business) {
              tell({ at: 'enrolling', businessId: business, agentId: e.agentId })
            }
          },
        })
        tell(connected(done))
      }
      finished = go().catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error)
        latest = { at: 'failed', businessId: ask.businessId, reason }
        if (!answered) {
          answered = true
          reject(new Error(reason))
        }
      })
    })
    return { started, finished }
  }

  return {
    state,
    /** Where the agent stands, with a connected agent's key checked against the chain. */
    checked: async () => checked(await state()),
    /**
     * Where the agent stands, picking up a request saved in the folder that nothing in this server
     * is waiting on, such as one made before a restart or by another copy of the server. It asks
     * Avow again with the same key, which answers with the same request, so an approval made in the
     * meantime shows here too. Given `waitMs`, it waits that long at most for a request that waits
     * to end, and answers the moment the agent holds its authority.
     */
    async status(waitMs = 0): Promise<Connection> {
      const until = Date.now() + waitMs
      let now = await state()
      if (now.at === 'saved') {
        const saved = await savedRequest(o.store)
        if (!saved) return now
        now = await this.start({
          businessId: saved.businessId,
          label: saved.label,
          sell: saved.sell,
          trial: saved.trial,
        }).catch(() => state())
      }
      if (waitMs <= 0 || !run || (now.at !== 'waiting' && now.at !== 'enrolling')) {
        return checked(now)
      }
      await waitFor(run.finished, until)
      return checked(await state())
    },
    /**
     * Asks the business, or answers with the request already running. It rejects when the ask
     * fails before Avow holds it, such as for a business Avow doesn't know.
     */
    async start(ask: ConnectAsk): Promise<Connection> {
      // Checked before any await, so two calls at once never ask with two keys.
      if (run && latest?.at !== 'failed') {
        if (latest?.at === 'connected' || run.businessId === ask.businessId) {
          return checked(latest?.at === 'connected' ? latest : await run.started)
        }
        throw new Error(
          run.businessId
            ? `This agent is already asking ${run.businessId} for authority, and asks one business at a time.`
            : 'This agent is already waiting for whoever opens its link to approve it, and asks one business at a time.',
        )
      }
      latest = null
      run = { businessId: ask.businessId, ...begin(ask) }
      return checked(await run.started)
    },
  }
}

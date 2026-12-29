import {
  type AnyTerms,
  type AvowDomain,
  type ChainedTerms,
  parseSameItemAnswer,
  SANDBOX_PATHS,
  type SameItemAsk,
  type SameItemRead,
  sameItemQueryOf,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { AgentKey } from '../agent.js'
import { agentRequestKey, avowRequests } from '../http.js'
import type { AskedChange } from './requests.js'

/** A booking as the same item is read for it. */
export interface SameItemBooking {
  supplier: string
  terms: AnyTerms | ChainedTerms
  /** Its commitment, once it has one, which Avow may have counted already. */
  commitmentId: Hex | null
}

/**
 * The answers that asked, by the agent's key and the booking, for as long as this process runs, so
 * the check a tool made first and the booking that follows it tell the person the same thing.
 */
const heard = new Map<string, { asks: SameItemAsk; until: bigint }>()

/** How long an answer that asks stands for the next step of the same booking, in seconds. */
const STANDS = 30n

/**
 * Reads from Avow whether the same item asks a person about a booking, and remembers why, so the
 * words that go with the ask can say it. An answer that asks is kept for a moment, since each
 * counts toward what the agent may open in an hour and one booking checks itself more than once.
 * One that doesn't ask is never kept. Any read that fails, as on a deployment with no such route or
 * past that limit, says `not_read`, and Avow holds the reserve to the rule all the same.
 */
export function sameItemReader(c: {
  apiUrl: string
  agentKey: AgentKey
  domain: AvowDomain
  send: typeof fetch
  now: () => bigint
}) {
  const ask = avowRequests({
    baseUrl: c.apiUrl,
    key: agentRequestKey(c.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: c.send,
  })
  const mine = `${c.domain.verifyingContract} ${c.agentKey.accessKeyAddress} `
  const queryOf = (b: SameItemBooking) => {
    const query = sameItemQueryOf(b.supplier, b.terms, b.commitmentId)
    return query && { query, key: `${mine}${query.supplier} ${query.price} ${query.item}` }
  }

  return {
    async read(booking: SameItemBooking): Promise<SameItemRead> {
      const of = queryOf(booking)
      if (of === null) return null
      const before = heard.get(of.key)
      if (before && before.until > c.now()) return before.asks
      try {
        const { asks } = await ask({
          domain: c.domain,
          path: SANDBOX_PATHS.sameItem,
          body: of.query,
          read: parseSameItemAnswer,
        })
        if (asks) heard.set(of.key, { asks, until: c.now() + STANDS })
        else heard.delete(of.key)
        return asks
      } catch {
        return 'not_read'
      }
    },
    /** A booking's request with why the same item asked about it, where this process heard why. */
    explained(asked: AskedChange): AskedChange {
      const { request } = asked
      if (request.kind !== 'booking') return asked
      const { supplier, terms } = request.terms
      const because = heard.get(queryOf({ supplier, terms, commitmentId: null })?.key ?? '')?.asks
      return because ? { ...asked, because } : asked
    },
    /** Has the next check read afresh, once a person decided. */
    decided(): void {
      for (const [key, { asks }] of heard) {
        if (key.startsWith(mine)) heard.set(key, { asks, until: 0n })
      }
    },
  }
}

export type SameItemReader = ReturnType<typeof sameItemReader>

import {
  type AvowDomain,
  type BusinessBooking,
  parseBusinessBookings,
  type RailState,
  type ReasonCode,
  SANDBOX_PATHS,
  type SectionDisclosure,
} from '@avow-finance/spec'
import { readBacking } from '@avow-finance/verifier'
import { type Address, erc20Abi, type Hex, isAddressEqual } from 'viem'
import type { AgentKey } from '../agent.js'
import { AvowApiError, agentRequestKey, avowRequests } from '../http.js'
import { type BoughtItem, boughtItem } from './bought.js'
import { type CancellationStanding, cancellationStanding } from './cancellation.js'
import type { SandboxClient } from './fees.js'
import type { LateCancellationSeen } from './late-cancellations.js'
import { toDollars } from './terms.js'

/** What reading the bookings of every agent of the business takes. */
export interface BusinessBookingsInput {
  apiUrl: string
  agentKey: AgentKey
  domain: AvowDomain
  send: typeof fetch
  client: SandboxClient
  /** The token the lock holds reserves in. */
  token: Address
  /** What this agent's own folder keeps of a booking it made, by commitment id in lower case. */
  kept: ReadonlyMap<string, SectionDisclosure>
}

/** One booking an agent of the business made, as the lock holds it, with what Avow says of it. */
export interface BusinessBookingRecord {
  commitmentId: Hex
  /** The agent it counts under. The name is the agent's own words, or null for none. */
  agent: { key: Address; name: string | null }
  /** The business id of the seller, as Avow recorded it. */
  supplier: string
  /** The lock's state for it, `none` where it holds nothing yet, or `unread`. */
  state: RailState | 'none' | 'unread'
  acceptBy: bigint | null
  reported: boolean | null
  /** What the lock holds for it, in dollars, or null when it wasn't read. */
  held: number | null
  releaseDate: bigint | null
  cancellation: CancellationStanding | null
  /**
   * What was bought, only where it hashes to the terms hash the lock holds. Null for a job another
   * agent made too, since its terms carry the words it was asked for in.
   */
  bought: BoughtItem | null
  lateCancellation: LateCancellationSeen
}

/** What all of the business's agents booked, or why this agent can say only what it did itself. */
export type BusinessBookingsRead =
  | {
      seen: 'all'
      bookings: BusinessBookingRecord[]
      /** Whether Avow holds more than it listed, so nothing here is a total. */
      more: boolean
      /**
       * What the lock holds beyond these bookings, in dollars, at the block they were read at. Null
       * when that can't be worked out, since one wasn't read, there are more, or the balance failed.
       */
      unlisted: number | null
    }
  | { seen: 'own_only'; reason: ReasonCode | null }

/**
 * Reads what every agent of the business booked. Avow says which bookings to look at, and the lock
 * says where each stands, all at one block. The lock's own balance then shows whether it holds more
 * than those bookings do, so a list that leaves one out never passes for the whole.
 *
 * It never throws. Where Avow refuses, has no such route or doesn't answer, or the chain gives no
 * block to read at, the agent can speak only for itself.
 */
export async function businessBookings(m: BusinessBookingsInput): Promise<BusinessBookingsRead> {
  const { client, domain } = m
  const lock = domain.verifyingContract
  const ask = avowRequests({
    baseUrl: m.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: m.send,
  })
  try {
    const list = await ask({
      domain,
      path: SANDBOX_PATHS.businessBookings,
      body: {},
      read: parseBusinessBookings,
    })
    const block = await client.getBlock({ blockTag: 'latest' })
    const at = { blockNumber: block.number }
    const [balance, ...read] = await Promise.all([
      client
        .readContract({
          address: m.token,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [lock],
          ...at,
        })
        .catch(() => null),
      ...list.bookings.map(async (b) => ({
        b,
        backing: await readBacking(client, lock, b.commitmentId, 'buyer', at).catch(
          () => undefined,
        ),
      })),
    ])
    const bookings: BusinessBookingRecord[] = []
    let held = 0n
    let whole = !list.more
    for (const { b, backing } of read) {
      // Nothing lands once the approval's time is past, so there's no booking to tell of.
      if (backing === null && block.timestamp >= b.approvalExpiry) continue
      // Another key's booking under this id isn't the one Avow named, so nothing is known of it.
      const right = backing && isAddressEqual(backing.fundingKey, b.fundedBy) ? backing : null
      if (right) held += right.held
      else if (backing !== null) whole = false
      bookings.push(
        recordOf(b, backing === null ? 'none' : (right ?? 'unread'), m, block.timestamp),
      )
    }
    return {
      seen: 'all',
      bookings,
      more: list.more,
      unlisted: whole && balance !== null && balance >= held ? toDollars(balance - held) : null,
    }
  } catch (error) {
    return { seen: 'own_only', reason: error instanceof AvowApiError ? error.reason : null }
  }
}

type Backing = NonNullable<Awaited<ReturnType<typeof readBacking>>>

function recordOf(
  b: BusinessBooking,
  on: Backing | 'none' | 'unread',
  { kept }: Pick<BusinessBookingsInput, 'kept'>,
  now: bigint,
): BusinessBookingRecord {
  const from = {
    commitmentId: b.commitmentId,
    agent: b.agent,
    supplier: b.supplier,
    lateCancellation:
      b.cancelledAt === null
        ? ({ seen: 'none' } as const)
        : ({ seen: 'cancelled', at: b.cancelledAt, from: 'avow' } as const),
  }
  if (typeof on === 'string') {
    return {
      ...from,
      state: on,
      acceptBy: null,
      reported: null,
      held: on === 'none' ? 0 : null,
      releaseDate: null,
      cancellation: null,
      bought: null,
    }
  }
  const subject = b.subject ?? kept.get(b.commitmentId)
  return {
    ...from,
    state: on.state,
    acceptBy: on.acceptBy,
    reported: on.hasReport,
    held: toDollars(on.held),
    releaseDate: on.releaseDate,
    cancellation: cancellationStanding(on, now),
    bought: subject ? boughtItem(subject, on.termsHash) : null,
  }
}

import {
  firstBlockAt,
  type LockEventSource,
  type LockEventsRead,
  readLockEvents,
} from '@avow-finance/verifier'
import type { Address, Hex } from 'viem'
import { START_MARGIN } from './commitment-events.js'

/** The most reads one search makes, each over the span of blocks `readLockEvents` covers. */
const READS_MAX = 20

/**
 * Whether the lock gave a commitment's reserve back because its seller never accepted it. A release
 * alone doesn't say, since a booking that was accepted ends in one too, so the lock's own events
 * decide: the release has to be the acceptance deadline's or Avow's return of an unaccepted
 * reserve, which the lock takes on no accepted one, and no acceptance can come before it. Anything
 * else, a release that isn't final yet among it, is no.
 *
 * `read` reads the commitment's events from a block on, or from where it started with none.
 */
export async function releasedUnaccepted(
  read: (from?: bigint) => Promise<LockEventsRead>,
): Promise<boolean> {
  let from: bigint | undefined
  for (let i = 0; i < READS_MAX; i++) {
    const { events, next } = await read(from)
    for (const event of events) {
      if (event.code === 'reserve.accepted') return false
      if (event.code === 'reserve.released') {
        return event.cause === 'not_accepted' || event.cause === 'returned_by_avow'
      }
    }
    if (next === null) return false
    from = next
  }
  return false
}

/**
 * `releasedUnaccepted` against the lock itself, from a little before the order's terms were built,
 * since the lock logged nothing of it earlier and a later start could miss the release.
 */
export const unacceptedReleaseOn = (
  source: LockEventSource,
  of: { lock: Address; commitmentId: Hex; builtAt: bigint },
): Promise<boolean> =>
  releasedUnaccepted(async (from) =>
    readLockEvents(source, {
      lock: of.lock,
      commitmentId: of.commitmentId,
      from: from ?? (await firstBlockAt(source, of.builtAt - START_MARGIN)),
    }),
  )

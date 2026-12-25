import { newReadCursor, type ReadCursor } from '../http.js'
import { pause } from './connect.js'

/**
 * The least time between two reads of one resource, in milliseconds. Avow holds a read until its
 * answer changes, so two reads close together mean an answer that changed twice, which is rare. An
 * answer whose version changed on every read would otherwise be read without a rest.
 */
export const TOLD_GAP_MS = 250

/**
 * What a loop does before it reads a resource again, in place of pausing. When Avow's last answer
 * carried a version, it holds the next read until there's news, so this returns almost at once and
 * the read itself is the wait. When it carried none, the deployment holds no reads, so this pauses
 * for `every`, as every loop did before reads could wait. Before the first read it never pauses.
 * It answers whether it paused for `every`, and rejects with the signal's reason once it aborts.
 */
export async function pauseUnlessTold(
  cursor: ReadCursor,
  every: number,
  signal?: AbortSignal,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = pause,
): Promise<boolean> {
  if (cursor.state === 'untold') {
    await sleep(every, signal)
    return true
  }
  const rest = cursor.state === 'told' ? TOLD_GAP_MS - (Date.now() - cursor.readAt) : 0
  if (rest > 0) await pause(Math.min(rest, every), signal)
  else if (signal?.aborted) throw signal.reason
  return false
}

/** One list a seller's agent reads, with where its reads stand. */
export interface WatchedInbox {
  /** Where the agent's own reads of the list stand, which each of them moves on. */
  cursor: ReadCursor
  /** Reads the list again with `cursor`, held by Avow for at most `waitMs`. */
  held: (cursor: ReadCursor, waitMs: number, signal: AbortSignal) => Promise<unknown>
}

/** A list nobody has read yet. */
export const watchedInbox = (held: WatchedInbox['held']): WatchedInbox => ({
  cursor: newReadCursor(),
  held,
})

/**
 * Rests for `ms`, and ends the rest early when one of the lists changes. It stands where a selling
 * agent's loop paused between passes, so a step that failed is still tried again every `ms`, and
 * an order, a move or a reserve that arrives is taken up when it arrives.
 *
 * Each list the agent has read is read again, held by Avow until it differs from what the agent
 * last saw. The held reads move no cursor, so the loop's next pass still reads each list itself.
 * A list Avow doesn't hold reads of, or a read that fails, leaves the rest as long as it was. It
 * rejects with the signal's reason once it aborts, as a pause does.
 */
export async function restUntilNews(
  inboxes: readonly WatchedInbox[],
  ms: number,
  signal?: AbortSignal,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = pause,
): Promise<void> {
  const watched = inboxes.filter((inbox) => inbox.cursor.state === 'told')
  if (watched.length === 0) return sleep(ms, signal)
  const started = Date.now()
  const stop = new AbortController()
  const either = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  try {
    const news = await Promise.race(
      watched.map(async (inbox) => {
        const seen = { ...inbox.cursor }
        try {
          await inbox.held(seen, ms, either)
        } catch {
          return false
        }
        return seen.state === 'told' && seen.version !== inbox.cursor.version
      }),
    )
    if (signal?.aborted) throw signal.reason
    const left = ms - (Date.now() - started)
    if (!news && left > 0) await sleep(left, signal)
  } finally {
    stop.abort()
  }
}

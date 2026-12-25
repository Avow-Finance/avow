import { newReadCursor, QUICK_ANSWER_MS, type ReadCursor } from '../http.js'
import { pause } from './connect.js'

/**
 * What a loop does before it reads a resource again, in place of pausing. When Avow's last answer
 * carried a version, it holds the next read until there's news, so this returns at once and the
 * read itself is the wait. When it carried none, the deployment holds no reads, so this pauses for
 * `every`, as every loop did before reads could wait. Before the first read it never pauses.
 *
 * Avow answers a held read early only when there's news, so an answer that came back quickly to a
 * read that named a version is rare. After one, this rests `QUICK_ANSWER_MS`, so an answer whose
 * version never settled couldn't make a loop read without a rest. It answers whether it paused for
 * `every`, and rejects with the signal's reason once it aborts.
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
  if (cursor.quick) await pause(Math.min(QUICK_ANSWER_MS, every), signal)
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
 * The news one loop was last woken by, for each list it rests on. `from` is where the list's own
 * cursor stood then and `to` the version the loop was woken with, so while nobody has read the list
 * since, the loop waits past `to` and is woken once for each new version.
 */
export type Heard = Map<WatchedInbox, { from: string | null; to: string | null }>

/** The version a loop's next held read of a list waits past. */
function waitsPast(inbox: WatchedInbox, heard: Heard): string | null {
  const last = heard.get(inbox)
  return last && last.from === inbox.cursor.version ? last.to : inbox.cursor.version
}

/**
 * Rests for `ms`, and ends the rest early when one of the lists changes. It stands where a selling
 * agent's loop paused between passes, so a step that failed is still tried again every `ms`, and
 * an order, a move or a reserve that arrives is taken up when it arrives.
 *
 * Each list the agent has read is read again, held by Avow until it differs from what the agent
 * last saw. The held reads move no cursor, so the loop's next pass still reads each list itself. A
 * list whose cursor nobody moves, since whoever reads it is busy or gone, wakes a loop once for
 * each new version and never again for the same one, which `heard` keeps for that loop. News that
 * comes at once leaves a rest of `QUICK_ANSWER_MS` all the same.
 *
 * A list Avow doesn't hold reads of, or a read that fails, leaves the rest as long as it was. It
 * rejects with the signal's reason once it aborts, as a pause does.
 */
export async function restUntilNews(
  inboxes: readonly WatchedInbox[],
  ms: number,
  o: {
    signal?: AbortSignal | undefined
    /** What this loop has been woken by, one map kept for as long as the loop runs. */
    heard?: Heard
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  } = {},
): Promise<void> {
  const { signal, heard = new Map(), sleep = pause } = o
  const watched = inboxes.filter((inbox) => inbox.cursor.state === 'told')
  if (watched.length === 0) return sleep(ms, signal)
  const started = Date.now()
  const stop = new AbortController()
  const either = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  // Ends with the first list that has news, or once every held read is over with none.
  const news = new Promise<boolean>((resolve) => {
    let left = watched.length
    for (const inbox of watched) {
      const from = inbox.cursor.version
      const past = waitsPast(inbox, heard)
      const seen: ReadCursor = { ...inbox.cursor, version: past }
      inbox
        .held(seen, ms, either)
        .then(
          () => {
            if (seen.state !== 'told' || seen.version === past) return
            heard.set(inbox, { from, to: seen.version })
            resolve(true)
          },
          () => {},
        )
        .finally(() => {
          left -= 1
          if (left === 0) resolve(false)
        })
    }
  })
  try {
    const told = await news
    if (signal?.aborted) throw signal.reason
    const rest = (told ? Math.min(QUICK_ANSWER_MS, ms) : ms) - (Date.now() - started)
    if (rest > 0) await sleep(rest, signal)
  } finally {
    stop.abort()
  }
}

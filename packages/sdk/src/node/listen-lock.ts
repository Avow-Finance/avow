import { randomBytes } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { foreignWords } from './own-files.js'

/**
 * The lock that keeps a second `avow-sandbox listen` off a folder. The day's capacity is counted in
 * the folder, so two listeners could both take the last place. The lock covers listeners only: the
 * MCP server's `sell`, the SDK's `sell` and a `start` session take no lock. A folder's
 * `buying.lock` is taken the same way, for a moment, by whatever writes the orders a buyer sends.
 *
 * The lock names the process that holds it, the machine, the machine's boot and when the process
 * started, so a lock is taken over only when its holder is known to be gone. Anything less certain
 * is refused, with the way to clear it, so a listener never runs beside another.
 */

/** The file in `.avow` that says which listener holds the folder. */
export const LISTEN_LOCK = 'listen.lock'

/** The file in `.avow` that says which process is sending a buyer's order from the folder. */
export const BUYING_LOCK = 'buying.lock'

/** The file beside the kept MCP server that says which command is changing it. */
export const SERVER_LOCK = 'server.lock'

/** Who holds each lock, as its refusals name them. */
const HOLDERS: Record<string, string> = {
  [LISTEN_LOCK]: 'listener',
  [BUYING_LOCK]: 'process sending an order',
  [SERVER_LOCK]: "command changing Avow's server",
}

/** How long a lock that doesn't read yet counts as one being written, in ms. */
const WRITING_GRACE_MS = 5_000

/**
 * Locks a command holds while it works. One from an earlier start of this machine, as a power cut
 * leaves, is taken over at once rather than left for a person to delete. Its age alone never frees
 * one, since a command that was paused still holds it when it goes on.
 */
const BRIEF_LOCKS: ReadonlySet<string> = new Set([SERVER_LOCK])

/** How long a listener that took over a lock waits before checking it kept it, in ms. */
const TAKEOVER_SETTLE_MS = 250

/** Who holds a lock. */
export interface LockHolder {
  pid: number
  host: string
  /** The machine's boot id, where the system has one. */
  boot: string | null
  /** When the process started, as the system counts it, where it can be read. */
  start: string | null
  /**
   * The namespace its process id is counted in, where the system has them. Two containers can share a
   * folder, a hostname and a boot while neither sees the other's processes.
   */
  ns: string | null
}

/** What a lock reads of this machine and its processes, which a test replaces. */
export interface LockFacts {
  me: LockHolder
  /** Whether a process with this id exists, owned by this user or another. */
  exists: (pid: number) => boolean
  /** When a process started, as `me.start` counts it, or null where that can't be read. */
  startOf: (pid: number) => string | null
  nowMs: () => number
}

/** The boot id Linux gives each start of the machine, or null elsewhere. */
function bootId(): string | null {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null
  } catch {
    return null
  }
}

/** The process id namespace Linux has this process in, or null elsewhere. */
function pidNamespace(): string | null {
  try {
    return readlinkSync('/proc/self/ns/pid')
  } catch {
    return null
  }
}

/** When a process started, in clock ticks since boot, from Linux's process table, or null. */
function linuxStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The command name can hold spaces and parentheses, so fields are counted after the last ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    // Field 22 of the whole line, the start time, is the 20th after the name.
    return fields[19] ?? null
  } catch {
    return null
  }
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The facts of this machine and process. */
export function machineFacts(): LockFacts {
  return {
    me: {
      pid: process.pid,
      host: hostname(),
      boot: bootId(),
      start: linuxStart(process.pid),
      ns: pidNamespace(),
    },
    exists,
    startOf: linuxStart,
    nowMs: () => Date.now(),
  }
}

/** A process as a lock names it, in one line of JSON. */
export const holderText = (h: LockHolder) => `${JSON.stringify(h)}\n`

/** What every lock starts with, since the process id is written first. */
const LOCK_OPENING = '{"pid":'

/**
 * Whether a file's text is a lock, whole or cut short, and nothing else a person may need. A power
 * cut can leave one of zeros.
 */
export const isLockText = (text: string): boolean =>
  readHolder(text) !== null ||
  text.replaceAll('\0', '') === '' ||
  (text.length < LOCK_OPENING.length
    ? LOCK_OPENING.startsWith(text)
    : text.startsWith(LOCK_OPENING) && !text.trimEnd().endsWith('}'))

/** What a lock file says, or null for one that doesn't read. */
export function readHolder(text: string): LockHolder | null {
  try {
    const h = JSON.parse(text) as Record<string, unknown>
    const nullable = (v: unknown) => v === null || typeof v === 'string'
    return Number.isSafeInteger(h.pid) &&
      typeof h.host === 'string' &&
      nullable(h.boot) &&
      nullable(h.start) &&
      // A lock an earlier release wrote names no namespace.
      (h.ns === undefined || nullable(h.ns))
      ? ({ ns: null, ...h } as unknown as LockHolder)
      : null
  } catch {
    return null
  }
}

/** Whether both processes name a value and the two differ, so one can't see the other. */
const differ = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b

/** Whether a process is one this one can judge: on this machine, in this boot and namespace. */
const inSight = (held: LockHolder, me: LockHolder): boolean =>
  held.host === me.host && !differ(held.boot, me.boot) && !differ(held.ns, me.ns)

/**
 * Whether a process is known to have ended: its id is free, or now belongs to one that started at
 * another time. One this process can't judge, such as one on another machine or in another container,
 * isn't known to have.
 */
export function holderEnded(held: LockHolder, facts: LockFacts): boolean {
  if (!inSight(held, facts.me)) return false
  const mine = held.pid === facts.me.pid
  if (!mine && !facts.exists(held.pid)) return true
  const start = mine ? facts.me.start : facts.startOf(held.pid)
  return held.start !== null && start !== null && start !== held.start
}

/**
 * Whether a lock can be taken over, or why it's refused. Only a holder known to be gone is taken
 * over: a process that no longer exists, or an id now used by a process that started at another
 * time. A lock from another machine, another boot of this one or another container is refused, since
 * this process can't see whether its holder still runs. A `brief` lock is also taken over once this
 * machine has started again since.
 */
export function judgeLock(
  held: LockHolder | null,
  writtenMs: number,
  facts: LockFacts,
  who = HOLDERS[LISTEN_LOCK],
  brief = false,
): { take: true } | { take: false; why: string } {
  const { me } = facts
  if (!held) {
    return facts.nowMs() - writtenMs < WRITING_GRACE_MS
      ? { take: false, why: `Another ${who} is taking the folder right now.` }
      : { take: true }
  }
  if (held.host !== me.host) {
    return {
      take: false,
      why: `Process ${held.pid} on ${held.host} holds the folder, which another machine shares.`,
    }
  }
  if (differ(held.boot, me.boot)) {
    if (brief) return { take: true }
    return {
      take: false,
      why: `Process ${held.pid} took the folder before this machine last started, and never let it go.`,
    }
  }
  if (differ(held.ns, me.ns)) {
    return {
      take: false,
      why: `Process ${held.pid} in another container on ${held.host} holds the folder, and this one can't see whether it still runs.`,
    }
  }
  if (held.pid === me.pid || holderEnded(held, facts)) return { take: true }
  const start = facts.startOf(held.pid)
  return {
    take: false,
    why: `Process ${held.pid} holds the folder and still runs${held.start === null || start === null ? ', or another process now has its id' : ''}.`,
  }
}

/**
 * A lock taken, or why it wasn't, with the file to remove once no listener runs. `holds` reads the
 * lock again, and says whether it's still this process's.
 */
export type ListenLock =
  | { ok: true; release: () => void; holds: () => boolean }
  | { ok: false; why: string; file: string }

/** Writes the lock in one step, so nobody reads it half written: a hard link, or else a fresh file. */
function create(file: string, temp: string, text: string): boolean {
  try {
    linkSync(temp, file)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return false
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'ENOSYS') {
      throw error
    }
  }
  try {
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

/**
 * Takes the folder's listener lock for this process, or answers with why not. A lock whose holder
 * is gone is replaced in one rename, and the listener reads it back a moment later, so of two that
 * take over at once only the one whose lock stands goes on. `name` takes another lock in the
 * folder the same way, such as `BUYING_LOCK`. It throws where the lock's name holds something else,
 * since taking it over would lose what's there.
 */
export async function takeListenLock(
  dir: string,
  facts: LockFacts = machineFacts(),
  name: string = LISTEN_LOCK,
): Promise<ListenLock> {
  const file = join(dir, name)
  const who = HOLDERS[name] ?? 'process'
  const mine = holderText(facts.me)
  const holds = () => {
    try {
      return readFileSync(file, 'utf8') === mine
    } catch {
      return false
    }
  }
  const release = () => {
    try {
      if (holds()) unlinkSync(file)
    } catch {
      // Already gone, which is what releasing wants.
    }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // A new name each time, and only where nothing has it, so this never writes over another file.
  const temp = join(dir, `${name}.${facts.me.pid}-${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(temp, mine, { flag: 'wx', mode: 0o600 })
  try {
    if (create(file, temp, mine)) return { ok: true, release, holds }
    let text: string
    let writtenMs: number
    try {
      text = readFileSync(file, 'utf8')
      writtenMs = statSync(file).mtimeMs
    } catch {
      // Released between the two reads, so it's free to create.
      return create(file, temp, mine)
        ? { ok: true, release, holds }
        : { ok: false, why: `Another ${who} took the folder just now.`, file }
    }
    if (!isLockText(text)) throw new Error(foreignWords(file))
    const judged = judgeLock(readHolder(text), writtenMs, facts, who, BRIEF_LOCKS.has(name))
    if (!judged.take) return { ok: false, why: judged.why, file }
    renameSync(temp, file)
    await sleep(TAKEOVER_SETTLE_MS)
    if (holds()) return { ok: true, release, holds }
    return { ok: false, why: `Another ${who} took the folder over at the same moment.`, file }
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // Renamed into place, or never written.
    }
  }
}

/** Takes a lock another process holds for a moment, asking again until `waitMs` is up. */
export async function waitForLock(
  dir: string,
  name: string,
  { facts = machineFacts(), waitMs = 30_000 }: { facts?: LockFacts; waitMs?: number } = {},
): Promise<ListenLock> {
  const until = Date.now() + waitMs
  for (;;) {
    const taken = await takeListenLock(dir, facts, name)
    if (taken.ok || Date.now() >= until) return taken
    await sleep(100)
  }
}

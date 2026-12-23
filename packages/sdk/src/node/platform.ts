import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isSessionId } from '@avow-finance/spec'
import type { SandboxPlatform } from '../sandbox/agent.js'
import { type SandboxStore, type SandboxStoreItem, storeItemFile } from '../sandbox/store.js'
import { agentPlaceOf, SANDBOX_DIR } from './agent-home.js'
import {
  BUYING_LOCK,
  holderEnded,
  holderText,
  type LockFacts,
  machineFacts,
  readHolder,
  takeListenLock,
} from './listen-lock.js'

export { SANDBOX_DIR }

/**
 * The folder inside `.avow` that holds sell-loop's test buyer, a business of its own whose root key
 * is kept there unsealed, and nothing else.
 */
export const TEST_BUYER_FOLDER = 'sell-loop-buyer'

/** What a folder that keeps keys tells git, so nothing in it ever reaches a commit. */
const IGNORE_ALL = '# Keys are kept here. Never commit them.\n*\n'

/**
 * Has git ignore everything in `dir`, a folder that keeps keys, by writing a `.gitignore` there
 * that matches every file, itself included. One already there is left as it is. The folder has to
 * exist. It works wherever the folder is, so a key folder made inside someone else's repository
 * stays out of its commits without that repository ignoring it.
 */
export function keepOutOfGit(dir: string): void {
  try {
    writeFileSync(join(dir, '.gitignore'), IGNORE_ALL, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** How long a store waits for another process to finish sending an order from its folder, in ms. */
const BUYING_WAIT_MS = 30_000

/**
 * Makes an agent's folder only its user can enter, with the `.gitignore` every key folder holds,
 * and says whether it was made just now. Each folder on the way that didn't exist is made the
 * same way. Windows ignores the mode, and keeps a folder in the home folder to its user by default.
 */
export function makeAgentFolder(dir: string): boolean {
  const made = !existsSync(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  keepOutOfGit(dir)
  return made
}

/** How many writes this process has begun, and the ones not yet in place. */
let writes = 0
const writing = new Set<Promise<void>>()

/** Settles once every write this process has begun is in place or has failed, for a clean exit. */
export async function writesInPlace(): Promise<void> {
  while (writing.size > 0) await Promise.allSettled([...writing])
}

/**
 * A sandbox store in a folder on this machine. Each item is a JSON file only its owner can read,
 * written whole through a temporary file, and the folder ignores itself in git. The business's
 * root key in it is sealed under the passphrase, so reading the folder doesn't give the key.
 */
export function fileStore(
  dir: string = agentPlaceOf().state,
  lock: { facts?: LockFacts; waitMs?: number } = {},
): SandboxStore {
  const file = (item: SandboxStoreItem) => join(dir, storeItemFile(item))
  return {
    place: resolve(dir),
    process: {
      name: () => holderText((lock.facts ?? machineFacts()).me).trim(),
      ended(name) {
        const held = readHolder(name)
        return held !== null && holderEnded(held, lock.facts ?? machineFacts())
      },
    },
    // Another process sending an order from the folder holds it for a moment, so this one waits.
    async hold() {
      const until = Date.now() + (lock.waitMs ?? BUYING_WAIT_MS)
      for (;;) {
        const taken = await takeListenLock(dir, lock.facts ?? machineFacts(), BUYING_LOCK)
        if (taken.ok) {
          keepOutOfGit(dir)
          return taken.release
        }
        if (Date.now() >= until) {
          throw new Error(
            `Another process is sending an order from ${dir}. ${taken.why} Once you're sure none is, remove ${taken.file}.`,
          )
        }
        await new Promise((done) => setTimeout(done, 100))
      }
    },
    async read(item) {
      try {
        return await readFile(file(item), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    write(item, text) {
      const write = async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        keepOutOfGit(dir)
        // Each write has a file of its own, so two at once never take each other's away.
        writes += 1
        const temporary = `${file(item)}.${process.pid}.${writes}.tmp`
        await writeFile(temporary, text, { mode: 0o600 })
        await rename(temporary, file(item))
      }
      const done = write()
      writing.add(done)
      const over = () => writing.delete(done)
      done.then(over, over)
      return done
    },
  }
}

/** What the runner sets for each run of the agent it starts, and nothing else of its own. */
export const RUNNER_ENV = {
  session: 'AVOW_SANDBOX_SESSION',
  run: 'AVOW_SANDBOX_RUN',
} as const

function runsDir(dir: string, session: string): string {
  if (!isSessionId(session)) throw new RangeError(`${session} isn't a session id`)
  return join(dir, 'runs', session)
}

/** The highest run number taken in a session so far, or 0 when none is. */
export function latestRun(dir: string, session: string): number {
  try {
    const taken = readdirSync(runsDir(dir, session)).map(Number).filter(Number.isSafeInteger)
    return Math.max(0, ...taken)
  } catch {
    return 0
  }
}

/**
 * Marks every run number up to `run` as taken in a session, so a session kept across a restart
 * goes on from the last run Avow's relay holds, even when this folder lost its own count.
 */
export function takenUpTo(dir: string, session: string, run: number): void {
  if (run < 1 || latestRun(dir, session) >= run) return
  const runs = runsDir(dir, session)
  mkdirSync(runs, { recursive: true, mode: 0o700 })
  writeFileSync(join(runs, String(run)), '', { mode: 0o600 })
}

/**
 * Takes the next run number in a session, in the sandbox folder `dir`. The runner and the MCP
 * server both start runs, and the screen tells runs apart by number, so each claims its number by
 * creating a file named for it, which only one process can create. A restarted MCP server goes on
 * from the numbers already taken.
 */
export function takeRun(dir: string, session: string): number {
  const runs = runsDir(dir, session)
  mkdirSync(runs, { recursive: true, mode: 0o700 })
  for (let run = latestRun(dir, session) + 1; ; run += 1) {
    try {
      writeFileSync(join(runs, String(run)), '', { flag: 'wx', mode: 0o600 })
      return run
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/**
 * The sandbox's defaults in Node. Everything goes in the folder of the agent `AVOW_AGENT` names, or
 * else the working directory's `.avow` folder, and a
 * run the runner started reports to the session it opened.
 */
export const nodePlatform: SandboxPlatform = {
  store: () => fileStore(),
  session: () => {
    const id = process.env[RUNNER_ENV.session]
    const run = Number(process.env[RUNNER_ENV.run])
    return id && isSessionId(id) && Number.isInteger(run) && run > 0 ? { id, run } : null
  },
}

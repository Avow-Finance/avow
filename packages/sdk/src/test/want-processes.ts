import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SANDBOX_PATHS, type ServiceOfferVersion } from '@avow-finance/spec'
import { UNNAMED_AGENT } from '../node/agent-name.js'
import { machineFacts } from '../node/listen-lock.js'
import { mcpSetup, setupTools } from '../node/mcp-setup.js'
import { fileStore, SANDBOX_DIR } from '../node/platform.js'
import { runWant } from '../node/want-command.js'
import { wantSetupTool } from '../node/want-setup.js'
import type { SandboxStore } from '../sandbox/store.js'
import { avow, h100, quotingSeller, TINDERBROOK } from './want-setup-avow.js'

/**
 * One folder that several processes use, each an app that may close before it hears Avow, and the
 * same want asked of each through the MCP server's tool or the command.
 */

export const listed: ServiceOfferVersion = {
  ...h100,
  unitPrice: 2_200_000n,
  negotiation: { open: ['unitPrice'], leadTime: null },
}
export const deliverBy = new Date(Date.now() + 48 * 3600_000).toISOString().slice(0, 19)
export const wanted = (quantity: number) => ({
  what: 'H100 hour',
  quantity,
  deliver_by: `${deliverBy}+00:00`,
  max_total: 400,
  seller: 'nobody named',
  asked_in_words: `${quantity} H100 hours, no more than $400`,
  business_name: 'Zushi Labs',
  country: 'JP',
})

/** The processes that closed, by their ids, which the folder's others can tell. */
export const closed = new Set<number>()

/** One process on the folder: its own store, line of turns and name on the folder's lock. */
export function processOn(
  dir: string,
  fetch: typeof globalThis.fetch,
  pid: number,
  given: Partial<Pick<Parameters<typeof wantSetupTool>[0], 'setup' | 'book' | 'bookApproved'>> = {},
) {
  const facts = machineFacts()
  const store: SandboxStore = {
    ...fileStore(join(dir, SANDBOX_DIR), {
      facts: {
        ...facts,
        me: { ...facts.me, pid, start: null },
        exists: (other) => !closed.has(other),
        startOf: () => null,
      },
    }),
    place: `process ${pid} on ${dir}`,
  }
  const setup = mcpSetup({ store, fetch, pollEvery: 20 })
  const never = async () => {
    throw new Error('nothing books here')
  }
  const want = wantSetupTool({
    store,
    setup,
    book: never,
    bookApproved: never,
    clock: () => BigInt(Math.floor(Date.now() / 1000)),
    fetch,
    ...given,
  })
  return { store, want, setup, tools: setupTools({ store, fetch }) }
}

/** The same want as `wanted`, as the command's flags. */
export const flagsFor = (quantity: number) =>
  Object.entries({
    '--what': 'H100 hour',
    '--quantity': String(quantity),
    '--by': `${deliverBy}+00:00`,
    '--max-total': '400',
    '--business': 'Zushi Labs',
    '--country': 'JP',
  }).flat()

/**
 * A folder whose first want went out from process 1001, which never heard the answer. Avow took its
 * setup, or `lost`, the request never reached Avow.
 */
export async function unheardFolder(o: { lost?: boolean; offer?: ServiceOfferVersion } = {}) {
  const offer = o.offer ?? listed
  const terms: NonNullable<Parameters<typeof avow>[0]> = {
    offer,
    ...quotingSeller(offer),
    withdrawals: true,
    oneSetupAtATime: true,
  }
  const fake = avow(terms)
  let took = () => {}
  const taken = new Promise<void>((done) => {
    took = done
  })
  const cutOff = (async (input, init) => {
    if (new URL(String(input)).pathname !== SANDBOX_PATHS.setupRequests) {
      return fake.fetch(input, init)
    }
    if (!o.lost) await fake.fetch(input, init)
    took()
    return new Promise<Response>(() => {})
  }) as typeof globalThis.fetch
  const dir = mkdtempSync(join(tmpdir(), 'avow-want-unheard-'))
  void processOn(dir, cutOff, 1001)
    .want.call(wanted(192))
    .catch(() => {})
  await taken
  return {
    dir,
    fake,
    /** Changes what the test seller lists from now on. */
    relist: (next: ServiceOfferVersion) => {
      terms.offer = next
    },
    two: processOn(dir, fake.fetch, 1002),
  }
}

/** A budget with no particular purchase, as `set_up_avow` takes one, for the same business. */
export const budgetInput = () => ({
  businessName: 'Zushi Labs',
  country: 'JP',
  name: UNNAMED_AGENT,
  buyer: {
    suppliers: [TINDERBROOK],
    perCommitment: 20,
    atOnce: 20,
    ends: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
    reasons: { suppliers: 'It', perCommitment: 'needs', atOnce: 'these', ends: 'limits' },
  },
})

/** `avow-sandbox want` for `quantity` in a process of the folder, until it ends or `until` shows. */
export async function runCommand(
  process: Pick<ReturnType<typeof processOn>, 'store'>,
  fetch: typeof globalThis.fetch,
  quantity: number,
  until?: string,
): Promise<string> {
  const out: string[] = []
  const stop = new AbortController()
  const say = (text: string) => {
    out.push(text)
    if (until !== undefined && text.includes(until)) stop.abort(new Error('stopped by the test'))
  }
  await runWant(flagsFor(quantity), {
    store: process.store,
    fetch,
    pollEvery: 20,
    signal: stop.signal,
    out: say,
    err: say,
  }).catch((error: Error) => out.push(error.message))
  return out.join('\n')
}

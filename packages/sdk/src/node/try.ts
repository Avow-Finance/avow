import { createInterface } from 'node:readline/promises'
import { DEMO_SUPPLIER_NAME } from '@avow-finance/spec'
import { agentContext, agentRequest, sandboxAgent } from '../sandbox/agent.js'
import { demoSupplierId } from '../sandbox/loop.js'
import { sandboxServices } from '../sandbox/services.js'
import { sandboxTestSellers } from '../sandbox/test-sellers.js'
import { tell, tellReason } from './cli-output.js'
import { listenCommand } from './listen.js'
import { readLoopArgs } from './loop.js'
import { fileStore } from './platform.js'
import { writeOfferFile } from './services.js'
import type { TryEnd, WaitDeps } from './try-ask.js'
import { runDealGoesWrong } from './try-deal-goes-wrong.js'
import { runFirstDeal } from './try-first-deal.js'
import { runLimits } from './try-limits.js'
import { runSalesperson } from './try-salesperson.js'

/**
 * `avow-sandbox try <scenario>` runs one of four scenarios with the agent in this folder, each on
 * what the SDK already does, so a developer sees their agent do something new in minutes. Each
 * says before it starts what it spends in test dollars and what the person will be asked to
 * approve. It acts with the agent's key alone, kept in `.avow`, and approves nothing.
 */

/** The scenarios, in the order a developer meets them. */
export const TRY_SCENARIOS = ['first-deal', 'limits', 'deal-goes-wrong', 'salesperson'] as const
export type TryScenario = (typeof TRY_SCENARIOS)[number]

const USAGE = `try takes one of ${TRY_SCENARIOS.join(', ')}`

/**
 * What `avow-sandbox try` was asked to run. Only the late cancellation takes a reserve, read as
 * `loop` reads it, so only that scenario carries one.
 */
export type TryRun =
  | { scenario: Exclude<TryScenario, 'deal-goes-wrong'> }
  | { scenario: 'deal-goes-wrong'; reserve: number }

/** What `avow-sandbox try` was asked to run, or why it can't. */
export function readTryArgs(args: readonly string[]): TryRun | { error: string } {
  const [name, ...rest] = args
  const scenario = TRY_SCENARIOS.find((s) => s === name)
  if (!scenario) return { error: USAGE }
  if (scenario !== 'deal-goes-wrong') {
    return rest.length === 0 ? { scenario } : { error: `try ${scenario} takes nothing more` }
  }
  const read = readLoopArgs(rest, 'try deal-goes-wrong')
  return 'error' in read ? read : { scenario, reserve: read.reserve }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Runs a scenario with the agent in this folder. */
async function run(r: TryRun): Promise<TryEnd> {
  const store = fileStore()
  const log = (line: string) => console.log(line)
  const wait: WaitDeps = { read: (id) => agentRequest(id, { store }), sleep, log }
  switch (r.scenario) {
    case 'first-deal': {
      const [agent, services] = await Promise.all([
        sandboxAgent({ store, session: null }),
        sandboxServices({ store }),
      ])
      return runFirstDeal({ sellers: () => sandboxTestSellers(), agent, services, wait })
    }
    case 'limits': {
      const { send, deployment } = await agentContext({ store })
      const [agent, id] = await Promise.all([
        sandboxAgent({ store, session: null, deployment, fetch: send }),
        demoSupplierId(deployment, send),
      ])
      return runLimits({ supplier: { id, name: DEMO_SUPPLIER_NAME }, agent, wait })
    }
    case 'deal-goes-wrong':
      return runDealGoesWrong({ store, reserve: r.reserve, log })
    case 'salesperson': {
      const services = await sandboxServices({ store })
      // Guided setup's questions are asked on a terminal, and the listener takes it back after.
      const lines = process.stdin.isTTY
        ? createInterface({ input: process.stdin, output: process.stdout })
        : null
      return runSalesperson({
        services,
        writeOffer: writeOfferFile,
        ask: lines ? (question) => lines.question(question).catch(() => null) : null,
        log,
        now: () => BigInt(Math.floor(Date.now() / 1000)),
        listen: () => {
          lines?.close()
          return listenCommand()
        },
      }).finally(() => lines?.close())
    }
  }
}

/** `avow-sandbox try <scenario>`, which exits with 1 when the scenario stops before it finishes. */
export async function tryCommand(args: readonly string[]): Promise<void> {
  const read = readTryArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const end = await run(read)
  tell({ scenario: read.scenario, finished: end.ok })
  if (!end.ok) {
    if (end.reason) tellReason(end.reason)
    console.error(end.why)
    if (end.reason && !end.why.includes(end.reason)) {
      console.error(`The reason code is ${end.reason}.`)
    }
    process.exitCode = 1
  }
}

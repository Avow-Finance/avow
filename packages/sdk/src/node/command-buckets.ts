import { homedir } from 'node:os'
import { AGENT_ENV, DEFAULT_AGENT, folderHoldsAgent, noAgentChosenLines } from './agent-home.js'
import { shellLine } from './shell-words.js'

/**
 * Which commands may make an agent, and which stop and ask when nothing chose one. A command
 * chooses its agent with `--agent`, `AVOW_AGENT`, `--dir` or the `.avow` in the folder it runs in,
 * and only the commands that exist to make an agent make one where none was chosen.
 *
 * - `creates`: `connect`, `set-up`, `init` and `agent`, which make an agent, or pick one, on purpose.
 * - `free`: commands that need no agent and write none, such as `verify` and `test-sellers`.
 * - `acts`: everything that acts as an agent or reads one, which stops with two lines when nothing
 *   chose an agent, before it reads or writes anything.
 * - `own`: commands that choose for themselves. `mcp` holds the server and `mcp add` to the same
 *   rule in `mcp.ts`, since `avow-sandbox-mcp` runs it without this command line, and `start`,
 *   `job` and `fresh` run only in a folder create-avow-agent made, refusing anywhere else before
 *   they write.
 */
export type CommandBucket = 'creates' | 'free' | 'acts' | 'own'

/** Every command `cli.ts` runs, by its first word, with its bucket. */
export const COMMAND_BUCKETS = {
  connect: 'creates',
  'set-up': 'creates',
  init: 'creates',
  agent: 'creates',
  help: 'free',
  '--help': 'free',
  '-h': 'free',
  verify: 'free',
  'test-sellers': 'free',
  offer: 'acts',
  want: 'acts',
  order: 'acts',
  listen: 'acts',
  sales: 'acts',
  decline: 'acts',
  withdraw: 'acts',
  thread: 'acts',
  negotiate: 'acts',
  counter: 'acts',
  accept: 'acts',
  tender: 'acts',
  auction: 'acts',
  bid: 'acts',
  sell: 'acts',
  'ask-to-sell': 'acts',
  'ask-to-change': 'acts',
  'ask-to-approve-sale': 'acts',
  'top-up': 'acts',
  loop: 'acts',
  'sell-loop': 'acts',
  try: 'acts',
  mcp: 'own',
  start: 'own',
  job: 'own',
  fresh: 'own',
} as const satisfies Record<string, CommandBucket>

/** The bucket of a command line, by its first word, or null for a word that names no command. */
export function bucketOf(args: readonly string[]): CommandBucket | null {
  const [first] = args
  if (first === undefined || first.startsWith('--')) {
    // No command, or only the runner's flags, runs the runner.
    return first === '--help' ? 'free' : 'own'
  }
  return Object.hasOwn(COMMAND_BUCKETS, first)
    ? COMMAND_BUCKETS[first as keyof typeof COMMAND_BUCKETS]
    : null
}

/**
 * Why a command line given no `--agent` and no `--dir` stops, or null when it goes on: a command
 * that acts, with no `AVOW_AGENT` and no agent kept in the working folder. Only that folder is
 * read, never one above it, so the `.avow` in the home folder is never taken by accident.
 */
export function noAgentChosen(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): string | null {
  if (bucketOf(args) !== 'acts') return null
  const named = env[AGENT_ENV]
  if ((named !== undefined && named !== '') || folderHoldsAgent(cwd, home)) return null
  const command = shellLine(args)
  return [
    `No agent is named and ${cwd} keeps none in .avow, so ${args[0]} stops before it makes one.`,
    ...noAgentChosenLines(
      {
        useMain: `npx avow-sandbox --agent ${DEFAULT_AGENT} ${command}`,
        makeMain: `npx avow-sandbox init, then npx avow-sandbox --agent ${DEFAULT_AGENT} ${command}`,
        own: `npx avow-sandbox agent create <name> (or init --name <name>), then npx avow-sandbox --agent <name> ${command}`,
      },
      home,
    ),
  ].join('\n')
}

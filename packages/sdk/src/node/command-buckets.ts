import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  chosenAgentPlace,
  DEFAULT_AGENT,
  folderHoldsAgent,
  noAgentChosenLines,
} from './agent-home.js'
import { shellLine } from './shell-words.js'

/**
 * Which commands may make an agent, and which stop and ask when nothing chose one. A command
 * chooses its agent with `--agent`, `AVOW_AGENT`, `--dir` or the `.avow` in the folder it runs in,
 * and only the commands that exist to make an agent make one where none was chosen.
 *
 * - `creates`: `connect`, `set-up`, `init` and `agent`, which make an agent, or pick one, on purpose.
 * - `free`: commands that need no agent and write none, such as `verify` and `test-sellers`.
 * - `reads`: commands that only read an agent, which stop when nothing chose one.
 * - `acts`: commands that act as an agent, which stop when nothing chose one.
 * - `own`: commands that choose for themselves. `mcp` holds the server and `mcp add` to the same
 *   rule in `mcp.ts` with `serverNoAgentWords` and `addRefusal`, since `avow-sandbox-mcp` runs it
 *   without this command line, and `start`, `job` and `fresh` run only in a folder
 *   create-avow-agent made, refusing anywhere else before they write.
 *
 * A word this list doesn't hold names no command, and `cli.ts` refuses it before anything else,
 * so a command added without a bucket can't run, and `noAgentChosen` stops it if it ever did.
 */
export type CommandBucket = 'creates' | 'free' | 'reads' | 'acts' | 'own'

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
  sales: 'reads',
  thread: 'reads',
  offer: 'acts',
  want: 'acts',
  order: 'acts',
  listen: 'acts',
  decline: 'acts',
  withdraw: 'acts',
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

/**
 * The bucket of a command line, by its first word, or `unknown` for a word that names no command.
 * No word, or only the runner's flags, runs the runner.
 */
export function bucketOf(args: readonly string[]): CommandBucket | 'unknown' {
  const [word] = args
  if (word === '--help') return 'free'
  if (word === undefined || word.startsWith('--')) return 'own'
  return Object.hasOwn(COMMAND_BUCKETS, word)
    ? COMMAND_BUCKETS[word as keyof typeof COMMAND_BUCKETS]
    : 'unknown'
}

/** The buckets that go on with no agent chosen. Every other one stops, `unknown` among them. */
const GOES_ON: ReadonlySet<CommandBucket | 'unknown'> = new Set(['creates', 'free', 'own'])

/**
 * Why a command line given no `--agent` and no `--dir` stops, or null when it goes on. It goes on
 * for a command that makes an agent, needs none or chooses for itself, and for any other once
 * `chosenAgentPlace` finds an agent, so the two read one rule. Only the working folder is read,
 * never one above it, and the `.avow` in the home folder counts only as `folderHoldsAgent` says.
 * A name in `AVOW_AGENT` that names no agent throws, as `chosenAgentPlace` does.
 */
export function noAgentChosen(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): string | null {
  const bucket = bucketOf(args)
  if (GOES_ON.has(bucket) || chosenAgentPlace(env, cwd, home) !== null) return null
  const command = shellLine(args)
  const why = bucket === 'reads' ? 'has no agent to read' : 'stops before it makes one'
  return [
    `No agent is named and ${cwd} keeps none in .avow, so ${args[0]} ${why}.`,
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

/**
 * What `mcp add` and a server say when nothing chose an agent, with the client's name where it's
 * known: the main agent, or `init` to make it, and an agent just for this project.
 */
export function clientNoAgentLines(client: string, home: string = homedir()): string[] {
  return noAgentChosenLines(
    {
      useMain: `npx avow-sandbox agent use ${DEFAULT_AGENT} ${client}`,
      makeMain: `npx avow-sandbox init ${client}`,
      own: `npx avow-sandbox init --name <name> ${client}`,
    },
    home,
  )
}

/** What a server started with no `--agent`, no `--dir`, no `AVOW_AGENT` and no `.avow` says. */
export function serverNoAgentWords(cwd: string, home: string = homedir()): string {
  return [
    `This server was started with no --agent and no --dir, and ${cwd} keeps no agent in .avow, so it makes none there and stops.`,
    ...clientNoAgentLines('<client>', home),
  ].join('\n')
}

/** The files create-avow-agent puts in the folder it makes, which its own `npm start` sets up. */
const SAMPLE_FILES = ['business.ts', 'agent.ts'] as const

/**
 * Why `mcp add` gives a client no agent, or null when it goes on: the working folder keeps no
 * agent in `.avow` and no leading `--dir` chose it, so the client would make one wherever it ran.
 * A folder create-avow-agent made gets its agent from `npm start`, so it's told that instead.
 */
export function addRefusal(
  client: string,
  cwd: string,
  home: string = homedir(),
  folderChosen = false,
): string | null {
  if (folderChosen || folderHoldsAgent(cwd, home)) return null
  if (SAMPLE_FILES.every((file) => existsSync(join(cwd, file)))) {
    return `mcp add gives a client the agent kept in this folder's .avow, and ${cwd} has none yet, so it adds nothing. Run npm start here first, which sets up this folder's business and its agent, then run mcp add ${client} again.`
  }
  return [
    `mcp add gives a client the agent kept in this folder's .avow, and ${cwd} keeps none, so it adds nothing.`,
    ...clientNoAgentLines(client, home),
  ].join('\n')
}

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_ENV,
  chosenAgentPlace,
  DEFAULT_AGENT,
  folderHoldsAgent,
  homeAgentNames,
  isHomeFolder,
  mainAgent,
  noAgentChosenLines,
} from './agent-home.js'
import { shellLine } from './shell-words.js'

/**
 * Which commands may make an agent, and which stop and ask when nothing chose one. A command
 * chooses its agent with `--agent`, `AVOW_AGENT`, `--dir` or the `.avow` in the folder it runs in,
 * and only the commands that exist to make an agent make one where none was chosen.
 *
 * - `creates`: `connect`, `set-up`, `init` and `agent`, which make an agent, or pick one, on purpose.
 * - `free`: commands that need no agent and write none, such as `verify` and `update`.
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
  '--version': 'free',
  '-v': 'free',
  verify: 'free',
  'test-sellers': 'free',
  update: 'free',
  remove: 'free',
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
  if (word === '--help' || word === '--version') return 'free'
  if (word === undefined || word.startsWith('--')) return 'own'
  return Object.hasOwn(COMMAND_BUCKETS, word)
    ? COMMAND_BUCKETS[word as keyof typeof COMMAND_BUCKETS]
    : 'unknown'
}

/** The buckets that go on with no agent chosen. Every other one stops, `unknown` among them. */
const GOES_ON: ReadonlySet<CommandBucket | 'unknown'> = new Set(['creates', 'free', 'own'])

/** The commands that make an agent in the folder they run in, which never runs in the home folder. */
const MAKES_HERE: ReadonlySet<string> = new Set(['connect', 'set-up'])

/** Flags that make a notice command act, posting, bidding, ordering or declining. */
const NOTICE_ACTS: ReadonlySet<string> = new Set(['--price', '--offer', '--order', '--decline'])

/**
 * Whether a command line only reads: `sales` and `thread`, `offer list`, `offer listed-with-avow`
 * and `offer search`, `set-up status` and `set-up cancel`, which read or take back a setup the
 * folder already has, and `tender`, `auction` or `bid` given a notice and nothing that acts on it.
 */
export function onlyReads(args: readonly string[]): boolean {
  const [word, next] = args
  if (word === undefined) return false
  if (bucketOf(args) === 'reads') return true
  if (word === 'offer') return next === 'list' || next === 'listed-with-avow' || next === 'search'
  if (word === 'set-up') return next === 'status' || next === 'cancel'
  if (word === 'tender' || word === 'auction' || word === 'bid') {
    return next !== undefined && !next.startsWith('--') && !args.some((a) => NOTICE_ACTS.has(a))
  }
  return false
}

/** The commands that only ever buy, or ask for more to buy with, which an agent that only sells never runs. */
const BUYS: ReadonlySet<string> = new Set([
  'want',
  'order',
  'negotiate',
  'tender',
  'ask-to-change',
  'top-up',
  'loop',
] satisfies (keyof typeof COMMAND_BUCKETS)[])

/** Whether a command line buys, or asks for more to buy with. */
export const buys = (args: readonly string[]): boolean =>
  BUYS.has(args[0] ?? '') && !onlyReads(args)

/** The files create-avow-agent puts in the folder it makes, which its own `npm start` sets up. */
const SAMPLE_FILES = ['business.ts', 'agent.ts'] as const

/** Whether a folder is one create-avow-agent made, whose own `npm start` sets up its agent. */
export const isSampleFolder = (cwd: string): boolean =>
  SAMPLE_FILES.every((file) => existsSync(join(cwd, file)))

/** What a folder create-avow-agent made says before `npm start` has set up its agent. */
const runNpmStartFirst = (command: string): string =>
  `Run npm start here first, which sets up this folder's business and its agent, then run ${command} again.`

/**
 * Makes the main agent and runs a command with it. `init` makes none for a client that starts an
 * agent already, so this names the command that makes one whatever any client starts.
 */
const makeThen = (command: string): string =>
  `npx avow-sandbox agent create ${DEFAULT_AGENT}, then npx avow-sandbox --agent ${DEFAULT_AGENT} ${command}`

/**
 * Why a command line given no `--agent` and no `--dir` stops, or null when it goes on. It goes on
 * for a command that makes an agent, needs none or chooses for itself, and for any other once
 * `chosenAgentPlace` finds an agent, so the two read one rule. Only the working folder is read,
 * never one above it, and the `.avow` in the home folder counts only as `folderHoldsAgent` says.
 * `connect` and `set-up` make their agent in the folder they run in, so in the home folder, whose
 * `.avow` holds the named agents, they stop too unless `AVOW_AGENT` names one. A name in
 * `AVOW_AGENT` that names no agent throws, as `chosenAgentPlace` does.
 */
export function noAgentChosen(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): string | null {
  const bucket = bucketOf(args)
  const command = shellLine(args)
  if (MAKES_HERE.has(args[0] ?? '') && isHomeFolder(cwd, home)) {
    const named = env[AGENT_ENV]
    return named !== undefined && named !== '' ? null : inHomeWords(args, command, home)
  }
  if (GOES_ON.has(bucket) || chosenAgentPlace(env, cwd, home) !== null) return null
  const why = onlyReads(args) ? 'has no agent to read' : 'stops before it makes one'
  const first = `No agent is named and ${cwd} keeps none in .avow, so ${args[0]} ${why}.`
  if (isSampleFolder(cwd)) return `${first}\n${runNpmStartFirst(`npx avow-sandbox ${command}`)}`
  return [
    first,
    ...noAgentChosenLines(
      {
        use: (name) => `npx avow-sandbox --agent ${name} ${command}`,
        makeMain: makeThen(command),
        own: `npx avow-sandbox agent create <name> (or init --name <name>), then npx avow-sandbox --agent <name> ${command}`,
      },
      home,
    ),
  ].join('\n')
}

/**
 * What `connect` or `set-up` says in the home folder with no agent named: the named agent to run
 * it as, the main one first, or how to make one when there's none yet.
 */
function inHomeWords(args: readonly string[], command: string, home: string): string {
  const names = homeAgentNames(home)
  const pick = mainAgent(home)
  const first = onlyReads(args)
    ? `No agent is named and this is your home folder, where .avow keeps your named agents, so ${args[0]} ${args[1]} has no agent to read.`
    : `${args[0]} makes its agent in the folder it runs in, and this is your home folder, where .avow keeps your named agents, so it stops and makes nothing.`
  return [
    first,
    pick === null
      ? `Run ${makeThen(command)}.`
      : `Run npx avow-sandbox --agent ${pick} ${command}${names.length > 1 ? `, or name another of ${names.join(', ')}` : ''}.`,
    // An agent made in the home folder before names stays where it is, and a leading --dir reaches it.
    ...(folderHoldsAgent(home, home)
      ? [
          `The agent kept in your home folder's .avow from before names is still there, and npx avow-sandbox --dir ~ ${command} reaches it.`,
        ]
      : []),
    `For an agent just for one project, run ${args[0]} in that project's folder.`,
  ].join('\n')
}

/** The `--tools` words a command was given, as the end of the line that takes its place. */
const toolsFlag = (toolSets: string | undefined): string =>
  toolSets === undefined ? '' : ` ${shellLine(['--tools', toolSets])}`

/**
 * What `mcp add` and a server say when nothing chose an agent, with the client's name where it's
 * known: the main agent, or `init` to make it, and an agent just for this project. `toolSets` is
 * what `--tools` was given, which each line carries on.
 */
export function clientNoAgentLines(
  client: string,
  home: string = homedir(),
  toolSets?: string,
): string[] {
  const to = `${client}${toolsFlag(toolSets)}`
  return noAgentChosenLines(
    {
      use: (name) => `npx avow-sandbox agent use ${name} ${to}`,
      // Named, since a plain `init` keeps whatever agent the client starts already.
      makeMain: `npx avow-sandbox init --name ${DEFAULT_AGENT} ${to}`,
      own: `npx avow-sandbox init --name <name> ${to}`,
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

/**
 * Why `mcp add` gives a client no agent, or null when it goes on: the working folder keeps no
 * agent in `.avow` and no leading `--dir` chose it, so the client would make one wherever it ran.
 * A folder create-avow-agent made gets its agent from `npm start`, so it's told that instead.
 * `toolSets` is what `--tools` was given, carried into every line it names.
 */
export function addRefusal(
  client: string,
  cwd: string,
  home: string = homedir(),
  folderChosen = false,
  toolSets?: string,
): string | null {
  if (folderChosen || folderHoldsAgent(cwd, home)) return null
  if (isSampleFolder(cwd)) {
    return `mcp add gives a client the agent kept in this folder's .avow, and ${cwd} has none yet, so it adds nothing. ${runNpmStartFirst(`mcp add ${client}${toolsFlag(toolSets)}`)}`
  }
  return [
    `mcp add gives a client the agent kept in this folder's .avow, and ${cwd} keeps none, so it adds nothing.`,
    ...clientNoAgentLines(client, home, toolSets),
  ].join('\n')
}

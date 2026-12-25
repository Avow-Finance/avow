#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { SANDBOX_TOOLS } from '@avow-finance/spec'
import { setRequestClient } from '../http.js'
import {
  type AgentPlace,
  chosenAgentPlace,
  existingHomeAgent,
  folderAgent,
  placeOf,
} from './agent-home.js'
import { toolSetsHeld } from './client-agents.js'
import { addRefusal, serverNoAgentWords } from './command-buckets.js'
import { giveAgent } from './give-agent.js'
import { printedOnly } from './help.js'
import { type KeptServer, keepServer, notKeptWords, setUpLine } from './lasting-server.js'
import { mcpZone } from './local-time.js'
import { mcpAgentOn } from './mcp-agent.js'
import {
  addedLines,
  isMcpClient,
  MCP_CLIENTS,
  type McpClient,
  machine,
  mcpServersJson,
  nextAfterAdd,
  serverLaunch,
} from './mcp-clients.js'
import { folderHost, folderWords } from './mcp-folder.js'
import type { McpAgentOptions } from './mcp-host.js'
import { mcpMessages } from './mcp-messages.js'
import { MCP_SERVER } from './mcp-version.js'
import { approvalOpener } from './open-approval.js'
import { writesInPlace } from './platform.js'
import { readToolSets, TOOL_SETS_SENTENCE, type ToolSet } from './tool-sets.js'

/**
 * `avow-sandbox-mcp` gives a model in Claude Code, Claude Desktop or any other MCP client an agent
 * for one folder. It connects the agent to a business itself, asking for authority with a key it
 * makes and keeps in the folder, and once the administrator approves it commits through the same
 * SDK calls agent.ts makes. It never holds the business's key. Each commitment tool call reports to
 * the screen the runner opened, marked as the MCP agent's.
 *
 *   avow-sandbox-mcp [--agent <name>]          serves MCP over stdio for the named agent
 *   avow-sandbox-mcp [--dir <folder>]          serves MCP over stdio for the agent in <folder>
 *   avow-sandbox-mcp add claude-code           adds the server to Claude Code for this folder
 *   avow-sandbox-mcp add claude-desktop        adds the server to Claude Desktop
 *   avow-sandbox-mcp add cursor                adds it to this folder's .cursor/mcp.json
 *   avow-sandbox-mcp add vscode                adds it to VS Code through code --add-mcp
 *   avow-sandbox-mcp add codex                 adds it to Codex through codex mcp add
 *   avow-sandbox-mcp add config                prints the mcpServers block any other client reads
 */

export const SERVER = MCP_SERVER

/**
 * The MCP agent for one agent kept on this computer, a named one or the one in a folder. A string is
 * a folder agent's folder.
 */
export function mcpAgent(where: AgentPlace | string, options: McpAgentOptions = {}) {
  return mcpAgentOn({
    ...options,
    ...folderHost(placeOf(where), options.fetch ? { fetch: options.fetch } : {}),
  })
}

/** Where `serve` reads and writes, and how it leaves once its input closes. */
export interface ServeIo {
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
  /**
   * Called once input has closed, every call in flight has answered and the agent has stopped,
   * `process.exit(0)` by default.
   */
  exit?: () => void
}

/** The longest the server waits for a client that stopped reading before it exits, in ms. */
const LAST_WORDS_MS = 5_000

/**
 * Settles once everything written to `output` has gone out, or can't, since a client that closed
 * its end reads no more. One that keeps it open and stops reading holds the server for a while only.
 */
function sentWhole(output: NodeJS.WritableStream): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, LAST_WORDS_MS)
    const over = () => {
      clearTimeout(timer)
      done()
    }
    output.once('error', over)
    output.write('', over)
  })
}

/**
 * Serves MCP over stdio, a JSON-RPC message per line, for the agent in `dir`. When the client
 * closes its input, the server lets every call in flight finish, stops each buy it sees through at
 * its next wait and lets the workers' signer answer what it's signing, so nothing it signs or writes
 * to `.avow` is cut short, then exits, even while a setup or a request waits in the background. What `.avow`
 * holds stays as it is, so the next server picks the wait up again.
 */
export function serve(
  where: AgentPlace | string,
  io: ServeIo = { input: process.stdin, output: process.stdout },
  options: { toolSets?: readonly ToolSet[] } = {},
): void {
  // The client names itself in `initialize`, and only a client a person works in gets a browser.
  let client: string | null = null
  const agent = mcpAgent(where, {
    ...(options.toolSets ? { toolSets: options.toolSets } : {}),
    opener: approvalOpener({
      place: () => ({ platform: process.platform, env: process.env, client }),
    }),
    client: () => client,
    zone: () => mcpZone({ platform: process.platform, env: process.env, client }),
  })
  const inFlight = new Set<Promise<void>>()
  agent
    .startWorkers()
    .catch((error: unknown) =>
      process.stderr.write(
        `The workers' signer didn't start: ${error instanceof Error ? error.message : String(error)}\n`,
      ),
    )
  const send = (text: string) => {
    io.output.write(`${text}\n`)
  }
  const messages = mcpMessages({
    agent,
    instructions: folderWords(placeOf(where)).instructions,
    // The business's console shows which client the agent says it runs in, from this.
    named(name) {
      client = name
      setRequestClient(client === null ? 'MCP' : `MCP: ${client}`)
    },
    notify: send,
  })
  const lines = createInterface({ input: io.input })
  // A client that closed the end it reads from hears nothing more, so the server ends as it does
  // when the client closes its input.
  io.output.on('error', () => lines.close())
  lines.on('close', () => {
    void Promise.allSettled([...inFlight])
      .then(() => agent.stop())
      .catch(() => {})
      .then(() => Promise.all([sentWhole(io.output), writesInPlace()]))
      .then(() => (io.exit ?? (() => process.exit(0)))())
  })
  lines.on('line', (line) => {
    const handled = messages.handle(line, send).catch((error: unknown) => {
      process.stderr.write(
        `A message went unanswered: ${error instanceof Error ? error.message : String(error)}\n`,
      )
    })
    inFlight.add(handled)
    void handled.then(() => inFlight.delete(handled))
  })
}

/**
 * Adds the server to one MCP client, or prints the block any other client reads, against this
 * folder's agent.
 */
async function add(
  client: McpClient | 'config',
  dir: string,
  given: readonly ToolSet[] | null,
): Promise<number> {
  const place = folderAgent(dir)
  let kept: KeptServer
  try {
    kept = await keepServer()
  } catch (error) {
    console.error(notKeptWords(error))
    return 1
  }
  const line = setUpLine(kept)
  if (client === 'config') {
    // Standard output holds the block alone, for a program that reads it.
    if (line !== null) console.error(line)
    process.stdout.write(mcpServersJson(serverLaunch(place, given, kept.start)))
    return 0
  }
  if (line !== null) console.log(`\n${line}`)
  const toolSets = given ?? toolSetsHeld(client, place, machine)
  const launch = serverLaunch(place, toolSets, kept.start)
  const next = nextAfterAdd(existsSync(join(place.state, 'agent.json')), client)
  const added = giveAgent(client, launch, { place, next })
  for (const line of addedLines(added, client, dir, homedir())) console.log(`\n${line}`)
  if (added.ok) console.log(`\n${toolSetsLine(toolSets)}`)
  return added.ok ? 0 : 1
}

/** What `mcp add` says about the tools the client will list. */
export function toolSetsLine(toolSets: readonly ToolSet[] | null): string {
  const named = (toolSets ?? []).filter((s) => s !== 'buying')
  return named.length > 0
    ? `The server lists the buying tools and ${named.join(', ')}, and the agent turns on any other set with enable_tools.`
    : 'The server lists the buying tools, and the agent turns on selling, negotiation, workers, auctions or advanced with enable_tools when you ask for them. Add --tools all to list every tool from the start.'
}

/** Runs only as the command, so a test can import the server. */
const isMain = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

/**
 * What `avow-sandbox mcp add` takes, read from the words after `add`, or why it can't run: the
 * client first, and the tool sets `--tools` names wherever it stands. Any other word is left unread.
 */
export function readMcpAddArgs(
  args: readonly string[],
): { client: McpClient | 'config'; toolSets: ToolSet[] | null } | { error: string } {
  const tools = args.indexOf('--tools')
  const named = tools >= 0 ? readToolSets(args[tools + 1] ?? '') : null
  if (named && named.unknown.length > 0) {
    return { error: `There's no tool set named ${named.unknown.join(', ')}. ${TOOL_SETS_SENTENCE}` }
  }
  const [client] = args
  if (client !== 'config' && !isMcpClient(client)) {
    return {
      error: `Use avow-sandbox mcp add with one of ${MCP_CLIENTS.join(', ')}, or avow-sandbox mcp add config for the block any other MCP client reads.`,
    }
  }
  return { client, toolSets: named ? named.sets : null }
}

/** Which agent a server's own arguments name, read with nothing opened, or why they don't read. */
export function readServerArgs(
  argv: readonly string[],
): { by: 'name' | 'folder'; given: string } | { by: 'default' } | { error: string } {
  const dir = argv.indexOf('--dir')
  const named = argv.indexOf('--agent')
  if (dir >= 0 && named >= 0) {
    return { error: 'Give --agent <name> or --dir <folder>, not both.' }
  }
  if (named >= 0) return { by: 'name', given: argv[named + 1] ?? '' }
  return dir >= 0 ? { by: 'folder', given: argv[dir + 1] ?? '.' } : { by: 'default' }
}

/**
 * The agent a server started with these arguments acts as: the one `--agent` names, the folder
 * `--dir` names, or else the one `AVOW_AGENT` names or the working folder's when it keeps one, as
 * every command finds it. With none of those it makes no agent in whatever folder its client
 * started it in, and says how to choose one. `folderChosen` is a leading `--dir` on the command
 * line, which already moved the working folder there.
 */
export function serverPlace(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
  folderChosen = false,
): { place: AgentPlace } | { error: string } {
  const read = readServerArgs(argv)
  if ('error' in read) return read
  // A name that names no agent made yet is refused, so a mistyped name in a client's settings
  // never makes a fresh key.
  if (read.by === 'name') return existingHomeAgent(read.given, home)
  if (read.by === 'folder') return { place: folderAgent(resolve(read.given)) }
  if (folderChosen) return { place: folderAgent(cwd) }
  try {
    const place = chosenAgentPlace(env, cwd, home)
    if (place !== null) return { place }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  return { error: serverNoAgentWords(cwd, home) }
}

/**
 * `avow-sandbox-mcp [add <client> | add config | --agent <name> | --dir <folder>] [--tools <sets>]`, which `avow-sandbox mcp` runs too, so npx
 * finds it with nothing installed first.
 */
export async function mcpCommand(
  argv: readonly string[],
  options: { folderChosen?: boolean } = {},
): Promise<void> {
  const tools = argv.indexOf('--tools')
  const named = tools >= 0 ? readToolSets(argv[tools + 1] ?? '') : null
  const folderChosen = options.folderChosen === true
  if (argv[0] === 'add') {
    const read = readMcpAddArgs(argv.slice(1))
    if ('error' in read) {
      console.error(read.error)
      process.exitCode = 1
      return
    }
    const refused = addRefusal(read.client, process.cwd(), homedir(), folderChosen, argv[tools + 1])
    if (refused !== null) {
      console.error(refused)
      process.exitCode = 1
      return
    }
    process.exitCode = await add(read.client, process.cwd(), read.toolSets)
    return
  }
  const place = serverPlace(argv, process.env, process.cwd(), homedir(), folderChosen)
  if ('error' in place) {
    process.stderr.write(`${place.error}\n`)
    process.exitCode = 1
    return
  }
  // The flag and the variable each add sets, and a word naming none is said on standard error,
  // since the client that started the server shows no refusal.
  const fromEnv = readToolSets(process.env.AVOW_MCP_TOOLS ?? '')
  const unknown = [...(named?.unknown ?? []), ...fromEnv.unknown]
  if (unknown.length > 0) {
    process.stderr.write(
      `Left out tool sets that don't exist, ${unknown.join(', ')}. ${TOOL_SETS_SENTENCE}\n`,
    )
  }
  // Standard output carries the protocol, so anything the SDK prints goes to standard error.
  console.log = (...items: unknown[]) => console.error(...items)
  serve(place.place, undefined, { toolSets: [...(named?.sets ?? []), ...fromEnv.sets] })
}

if (isMain) {
  const argv = process.argv.slice(2)
  // Asking for help or the version starts no server.
  const printed = printedOnly(['mcp', ...argv], SERVER.version)
  if (printed !== null) console.log(printed)
  else void mcpCommand(argv)
}

export { readGpuBooking } from './mcp-agent.js'
export { MCP_TOOLS } from './mcp-tools.js'
export type { ToolAnswer } from './tool-answer.js'
export { SANDBOX_TOOLS }

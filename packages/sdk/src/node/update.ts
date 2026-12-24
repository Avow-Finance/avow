import { DEFAULT_AGENT } from './agent-home.js'
import { type AvowLine, avowLines, folderOf, otherProjectsLine, whereOf } from './avow-lines.js'
import { toolSetsOf } from './client-agents.js'
import { type KeptServer, keepServer, keptServerLine, notKeptWords } from './lasting-server.js'
import {
  CLIENT_NAMES,
  type ClientDeps,
  listed,
  machine,
  restoreLine,
  SERVER_NAME,
  type ServerStart,
} from './mcp-clients.js'
import { inFolder, shellLine } from './shell-words.js'

/**
 * `avow-sandbox update`: replaces the server every client starts with the one this command carries,
 * and names each client that still starts another one. It changes no client's settings and reads no
 * agent's key. Nothing else updates the server, so what runs beside the key changes only here and
 * where a person sets a client up.
 */

/** What the command uses beyond its own logic, which a test replaces. */
export interface UpdateDeps {
  clients: ClientDeps
  cwd: string
  keep(o: { allowOlder: boolean }): Promise<KeptServer>
  print(line: string): void
}

const machineDeps = (): UpdateDeps => ({
  clients: machine,
  cwd: process.cwd(),
  keep: (o) => keepServer(o),
  print: (line) => console.log(line),
})

/** How to have a line start the kept server for the agent and tool sets it starts now. */
function moveWords(line: AvowLine, start: ServerStart): string {
  const { client, place, agent, args, env } = line
  const folder = folderOf(line)
  const sets = toolSetsOf(args)
  const tools = sets === null ? [] : ['--tools', sets.join(',')]
  const again = ['npx', 'avow-sandbox@latest']
  if (env.length === 0 && agent !== null && place.kind !== 'project') {
    if (client === 'claude-code' && folder !== null) {
      // The folder's own entry is put back pointing at the copy, so it keeps to that folder.
      const from = args.findIndex((a) => a === '--dir' || a === '--agent')
      const server = { command: start.command, args: [start.script, ...args.slice(from)] }
      const remove = shellLine(['claude', 'mcp', 'remove', '--scope', 'local', SERVER_NAME])
      return `run ${inFolder(folder, remove)} && ${restoreLine(SERVER_NAME, server, folder)}`
    }
    if (folder === null && agent.kind === 'home') {
      const name = agent.name === DEFAULT_AGENT ? [] : ['--name', agent.name]
      return `run ${shellLine([...again, 'init', ...name, ...tools, client])}`
    }
    // Cursor keeps a folder's agent in that folder's own file, which mcp add writes.
    const writesIt = client === 'cursor' ? folder !== null : folder === null
    if (writesIt && agent.kind === 'folder' && (folder === null || folder === agent.folder)) {
      return `run ${shellLine([...again, '--dir', agent.folder, 'mcp', 'add', client, ...tools])}`
    }
  }
  return `set its command to ${start.command} and its first argument to ${start.script} in ${place.file}`
}

/** What `avow-sandbox update` takes, read from its arguments, or why it can't run. */
export const readUpdateArgs = (
  argv: readonly string[],
): { allowOlder: boolean } | { error: string } =>
  argv.some((a) => a !== '--allow-older')
    ? {
        error: 'update takes nothing but --allow-older, which lets it go back to an older version.',
      }
    : { allowOlder: argv.length > 0 }

/** Runs the command and answers with its exit code. */
export async function updateCommand(
  argv: readonly string[],
  deps: UpdateDeps = machineDeps(),
): Promise<number> {
  const read = readUpdateArgs(argv)
  if ('error' in read) {
    deps.print(read.error)
    return 1
  }
  let kept: KeptServer
  try {
    kept = await deps.keep(read)
  } catch (error) {
    deps.print(notKeptWords(error))
    return 1
  }
  if (kept.did === 'kept') {
    deps.print(
      `Avow's server is at ${kept.version}, newer than the ${kept.other} this command carries, so nothing changed. Run npx avow-sandbox@latest update for the newest, or npx avow-sandbox@${kept.other} update --allow-older to go back.`,
    )
    return 1
  }
  deps.print(keptServerLine(kept) ?? `Avow's server is already at ${kept.version}.`)

  const { lines, unread } = avowLines(deps.clients, deps.cwd)
  const using = lines.filter((l) => l.startsCopy)
  for (const line of lines) {
    if (using.includes(line)) continue
    deps.print(
      `${whereOf(line)} still starts another copy of Avow's server, which this didn't change. To move it to this one, ${moveWords(line, kept.start)}`,
    )
  }
  for (const { client, file } of unread) {
    deps.print(
      `${CLIENT_NAMES[client]}'s settings at ${file} didn't read, so this can't say what it starts.`,
    )
  }
  if (using.length > 0 && kept.did !== 'same') {
    deps.print(
      `Restart ${listed([...new Set(using.map((l) => CLIENT_NAMES[l.client]))])} to use it.`,
    )
  }
  const others = otherProjectsLine(deps.clients)
  if (others !== null) deps.print(others)
  if (lines.length === 0 && unread.length === 0) {
    deps.print(
      'This found no client that starts it. Run npx avow-sandbox@latest init to give one an agent.',
    )
  }
  return 0
}

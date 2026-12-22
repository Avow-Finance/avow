import { DEFAULT_AGENT } from './agent-home.js'
import { clientAgents, toolSetsOf } from './client-agents.js'
import { type KeptServer, keepServer, keptServerLine, notKeptWords } from './lasting-server.js'
import {
  CLIENT_NAMES,
  type ClientDeps,
  listed,
  MCP_CLIENTS,
  type McpClient,
  machine,
  type ServerAgent,
} from './mcp-clients.js'
import { shellLine } from './shell-words.js'

/**
 * `avow-sandbox update`: replaces the server every client starts with the one this command carries,
 * and names each client that still starts another one. It changes no client's settings and reads no
 * agent's key. Nothing else updates the server, so what runs beside the key changes only here and
 * where a person sets a client up.
 */

/** What the command uses beyond its own logic, which a test replaces. */
export interface UpdateDeps {
  clients: ClientDeps
  keep(o: { allowOlder: boolean }): KeptServer
  print(line: string): void
}

const machineDeps: UpdateDeps = {
  clients: machine,
  keep: (o) => keepServer(o),
  print: (line) => console.log(line),
}

/** The line that gives a client the kept server, for the agent and tool sets it starts now. */
function moveLine(client: McpClient, agent: ServerAgent, args: readonly string[]): string {
  const sets = toolSetsOf(args)
  const tools = sets === null ? [] : ['--tools', sets.join(',')]
  return shellLine([
    'npx',
    'avow-sandbox@latest',
    ...(agent.kind === 'home'
      ? ['init', ...(agent.name === DEFAULT_AGENT ? [] : ['--name', agent.name]), ...tools, client]
      : ['--dir', agent.folder, 'mcp', 'add', client, ...tools]),
  ])
}

/** Runs the command and answers with its exit code. */
export function updateCommand(argv: readonly string[], deps: UpdateDeps = machineDeps): number {
  if (argv.some((a) => a !== '--allow-older')) {
    deps.print('update takes nothing but --allow-older, which lets it go back to an older version.')
    return 1
  }
  let kept: KeptServer
  try {
    kept = deps.keep({ allowOlder: argv.includes('--allow-older') })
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

  const using: string[] = []
  const lines: string[] = []
  const held = clientAgents(deps.clients)
  for (const client of MCP_CLIENTS) {
    const h = held[client]
    if (h.at !== 'agent') continue
    if (h.args[0] === kept.start.script) using.push(CLIENT_NAMES[client])
    // mcp add keeps a folder's agent in that project's file, so a folder in Cursor's global one was
    // put there by hand, and no line here would move it.
    else if (client !== 'cursor' || h.agent.kind === 'home') {
      lines.push(
        `${CLIENT_NAMES[client]} still starts another copy of Avow's server, which this didn't change. To move it to this one, run ${moveLine(client, h.agent, h.args)}`,
      )
    }
  }
  for (const line of lines) deps.print(line)
  if (using.length > 0 && kept.did !== 'same') {
    deps.print(`Restart ${listed(using)} to use it.`)
  } else if (using.length === 0 && lines.length === 0) {
    deps.print('No client starts it yet. Run npx avow-sandbox@latest init to give one an agent.')
  }
  return 0
}

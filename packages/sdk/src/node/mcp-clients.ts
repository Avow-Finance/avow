import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { childStdout } from './cli-output.js'

/** The MCP clients `avow-sandbox mcp add` sets up itself. Any other takes `mcp config`. */
export const MCP_CLIENTS = ['claude-code', 'claude-desktop', 'cursor', 'vscode', 'codex'] as const
export type McpClient = (typeof MCP_CLIENTS)[number]

export const isMcpClient = (name: string | undefined): name is McpClient =>
  (MCP_CLIENTS as readonly string[]).includes(name ?? '')

/** How a client starts the server: one stdio command against one agent's folder. */
export interface ServerLaunch {
  name: string
  command: string
  args: readonly string[]
}

/** What adding the server needs from the machine, which a test replaces. */
export interface ClientDeps {
  /**
   * Runs a client's own command and says whether it succeeded. Its output reaches the terminal
   * unless `quiet`, for a step whose failure is expected and says nothing the person needs.
   */
  run(command: string, args: readonly string[], quiet?: boolean): boolean
  read(file: string): string | null
  write(file: string, text: string): void
  backup(file: string): void
  home: string
  platform: NodeJS.Platform
  appData: string | undefined
}

export const machine: ClientDeps = {
  run(command, args, quiet = false) {
    const result = spawnSync(command, [...args], {
      // Under --json the client's own words go to standard error, beside every other line.
      stdio: quiet ? 'ignore' : ['inherit', childStdout(), 'inherit'],
      shell: process.platform === 'win32',
    })
    return !result.error && result.status === 0
  },
  read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
  write(file, text) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  },
  backup: (file) => copyFileSync(file, `${file}.bak`),
  home: homedir(),
  platform: process.platform,
  appData: process.env.APPDATA,
}

/** Where Claude Desktop keeps its MCP servers on this platform. */
export function claudeDesktopConfig(deps: Pick<ClientDeps, 'home' | 'platform' | 'appData'>) {
  if (deps.platform === 'darwin') {
    return join(deps.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  }
  if (deps.platform === 'win32') {
    return join(
      deps.appData ?? join(deps.home, 'AppData', 'Roaming'),
      'Claude',
      'claude_desktop_config.json',
    )
  }
  return join(deps.home, '.config', 'Claude', 'claude_desktop_config.json')
}

/**
 * The `mcpServers` block most MCP clients read, Cursor, Claude Desktop and Windsurf among them,
 * for a client `mcp add` doesn't set up itself.
 */
export function mcpServersJson(launch: ServerLaunch): string {
  const entry = { command: launch.command, args: [...launch.args] }
  return `${JSON.stringify({ mcpServers: { [launch.name]: entry } }, null, 2)}\n`
}

/**
 * Adds the server to a JSON file of `mcpServers`, keeping every other server there and a copy of
 * the file as it was. A file that isn't JSON is left alone, and the answer says so.
 */
function addToFile(file: string, launch: ServerLaunch, deps: ClientDeps): string | null {
  const before = deps.read(file)
  let config: { mcpServers?: Record<string, unknown> } = {}
  if (before !== null) {
    try {
      config = JSON.parse(before) as typeof config
    } catch {
      return `${file} isn't JSON, so it was left as it is. Add this to it yourself:\n\n${mcpServersJson(launch)}`
    }
    deps.backup(file)
  }
  config.mcpServers = {
    ...(config.mcpServers ?? {}),
    [launch.name]: { command: launch.command, args: [...launch.args] },
  }
  deps.write(file, `${JSON.stringify(config, null, 2)}\n`)
  return null
}

/** The sentence Start here has a newcomer say to their agent, word for word. */
export const WANT_EXAMPLE = 'I want 8 H100s for 24 hours by Friday, no more than $400.'

/**
 * What to ask the agent once the client has the server. A folder with an agent books, and says
 * so, since its answer differs from Start here's. A folder with none starts as Start here does,
 * with the want sentence, since `want` sets up a business with one link, and connecting is for a
 * developer whose business already exists.
 */
export function nextAfterAdd(hasAgent: boolean): string {
  return hasAgent
    ? 'ask it to book $200 of GPU compute. This folder already holds an Avow agent, so to start afresh as Start here does, run this command in a new empty folder instead'
    : `tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead`
}

/**
 * What `mcp add` says when it runs in the home folder, where the agent's key would sit in `.avow`
 * beside everything else the person keeps there, or null anywhere else.
 */
export function folderNote(dir: string, home: string): string | null {
  return resolve(dir) === resolve(home)
    ? "This is your home folder, so this agent's key goes in .avow here and the agent works here. Make a new empty folder for the agent and run this command there instead."
    : null
}

/**
 * What `mcp add` prints once it has tried, the client's answer and then the note on the folder,
 * which only an add that worked carries, since a failed one has set nothing up there.
 */
export function addedLines(added: Added, dir: string, home: string): string[] {
  const note = added.ok ? folderNote(dir, home) : null
  return note ? [added.message, note] : [added.message]
}

/** What adding the server told the person, and whether it worked. */
export interface Added {
  ok: boolean
  message: string
}

/**
 * Adds the server to one MCP client, against the agent's folder that `launch` names. A client
 * with a command of its own for this gets that command, and a client whose command fails gets the
 * exact line to run. `next` is what to ask the agent once the client has the server.
 */
export function addToClient(
  client: McpClient,
  launch: ServerLaunch,
  r: { dir: string; next: string },
  deps: ClientDeps = machine,
): Added {
  const fallback = (line: readonly string[]) =>
    `didn't take it. Run this in this folder yourself:\n\n  ${line.map((a) => JSON.stringify(a)).join(' ')}\n`
  switch (client) {
    case 'claude-code': {
      // An entry an earlier version added for this folder would stop the new one, so it goes
      // first. On a first add there's none, and the client's "No MCP server named" would read
      // as a failure, so this step runs with its output silenced.
      deps.run('claude', ['mcp', 'remove', launch.name], true)
      const line = ['claude', 'mcp', 'add', launch.name, '--', launch.command, ...launch.args]
      return deps.run(line[0] as string, line.slice(1))
        ? {
            ok: true,
            message: `Added. Start Claude Code in this folder by running claude, then ${r.next}.`,
          }
        : { ok: false, message: `Claude Code ${fallback(line)}` }
    }
    case 'codex': {
      deps.run('codex', ['mcp', 'remove', launch.name], true)
      const line = ['codex', 'mcp', 'add', launch.name, '--', launch.command, ...launch.args]
      return deps.run(line[0] as string, line.slice(1))
        ? { ok: true, message: `Added. Start Codex in this folder, then ${r.next}.` }
        : { ok: false, message: `Codex ${fallback(line)}` }
    }
    case 'vscode': {
      const spec = JSON.stringify({
        name: launch.name,
        type: 'stdio',
        command: launch.command,
        args: [...launch.args],
      })
      const line = ['code', '--add-mcp', spec]
      return deps.run(line[0] as string, line.slice(1))
        ? { ok: true, message: `Added to VS Code. Open Copilot Chat in agent mode and ${r.next}.` }
        : { ok: false, message: `VS Code ${fallback(line)}` }
    }
    case 'cursor': {
      // The project's own file, so the server reaches this folder's agent in this project only.
      const file = join(r.dir, '.cursor', 'mcp.json')
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : { ok: true, message: `Added to ${file}. Open this folder in Cursor and ${r.next}.` }
    }
    case 'claude-desktop': {
      const file = claudeDesktopConfig(deps)
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : { ok: true, message: `Added to ${file}. Restart Claude Desktop and ${r.next}.` }
    }
  }
}

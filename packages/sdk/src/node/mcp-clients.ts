import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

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
   * unless `quiet`, for a step whose failure is expected and says nothing the person needs. `cwd`
   * runs it in another folder, for a client whose command acts on the folder it runs in.
   */
  run(command: string, args: readonly string[], opts?: { quiet?: boolean; cwd?: string }): boolean
  read(file: string): string | null
  write(file: string, text: string): void
  backup(file: string): void
  isDir(path: string): boolean
  home: string
  platform: NodeJS.Platform
  appData: string | undefined
  /** Where Claude Code keeps its settings when the person moved them, from `CLAUDE_CONFIG_DIR`. */
  claudeConfigDir: string | undefined
}

export const machine: ClientDeps = {
  run(command, args, { quiet = false, cwd }: { quiet?: boolean; cwd?: string } = {}) {
    const result = spawnSync(command, [...args], {
      stdio: quiet ? 'ignore' : 'inherit',
      shell: process.platform === 'win32',
      cwd,
    })
    return !result.error && result.status === 0
  },
  read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
  write(file, text) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  },
  backup: (file) => copyFileSync(file, `${file}.bak`),
  isDir(path) {
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  },
  home: homedir(),
  platform: process.platform,
  appData: process.env.APPDATA,
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
}

/** The file where Claude Code keeps its user-scope servers and each folder's local-scope ones. */
export function claudeCodeConfig(deps: Pick<ClientDeps, 'home' | 'claudeConfigDir'>) {
  return join(deps.claudeConfigDir ?? deps.home, '.claude.json')
}

/**
 * The folders where Claude Code holds a local-scope entry named `name`, read from its settings
 * file. Claude Code reads a folder's local entry ahead of the user-scope one, so an entry an
 * earlier version of `mcp add` left in one of these folders would start that folder's agent
 * there in place of the one the person just added. A file that isn't there or isn't JSON names
 * none.
 */
export function claudeCodeLocalEntries(text: string | null, name: string): string[] {
  if (text === null) return []
  let config: unknown
  try {
    config = JSON.parse(text)
  } catch {
    return []
  }
  const projects = (config as { projects?: unknown } | null)?.projects
  if (typeof projects !== 'object' || projects === null) return []
  return Object.entries(projects as Record<string, unknown>)
    .filter(([, project]) => {
      const servers = (project as { mcpServers?: unknown } | null)?.mcpServers
      return typeof servers === 'object' && servers !== null && Object.hasOwn(servers, name)
    })
    .map(([folder]) => folder)
    .sort()
}

/**
 * What a client that keeps one server for every folder says once it holds this folder's agent:
 * which agent it now starts wherever it runs, and how to switch it to another.
 */
export function everywhereLine(client: string, dir: string, folders = true): string {
  const where = folders ? ', whichever folder you start it in' : ''
  return `${client} now uses the agent in ${dir}${where}. Running this command in another agent's folder switches ${client} to that agent.`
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
      // Claude Code reads a folder's local-scope entry ahead of the user-scope one, so every local
      // entry an earlier version added goes first, each removed by Claude Code's own command run
      // in its folder, and then any user-scope entry this one replaces. Each step that finds
      // nothing would read as a failure, so they run silenced.
      const listed = claudeCodeLocalEntries(deps.read(claudeCodeConfig(deps)), launch.name)
      const removed: string[] = []
      const kept: string[] = []
      for (const folder of listed) {
        if (!deps.isDir(folder)) continue
        const gone = deps.run('claude', ['mcp', 'remove', '--scope', 'local', launch.name], {
          quiet: true,
          cwd: folder,
        })
        ;(gone ? removed : kept).push(folder)
      }
      deps.run('claude', ['mcp', 'remove', '--scope', 'local', launch.name], { quiet: true })
      deps.run('claude', ['mcp', 'remove', '--scope', 'user', launch.name], { quiet: true })
      const line = [
        'claude',
        'mcp',
        'add',
        '--scope',
        'user',
        launch.name,
        '--',
        launch.command,
        ...launch.args,
      ]
      if (!deps.run(line[0] as string, line.slice(1))) {
        return { ok: false, message: `Claude Code ${fallback(line)}` }
      }
      const others = (folders: string[]) => folders.filter((f) => resolve(f) !== resolve(r.dir))
      const lines = [
        `Added. ${everywhereLine('Claude Code', r.dir)} Start Claude Code in any folder by running claude, then ${r.next}.`,
      ]
      if (others(removed).length > 0) {
        lines.push(
          `Claude Code also kept an older Avow entry for ${others(removed).join(', ')}, which it would have started there in place of this agent, so that entry is gone. Each of those agents keeps its key in its own .avow.`,
        )
      }
      for (const folder of kept) {
        lines.push(
          `Claude Code still keeps an older Avow entry for ${folder}, and starts that folder's agent there in place of this one. Run claude mcp remove --scope local ${launch.name} in that folder to use this agent there too.`,
        )
      }
      return { ok: true, message: lines.join('\n\n') }
    }
    case 'codex': {
      // Codex keeps one list of servers for every folder, so this replaces the entry any agent's
      // folder added before.
      deps.run('codex', ['mcp', 'remove', launch.name], { quiet: true })
      const line = ['codex', 'mcp', 'add', launch.name, '--', launch.command, ...launch.args]
      return deps.run(line[0] as string, line.slice(1))
        ? {
            ok: true,
            message: `Added. ${everywhereLine('Codex', r.dir)} Start Codex in any folder, then ${r.next}.`,
          }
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
        ? {
            ok: true,
            message: `Added to VS Code. ${everywhereLine('VS Code', r.dir, false)} Open Copilot Chat in agent mode and ${r.next}.`,
          }
        : { ok: false, message: `VS Code ${fallback(line)}` }
    }
    case 'cursor': {
      // The project's own file, so the server reaches this folder's agent in this project only.
      // Cursor opens one project at a time, and the person opens the agent's folder to work with
      // it, so a second agent's folder keeps its own agent there with nothing to switch.
      const file = join(r.dir, '.cursor', 'mcp.json')
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : {
            ok: true,
            message: `Added to ${file}. Cursor reads it in this folder only, so open this folder in Cursor and ${r.next}.`,
          }
    }
    case 'claude-desktop': {
      const file = claudeDesktopConfig(deps)
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : {
            ok: true,
            message: `Added to ${file}. ${everywhereLine('Claude Desktop', r.dir, false)} Restart Claude Desktop and ${r.next}.`,
          }
    }
  }
}

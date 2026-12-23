import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  codexHome,
  envOf,
  installedClients,
  tomlStrings,
  vscodeUserConfig,
} from './client-agents.js'
import { lastingPaths } from './lasting-server.js'
import {
  CLIENT_NAMES,
  type ClientDeps,
  claudeCodeConfig,
  claudeDesktopConfig,
  cursorGlobalConfig,
  cursorProjectConfig,
  type McpClient,
  SERVER_NAME,
  type ServerAgent,
  serverAgentOf,
} from './mcp-clients.js'

/**
 * Every line this machine's clients keep that starts Avow's server, whatever its name and whoever
 * wrote it, so `update` and `remove` speak for all of them. The clients' own settings are the one
 * record of that.
 */

/** Where a client keeps a line: the file, and the way a command here can take the line out. */
export type LinePlace =
  | { kind: 'claude-code'; file: string; folder: string | null }
  | { kind: 'codex'; file: string }
  | { kind: 'json'; file: string; key: 'mcpServers' | 'servers'; folder: string | null }
  /** A project's file that no command here writes, often shared with others through git. */
  | { kind: 'project'; file: string; folder: string }

/** A line some client keeps that starts Avow's server. */
export interface AvowLine {
  client: McpClient
  place: LinePlace
  /** The name the client keeps it under. */
  name: string
  /** The agent it names, or null where it names none this command knows. */
  agent: ServerAgent | null
  command: string
  args: readonly string[]
  /** The names of the environment variables it sets, which no command here ever sets. */
  env: readonly string[]
  /** Whether it starts the kept copy, or may, and not another copy of Avow's server. */
  startsCopy: boolean
  /**
   * `plain` is the shape the commands here write, `own_way` is one a person wrote that starts the
   * kept copy, and `unsure` is one that may start it, which only its person can say.
   */
  shape: 'plain' | 'own_way' | 'unsure'
}

/** A path to the kept copy, or to the script that starts it, anywhere in a word. */
const COPY = /[\\/]\.avow-server[\\/](?:node[\\/]mcp\.js|find-node)/

/** A word that ends in the name of one of the copy's two files, wherever it says they are. */
const COPY_FILE = /(?:^|[\\/])(?:mcp\.js|find-node)$/

/** Whether some text names the kept copy's folder, on a disk that may not tell cases apart. */
const namesCopy = (text: string) => text.toLowerCase().includes('.avow-server')

/** Whether some text speaks of Avow's server, for a file that didn't read as settings. */
const speaksOfAvow = (text: string) => text.includes(SERVER_NAME) || namesCopy(text)

/**
 * How an entry's words reach the kept copy, once its paths are read from the folder it runs in and
 * every link is followed. `maybe` is an entry that names the copy's folder some other way, or one of
 * its files from a folder only the client works out.
 */
function reachOf(
  words: readonly string[],
  cwd: string | null,
  folder: string | null,
  text: string,
  deps: ClientDeps,
): 'copy' | 'maybe' | null {
  if (words.some((word) => COPY.test(word))) return 'copy'
  const { script, finder } = lastingPaths(deps.home)
  const copies = [script, finder].flatMap((file) => deps.real(file) ?? [])
  const full = (path: string) => path.replace(/^~(?=[\\/])/, () => deps.home)
  // A folder's own entry runs from that folder, unless it names another.
  const from = isAbsolute(full(cwd ?? '')) ? full(cwd ?? '') : join(folder ?? '', cwd ?? '')
  const leads = (word: string) => {
    const path = isAbsolute(full(word)) ? full(word) : join(from, word)
    const real = isAbsolute(path) ? deps.real(path) : null
    return real !== null && copies.includes(real)
  }
  if (words.some(leads)) return 'copy'
  if (namesCopy(text)) return 'maybe'
  const open = (path: string) => /[$%]/.test(path)
  const unknown = cwd !== null && (open(from) || !isAbsolute(from))
  return words.some((w) => COPY_FILE.test(w) && (open(w) || (unknown && !isAbsolute(w))))
    ? 'maybe'
    : null
}

function lineOf(
  client: McpClient,
  place: LinePlace,
  name: string,
  value: {
    command?: unknown
    args?: unknown
    cwd?: unknown
    env: readonly string[]
    /** The whole entry as its file has it. */
    text: string
  },
  deps: ClientDeps,
): AvowLine | null {
  const command = typeof value.command === 'string' ? value.command : ''
  const args = Array.isArray(value.args) ? value.args.filter((a) => typeof a === 'string') : []
  const agent = name === SERVER_NAME ? serverAgentOf(args) : null
  const cwd = typeof value.cwd === 'string' ? value.cwd : null
  const reach = reachOf([command, ...args], cwd, folderOf({ place }), value.text, deps)
  if (agent === null && reach === null) return null
  const ends = (word: string | undefined) =>
    word !== undefined && COPY.test(word) && !/\s-/.test(word)
  const plain = agent !== null || (ends(args[0]) && !/[\\/](?:ba|z|da)?sh$/.test(command))
  const shape = plain ? 'plain' : reach === 'copy' ? 'own_way' : 'unsure'
  const startsCopy = reach !== null
  return { client, place, name, agent, command, args, env: value.env, startsCopy, shape }
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A file's text, null for none, or `unread` where it can't be opened. */
function textOf(file: string, deps: ClientDeps): { text: string | null } | 'unread' {
  try {
    return { text: deps.read(file) }
  } catch {
    return 'unread'
  }
}

/** The lines in a list of servers a JSON file keeps. */
function fromServers(
  client: McpClient,
  place: LinePlace,
  servers: unknown,
  deps: ClientDeps,
): AvowLine[] {
  if (!isPlain(servers)) return []
  return Object.entries(servers).flatMap(([name, entry]) => {
    if (!isPlain(entry)) return []
    const read = { ...entry, env: envOf(entry), text: JSON.stringify(entry) }
    const line = lineOf(client, place, name, read, deps)
    return line === null ? [] : [line]
  })
}

const HEADER = /^[ \t]*\[mcp_servers\.(?:"([^"\n]+)"|'([^'\n]+)'|([\w-]+))\][ \t]*(?:#.*)?$/gm

/** The folders Codex's settings say the person trusts, the only ones whose own settings it reads. */
function codexProjects(text: string): string[] {
  const tables = text.matchAll(/^[ \t]*\[projects\.(?:("(?:[^"\\\n]|\\.)+")|'([^'\n]+)')\]/gm)
  return [...tables].flatMap(([, basic, literal]) => {
    try {
      return [literal ?? (JSON.parse(basic ?? '') as string)]
    } catch {
      return []
    }
  })
}

/** The lines in Codex's settings, and whether they hold Avow's server in a form this can't read. */
function fromCodex(
  text: string,
  place: LinePlace,
  deps: ClientDeps,
): { lines: AvowLine[]; unread: boolean } {
  const lines: AvowLine[] = []
  let rest = text
  for (const header of text.matchAll(HEADER)) {
    const name = header[1] ?? header[2] ?? header[3] ?? ''
    const from = header.index + header[0].length
    const next = text.slice(from).search(/^[ \t]*\[/m)
    const body = text.slice(from, next < 0 ? undefined : from + next)
    const at = /^[ \t]*args[ \t]*=[ \t]*\[/m.exec(body)
    const args = at === null ? [] : tomlStrings(body.slice(at.index + at[0].length))
    const command = /^[ \t]*command[ \t]*=[ \t]*(["'])(.*?)\1/m.exec(body)?.[2] ?? ''
    const cwd = /^[ \t]*cwd[ \t]*=[ \t]*(["'])(.*?)\1/m.exec(body)?.[2]
    if (args === null) continue
    const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // The variables are in the table or in one of its own, and which they are isn't read.
    const setsEnv =
      /^[ \t]*env[ \t]*=/m.test(body) ||
      new RegExp(`^[ \\t]*\\[mcp_servers\\.["']?${quoted}["']?\\.env\\]`, 'm').test(text)
    const env = setsEnv ? ['env'] : []
    const line = lineOf('codex', place, name, { command, args, cwd, env, text: body }, deps)
    if (line !== null) lines.push(line)
    // What's read is done with, so only a form nothing here reads is left to speak of Avow.
    rest = rest.replace(header[0] + body, '')
  }
  return {
    lines,
    unread: speaksOfAvow(rest.replaceAll(/^[ \t]*\[mcp_servers\..*\.env\].*$/gm, '')),
  }
}

/** What `avowLines` found. */
export interface FoundLines {
  lines: AvowLine[]
  /** Each client with an entry under Avow's name that starts something else. */
  others: { client: McpClient; file: string }[]
  /** Each file that may hold a line and didn't read. */
  unread: { client: McpClient; file: string }[]
}

/**
 * Every line that starts Avow's server, as far as they can be found: each client's own for every
 * folder, VS Code's for each profile, Claude Code's for one folder, and those in the project files
 * of `cwd`, of each folder another line names, and of each folder Claude Code or Codex keeps a
 * record of. Cursor and VS Code keep no list of their projects here, so one of those can hold a line
 * this doesn't find, which `otherProjectsLine` says. A file that doesn't read is named only where it
 * speaks of Avow, or can't be opened at all.
 */
export function avowLines(deps: ClientDeps, cwd: string): FoundLines {
  const lines: AvowLine[] = []
  const unread: FoundLines['unread'] = []
  const others: FoundLines['others'] = []
  const json = (
    client: McpClient,
    file: string,
    read: (config: Record<string, unknown>) => AvowLine[],
  ) => {
    const got = textOf(file, deps)
    if (got === 'unread') return void unread.push({ client, file })
    if (got.text === null) return
    let config: unknown
    try {
      config = JSON.parse(got.text)
    } catch {
      config = null
    }
    if (isPlain(config)) lines.push(...read(config))
    else if (speaksOfAvow(got.text)) unread.push({ client, file })
  }
  const inServers = (client: McpClient, place: LinePlace, held: unknown): AvowLine[] => {
    const found = fromServers(client, place, held, deps)
    const named = isPlain(held) && Object.hasOwn(held, SERVER_NAME)
    if (named && !found.some((l) => l.name === SERVER_NAME)) {
      others.push({ client, file: place.file })
    }
    return found
  }
  const servers = (
    client: McpClient,
    file: string,
    key: 'mcpServers' | 'servers',
    place: LinePlace = { kind: 'json', file, key, folder: null },
  ) => json(client, file, (config) => inServers(client, place, config[key]))

  /** The folders a client's own settings say it has worked in. */
  const opened: string[] = []
  const claude = claudeCodeConfig(deps)
  json('claude-code', claude, (config) => {
    const at = (folder: string | null, holder: unknown) =>
      inServers(
        'claude-code',
        { kind: 'claude-code', file: claude, folder },
        isPlain(holder) ? holder.mcpServers : undefined,
      )
    const projects = isPlain(config.projects) ? Object.entries(config.projects) : []
    opened.push(...projects.map(([folder]) => folder))
    return [...at(null, config), ...projects.flatMap(([folder, held]) => at(folder, held))]
  })
  servers('claude-desktop', claudeDesktopConfig(deps), 'mcpServers')
  servers('cursor', cursorGlobalConfig(deps), 'mcpServers')
  servers('vscode', vscodeUserConfig(deps), 'servers')
  const profiles = join(dirname(vscodeUserConfig(deps)), 'profiles')
  for (const profile of deps.list(profiles)) {
    servers('vscode', join(profiles, profile, 'mcp.json'), 'servers')
  }
  const toml = (file: string, place: LinePlace): string => {
    const got = textOf(file, deps)
    if (got === 'unread') unread.push({ client: 'codex', file })
    if (got === 'unread' || got.text === null) return ''
    const found = fromCodex(got.text, place, deps)
    lines.push(...found.lines)
    if (found.unread) unread.push({ client: 'codex', file })
    return got.text
  }
  const codex = join(codexHome(deps), 'config.toml')
  opened.push(...codexProjects(toml(codex, { kind: 'codex', file: codex })))

  const projects = new Set([
    resolve(cwd),
    ...opened.map((folder) => resolve(folder)),
    ...lines.flatMap((l) => {
      const folder = folderOf(l)
      return [
        ...(folder === null ? [] : [folder]),
        ...(l.agent?.kind === 'folder' ? [l.agent.folder] : []),
      ]
    }),
  ])
  for (const folder of projects) {
    // The home folder's own file is the one Cursor reads for every project.
    if (folder !== resolve(deps.home)) {
      const file = cursorProjectConfig(folder)
      servers('cursor', file, 'mcpServers', { kind: 'json', file, key: 'mcpServers', folder })
    }
    const own = join(folder, '.mcp.json')
    servers('claude-code', own, 'mcpServers', { kind: 'project', file: own, folder })
    const code = join(folder, '.vscode', 'mcp.json')
    servers('vscode', code, 'servers', { kind: 'project', file: code, folder })
    const config = join(folder, '.codex', 'config.toml')
    if (config !== codex) toml(config, { kind: 'project', file: config, folder })
  }
  return { lines, others, unread }
}

/** The folder a line is kept for, or null where it's for every folder. */
export const folderOf = ({ place }: Pick<AvowLine, 'place'>): string | null =>
  place.kind === 'codex' ? null : place.folder

/** A line's client as a sentence names it, with its folder where it's for one. */
export function whereOf(line: AvowLine): string {
  const folder = folderOf(line)
  return `${CLIENT_NAMES[line.client]}${folder === null ? '' : ` in ${folder}`}`
}

/** What a command says about the projects it can't find, or null where neither client is here. */
export function otherProjectsLine(deps: ClientDeps): string | null {
  const here = installedClients(deps)
  const cursor = here.includes('cursor')
  // VS Code is often installed with no `code` on the PATH.
  const code = here.includes('vscode') || deps.isDir(dirname(vscodeUserConfig(deps)))
  if (!cursor && !code) return null
  const [who, files] =
    cursor && code
      ? ["Cursor and VS Code don't list their", '.cursor/mcp.json or .vscode/mcp.json']
      : cursor
        ? ["Cursor doesn't list its", '.cursor/mcp.json']
        : ["VS Code doesn't list its", '.vscode/mcp.json']
  return `${who} projects, so this can't see one whose own ${files} starts Avow. Run this in that project too.`
}

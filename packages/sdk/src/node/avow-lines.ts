import { join, resolve } from 'node:path'
import {
  codexHome,
  envOf,
  installedClients,
  tomlStrings,
  vscodeUserConfig,
} from './client-agents.js'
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
  /** Whether it starts the kept copy, and not another copy of Avow's server. */
  startsCopy: boolean
  /** Whether it's in the shape the commands here write, and not one a person made. */
  plain: boolean
}

/** A path to the kept copy, or to the script that starts it, anywhere in a word. */
const COPY = /[\\/]\.avow-server[\\/](?:node[\\/]mcp\.js|find-node)/

/** Whether some text speaks of Avow's server, for a file that didn't read as settings. */
const speaksOfAvow = (text: string) => text.includes(SERVER_NAME) || text.includes('.avow-server')

function lineOf(
  client: McpClient,
  place: LinePlace,
  name: string,
  value: { command?: unknown; args?: unknown; env: readonly string[] },
): AvowLine | null {
  const command = typeof value.command === 'string' ? value.command : ''
  const args = Array.isArray(value.args) ? value.args.filter((a) => typeof a === 'string') : []
  const agent = name === SERVER_NAME ? serverAgentOf(args) : null
  const startsCopy = [command, ...args].some((word) => COPY.test(word))
  if (agent === null && !startsCopy) return null
  const ends = (word: string | undefined) =>
    word !== undefined && COPY.test(word) && !/\s-/.test(word)
  const plain = agent !== null || (ends(args[0]) && !/[\\/](?:ba|z|da)?sh$/.test(command))
  return { client, place, name, agent, command, args, env: value.env, startsCopy, plain }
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
function fromServers(client: McpClient, place: LinePlace, servers: unknown): AvowLine[] {
  if (!isPlain(servers)) return []
  return Object.entries(servers).flatMap(([name, entry]) => {
    if (!isPlain(entry)) return []
    const line = lineOf(client, place, name, { ...entry, env: envOf(entry) })
    return line === null ? [] : [line]
  })
}

const HEADER = /^[ \t]*\[mcp_servers\.(?:"([^"\n]+)"|'([^'\n]+)'|([\w-]+))\][ \t]*(?:#.*)?$/gm

/** The lines in Codex's settings, and whether they hold Avow's server in a form this can't read. */
function fromCodex(text: string, file: string): { lines: AvowLine[]; unread: boolean } {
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
    if (args === null) continue
    const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // The variables are in the table or in one of its own, and which they are isn't read.
    const setsEnv =
      /^[ \t]*env[ \t]*=/m.test(body) ||
      new RegExp(`^[ \\t]*\\[mcp_servers\\.["']?${quoted}["']?\\.env\\]`, 'm').test(text)
    const env = setsEnv ? ['env'] : []
    const line = lineOf('codex', { kind: 'codex', file }, name, { command, args, env })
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
 * folder, Claude Code's for one folder, and those in the project files of `cwd` and of each folder
 * another line names. No client lists the projects Cursor has opened, so one of those can hold a
 * line this doesn't find. A file that doesn't read is named only where it speaks of Avow, or can't
 * be opened at all.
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
    const found = fromServers(client, place, held)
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

  const claude = claudeCodeConfig(deps)
  json('claude-code', claude, (config) => {
    const at = (folder: string | null, holder: unknown) =>
      inServers(
        'claude-code',
        { kind: 'claude-code', file: claude, folder },
        isPlain(holder) ? holder.mcpServers : undefined,
      )
    const projects = isPlain(config.projects) ? Object.entries(config.projects) : []
    return [...at(null, config), ...projects.flatMap(([folder, held]) => at(folder, held))]
  })
  servers('claude-desktop', claudeDesktopConfig(deps), 'mcpServers')
  servers('cursor', cursorGlobalConfig(deps), 'mcpServers')
  servers('vscode', vscodeUserConfig(deps), 'servers')
  const codex = join(codexHome(deps), 'config.toml')
  const toml = textOf(codex, deps)
  if (toml === 'unread') unread.push({ client: 'codex', file: codex })
  else if (toml.text !== null) {
    const found = fromCodex(toml.text, codex)
    lines.push(...found.lines)
    if (found.unread) unread.push({ client: 'codex', file: codex })
  }

  const projects = new Set([
    resolve(cwd),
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
  }
  return { lines, others, unread }
}

/** The folder a line is kept for, or null where it's for every folder. */
export const folderOf = ({ place }: AvowLine): string | null =>
  place.kind === 'codex' ? null : place.folder

/** A line's client as a sentence names it, with its folder where it's for one. */
export function whereOf(line: AvowLine): string {
  const folder = folderOf(line)
  return `${CLIENT_NAMES[line.client]}${folder === null ? '' : ` in ${folder}`}`
}

/** What a command says about the Cursor projects it can't find, or null where Cursor isn't here. */
export const otherProjectsLine = (deps: ClientDeps): string | null =>
  installedClients(deps).includes('cursor')
    ? "Cursor doesn't list its projects, so this can't see one whose own .cursor/mcp.json starts Avow. Run this in that project too."
    : null

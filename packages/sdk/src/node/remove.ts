import { homedir } from 'node:os'
import { join } from 'node:path'
import { SANDBOX_DIR } from './agent-home.js'
import { type AvowLine, avowLines, otherProjectsLine, vscodeUserConfig } from './client-agents.js'
import { lastingPaths, removeServer } from './lasting-server.js'
import {
  CLIENT_NAMES,
  type ClientDeps,
  claudeDesktopConfig,
  cursorGlobalConfig,
  cursorProjectConfig,
  listed,
  machine,
  SERVER_NAME,
} from './mcp-clients.js'

/**
 * `avow-sandbox remove`: takes Avow's lines out of the MCP clients and deletes the server they
 * started. It never deletes an agent or its key, since a deleted key can't be brought back, and it
 * says where they are and what deleting them would do.
 */

/** What the command uses beyond its own logic, which a test replaces. */
export interface RemoveDeps {
  clients: ClientDeps
  cwd: string
  home: string
  removeServer(): Promise<boolean>
  print(line: string): void
}

const machineDeps = (): RemoveDeps => ({
  clients: machine,
  cwd: process.cwd(),
  home: homedir(),
  removeServer: () => removeServer(),
  print: (line) => console.log(line),
})

/** Takes the server's entry out of a JSON file `avowLines` read, keeping a copy of the file. */
function takeOut(file: string, key: string, deps: ClientDeps): boolean {
  const config = JSON.parse(deps.read(file) ?? '{}') as Record<string, Record<string, unknown>>
  const { [SERVER_NAME]: _gone, ...others } = config[key] ?? {}
  deps.backup(file)
  deps.write(file, `${JSON.stringify({ ...config, [key]: others }, null, 2)}\n`)
  return true
}

/** Takes one line out of its client, by the client's own command where it has one. */
function removeLine({ client, folder }: AvowLine, deps: ClientDeps): boolean {
  switch (client) {
    case 'claude-code': {
      const scope = folder === null ? 'user' : 'local'
      const args = ['mcp', 'remove', '--scope', scope, SERVER_NAME]
      return deps.run('claude', args, { quiet: true, ...(folder === null ? {} : { cwd: folder }) })
    }
    case 'codex':
      return deps.run('codex', ['mcp', 'remove', SERVER_NAME], { quiet: true })
    case 'cursor':
      return takeOut(
        folder === null ? cursorGlobalConfig(deps) : cursorProjectConfig(folder),
        'mcpServers',
        deps,
      )
    case 'claude-desktop':
      return takeOut(claudeDesktopConfig(deps), 'mcpServers', deps)
    case 'vscode':
      return takeOut(vscodeUserConfig(deps), 'servers', deps)
  }
}

/** Runs the command and answers with its exit code. */
export async function removeCommand(
  argv: readonly string[],
  deps: RemoveDeps = machineDeps(),
): Promise<number> {
  if (argv.length > 0) {
    deps.print('remove takes nothing after it.')
    return 1
  }
  const { lines, unread } = avowLines(deps.clients, deps.cwd)
  const gone: AvowLine[] = []
  const left: string[] = []
  for (const line of lines) {
    // Claude Code keeps entries for folders that no longer exist, which start nothing.
    if (line.client === 'claude-code' && line.folder !== null && !deps.clients.isDir(line.folder)) {
      continue
    }
    const where = `${CLIENT_NAMES[line.client]}${line.folder === null ? '' : ` in ${line.folder}`}`
    if (line.env.length > 0) {
      left.push(
        `${where} has an ${SERVER_NAME} entry that sets environment variables, which can hold something you need, so it was left as it is.`,
      )
    } else if (removeLine(line, deps.clients)) gone.push(line)
    else left.push(`${where} wouldn't remove its ${SERVER_NAME} entry.`)
  }
  for (const { client, file } of unread) {
    left.push(
      `${CLIENT_NAMES[client]}'s settings at ${file} didn't read, so this can't say if they hold an ${SERVER_NAME} entry.`,
    )
  }
  if (gone.length > 0) {
    const names = [...new Set(gone.map((l) => CLIENT_NAMES[l.client]))]
    deps.print(
      `Removed Avow from ${listed(names)}. Restart ${names.length === 1 ? 'it' : 'them'} to finish.`,
    )
  }
  for (const line of left) deps.print(line)
  const others = otherProjectsLine(deps.clients)
  if (others !== null) deps.print(others)

  const { dir } = lastingPaths(deps.home)
  if (left.length > 0) {
    deps.print(
      `The server in ${dir} stays while a client may still start it. Remove what's named above yourself, then run this again.`,
    )
    return 1
  }
  try {
    deps.print(
      (await deps.removeServer())
        ? `Deleted Avow's server in ${dir}.`
        : `There was no server of Avow's in ${dir}.`,
    )
  } catch (error) {
    deps.print(
      `Avow's server in ${dir} couldn't be deleted. ${error instanceof Error ? error.message : String(error)}`,
    )
    return 1
  }
  deps.print(
    `Your agents keep their keys, in ${join(deps.home, SANDBOX_DIR)} and in the ${SANDBOX_DIR} of any folder you set one up in. Deleting either deletes those keys for good, and nothing brings a key back. An agent's authority ends only when your administrator revokes it in the console.`,
  )
  return 0
}

import { homedir } from 'node:os'
import { join } from 'node:path'
import { SANDBOX_DIR } from './agent-home.js'
import { type AvowLine, avowLines, otherProjectsLine, whereOf } from './avow-lines.js'
import { lastingPaths, removeServer } from './lasting-server.js'
import { CLIENT_NAMES, type ClientDeps, listed, machine, SERVER_NAME } from './mcp-clients.js'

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

/** Why a line stays for the person to take out, or null where this can. */
function whyLeft(line: AvowLine): string | null {
  const it = `${whereOf(line)} has an entry named ${line.name} in ${line.place.file}`
  if (line.place.kind === 'project') {
    return `${it}, a project's file that others may share, so it was left as it is.`
  }
  if (line.env.length > 0) {
    return `${it} that sets environment variables, which can hold something you need, so it was left as it is.`
  }
  switch (line.shape) {
    case 'plain':
      return null
    case 'own_way':
      return `${it} that someone wrote to start Avow's server their own way, so it was left as it is.`
    case 'unsure':
      return `${it} that may start Avow's server, which this can't tell for sure, so it was left as it is.`
  }
}

/**
 * Takes one line out, by the client's own command where it has one, or says why it couldn't. A file
 * is copied only before its first change, and `copied` holds those that were, so a second line in
 * it leaves the copy as the person had it.
 */
function takeOut(
  { place, name, client }: AvowLine,
  deps: ClientDeps,
  copied: Set<string>,
): string | null {
  const byCommand = (command: string, args: string[], cwd?: string) =>
    deps.run(command, args, { quiet: true, ...(cwd === undefined ? {} : { cwd }) })
      ? null
      : `${command} ${args.join(' ')} failed`
  switch (place.kind) {
    case 'claude-code':
      return place.folder === null
        ? byCommand('claude', ['mcp', 'remove', '--scope', 'user', name])
        : byCommand('claude', ['mcp', 'remove', '--scope', 'local', name], place.folder)
    case 'codex':
      return byCommand('codex', ['mcp', 'remove', name])
    case 'json':
      try {
        const config = JSON.parse(deps.read(place.file) ?? '{}')
        const { [name]: _gone, ...others } = config[place.key] ?? {}
        if (!copied.has(place.file)) deps.backup(place.file)
        copied.add(place.file)
        deps.write(place.file, `${JSON.stringify({ ...config, [place.key]: others }, null, 2)}\n`)
        return null
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
          ? `${place.file} can't be written`
          : `${place.file} couldn't be changed, ${error instanceof Error ? error.message : error}`
      }
    case 'project':
      return `${CLIENT_NAMES[client]} shares ${place.file}`
  }
}

/** What `avow-sandbox remove` takes, which is nothing: why it can't run, or null when it can. */
export const readRemoveArgs = (argv: readonly string[]): { error: string } | null =>
  argv.length > 0 ? { error: 'remove takes nothing after it.' } : null

/** Runs the command and answers with its exit code. */
export async function removeCommand(
  argv: readonly string[],
  deps: RemoveDeps = machineDeps(),
): Promise<number> {
  const read = readRemoveArgs(argv)
  if (read !== null) {
    deps.print(read.error)
    return 1
  }
  const { lines, others, unread } = avowLines(deps.clients, deps.cwd)
  const gone: AvowLine[] = []
  const left: string[] = []
  const copied = new Set<string>()
  for (const line of lines) {
    // Claude Code keeps entries for folders that no longer exist, which start nothing.
    const { place } = line
    if (
      place.kind === 'claude-code' &&
      place.folder !== null &&
      !deps.clients.isDir(place.folder)
    ) {
      continue
    }
    const why = whyLeft(line)
    if (why !== null) {
      left.push(why)
      continue
    }
    const failed = takeOut(line, deps.clients, copied)
    if (failed === null) gone.push(line)
    else {
      left.push(`${whereOf(line)} still has its entry named ${line.name}, since ${failed}.`)
    }
  }
  for (const { client, file } of unread) {
    left.push(
      `${CLIENT_NAMES[client]}'s settings at ${file} didn't read, so this can't say if they start Avow's server.`,
    )
  }
  if (gone.length > 0) {
    const names = [...new Set(gone.map((l) => CLIENT_NAMES[l.client]))]
    deps.print(
      `Removed Avow from ${listed(names)}. Restart ${names.length === 1 ? 'it' : 'them'} to finish.`,
    )
  }
  for (const line of left) deps.print(line)
  for (const { client, file } of others) {
    deps.print(
      `${CLIENT_NAMES[client]} keeps an entry named ${SERVER_NAME} in ${file} that starts something else, so it was left as it is.`,
    )
  }
  const unseen = otherProjectsLine(deps.clients)
  if (unseen !== null) deps.print(unseen)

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
  deps.print(`If you pasted Avow's block into another client, take it out there too.`)
  deps.print(
    `Your agents keep their keys, in ${join(deps.home, SANDBOX_DIR)} and in the ${SANDBOX_DIR} of any folder you set one up in. Deleting either deletes those keys for good, and nothing brings a key back. An agent's authority ends only when your administrator revokes it in the console.`,
  )
  return 0
}

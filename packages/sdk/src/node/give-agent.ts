import { join } from 'node:path'
import {
  type AgentPlace,
  agentWords,
  folderAgent,
  homeAgent,
  isAgentFolder,
  SANDBOX_DIR,
} from './agent-home.js'
import {
  type ClientAgent,
  clientAgents,
  codexHome,
  toolSetsOf,
  vscodeUserConfig,
} from './client-agents.js'
import {
  type Added,
  addToClient,
  CLIENT_NAMES,
  type ClientDeps,
  claudeCodeConfig,
  claudeCodeEntries,
  isAvowServer,
  type McpClient,
  machine,
  mcpServersJson,
  ownEntryWords,
  replacedAgentWords,
  SERVER_NAME,
  type ServerLaunch,
  serverAgentOf,
} from './mcp-clients.js'
import type { ToolSet } from './tool-sets.js'

/**
 * Which agent a client goes on with when nobody names one, and what a person hears when the agent
 * a client starts gives way to another. A client's own settings say which agent it starts, so
 * nothing here switches one without saying so.
 */

/** What a client starts under Avow's name in every folder. A file that never names it starts none. */
function heldBy(client: McpClient, deps: ClientDeps): ClientAgent {
  const held = clientAgents(deps)[client]
  if (held.at !== 'unread') return held
  try {
    return deps.read(held.file)?.includes(SERVER_NAME) ? held : { at: 'none' }
  } catch {
    return held
  }
}

/**
 * The lines Claude Code keeps for single folders that a command here could write, as `mcp add` once
 * wrote them. A line whose folder is gone starts nothing, and one that sets variables is its
 * person's own.
 */
function claudeCodeFolderLines(deps: ClientDeps): (readonly string[])[] {
  return claudeCodeEntries(deps.read(claudeCodeConfig(deps)) ?? '{}', SERVER_NAME).local.flatMap(
    ({ folder, entry }) =>
      isAvowServer(entry) && Object.keys(entry.server.env).length === 0 && deps.isDir(folder)
        ? [entry.server.args]
        : [],
  )
}

/**
 * The agent `init` gives a client when nobody names one: the one the client starts now, with the
 * tool sets its line names, or null when it starts none. It's an `error`, before anything is
 * changed, where which agent that is can't be told, or where its folder is gone.
 */
export function agentToKeep(
  client: McpClient,
  deps: { home: string; clients: ClientDeps },
): { place: AgentPlace; toolSets: ToolSet[] | null; says: string } | { error: string } | null {
  const who = CLIENT_NAMES[client]
  const nameOne = `npx avow-sandbox agent list shows your agents. Name the one to use with npx avow-sandbox@latest init --name <name> ${client}.`
  const held = heldBy(client, deps.clients)
  if (held.at === 'unread') {
    return {
      error: `${who}'s settings at ${held.file} didn't read, so this can't say which agent it starts, and nothing changed. To add an agent by hand, run npx avow-sandbox@latest init --name <name> ${client}, which leaves those settings as they are and prints the entry to add. npx avow-sandbox agent list shows your agents.`,
    }
  }
  if (held.at === 'other') {
    return {
      error: `${who} keeps a server named ${SERVER_NAME} that doesn't start an Avow agent this command knows, so nothing changed. Remove that entry yourself and run this command again.`,
    }
  }
  const lines =
    held.at === 'agent'
      ? [held.args]
      : client === 'claude-code'
        ? claudeCodeFolderLines(deps.clients)
        : []
  const agents = new Map(
    lines.flatMap((args) => {
      const agent = serverAgentOf(args)
      return agent === null ? [] : [[JSON.stringify(agent), { agent, args }] as const]
    }),
  )
  const [first] = agents.values()
  if (first === undefined) return null
  if (agents.size > 1) {
    return {
      error: `${who} starts a different agent in each of ${agents.size} folders, so this can't say which one to give it everywhere, and nothing changed. ${nameOne}`,
    }
  }
  const { agent, args } = first
  if (agent.kind === 'folder' && !deps.clients.isDir(agent.folder)) {
    return {
      error: `${who} starts the agent in ${agent.folder}, and that folder isn't there now, so nothing changed. Put it back if you moved it, with its ${SANDBOX_DIR}. ${nameOne}`,
    }
  }
  const place =
    agent.kind === 'folder' ? folderAgent(agent.folder) : homeAgent(agent.name, deps.home)
  const already =
    place.kind === 'home' && !isAgentFolder(place.state)
      ? `${who} starts your agent named ${place.name}, which this machine doesn't keep, so this makes it anew, with no authority until a business approves it.`
      : held.at === 'agent'
        ? `${who} already starts ${agentWords(place)}, so it keeps that one.`
        : `${who} starts ${agentWords(place)} in ${lines.length === 1 ? 'one folder' : `${lines.length} folders`} alone, so it keeps that one and now starts it in every folder.`
  return {
    place,
    toolSets: toolSetsOf(args),
    says: `${already} To give it another, run npx avow-sandbox@latest init --name <name> ${client}.`,
  }
}

/** The settings file of a client that takes a server through its own command. */
const settingsOf = {
  codex: (deps: ClientDeps) => join(codexHome(deps), 'config.toml'),
  vscode: vscodeUserConfig,
}

/** The entry for a client's own settings file, as a person adds it by hand. */
function entryByHand(client: McpClient, launch: ServerLaunch): string {
  const { name, command, args } = launch
  if (client === 'codex') {
    return `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`
  }
  return client === 'vscode'
    ? `${JSON.stringify({ servers: { [name]: { type: 'stdio', command, args } } }, null, 2)}\n`
    : mcpServersJson(launch)
}

/**
 * Gives a client the agent `launch` starts, as `addToClient` does, and says when that took the
 * place of another. Settings that don't read and name Avow may hold someone's own entry, so nothing
 * is added over them. The clients whose files this package writes, and Claude Code, are answered
 * for there. Codex and VS Code take a server through a command of their own that says nothing of
 * the entry it replaces, so that entry is read first, and one that's someone's own is left alone.
 */
export function giveAgent(
  client: McpClient,
  launch: ServerLaunch,
  r: { place: AgentPlace; next: string; keeping?: boolean },
  deps: ClientDeps = machine,
): Added {
  // Cursor keeps a folder's agent in that folder's own file, which `addToClient` reads.
  if (client === 'cursor' && r.place.kind === 'folder' && !r.keeping) {
    return addToClient(client, launch, r, deps)
  }
  const who = CLIENT_NAMES[client]
  const held = heldBy(client, deps)
  if (held.at === 'unread') {
    return {
      ok: false,
      message: `${who}'s settings at ${held.file} didn't read, so they were left as they are and nothing was added. Add this to them yourself, in place of any entry named ${launch.name}:\n\n${entryByHand(client, launch)}`,
    }
  }
  if (client !== 'codex' && client !== 'vscode') return addToClient(client, launch, r, deps)
  if (held.at === 'other' || (held.at === 'agent' && held.env.length > 0)) {
    const [was, why] =
      held.at === 'other'
        ? [null, "that doesn't start an Avow agent this command knows"]
        : [held.agent, 'that sets environment variables, which this command never sets']
    return {
      ok: false,
      message: `${settingsOf[client](deps)} already holds a server named ${SERVER_NAME} ${why}, so it was left as it is and nothing was added. ${ownEntryWords(was, launch, client)}`,
    }
  }
  const added = addToClient(client, launch, r, deps)
  const now = serverAgentOf(launch.args)
  if (held.at === 'none' || JSON.stringify(held.agent) === JSON.stringify(now)) return added
  // Codex's old entry goes before the new one is tried, so a failed try can leave it with none.
  if (!added.ok && heldBy(client, deps).at !== 'none') return added
  const { which, goOn } = replacedAgentWords(held.agent, client)
  const gone = `This ${added.ok ? 'replaced' : 'took out'} the Avow entry ${who} kept, which started ${which}. That agent keeps its key where it was, which this command leaves alone. ${goOn}`
  return { ...added, message: `${added.message}\n\n${gone}` }
}

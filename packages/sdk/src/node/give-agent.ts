import { join } from 'node:path'
import { type AgentPlace, agentWords, folderAgent, homeAgent, SANDBOX_DIR } from './agent-home.js'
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
      error: `${who}'s settings at ${held.file} didn't read, so this can't say which agent it starts, and nothing changed. ${nameOne}`,
    }
  }
  if (held.at === 'other') return null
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
  return {
    place,
    toolSets: toolSetsOf(args),
    says: `${who} already starts ${agentWords(place)}, so it keeps that one. To give it another, run npx avow-sandbox@latest init --name <name> ${client}.`,
  }
}

/** The settings file of a client that takes a server through its own command. */
const settingsOf = {
  codex: (deps: ClientDeps) => join(codexHome(deps), 'config.toml'),
  vscode: vscodeUserConfig,
}

/**
 * Gives a client the agent `launch` starts, as `addToClient` does, and says when that took the
 * place of another. The clients whose files this package writes, and Claude Code, are answered for
 * there. Codex and VS Code take a server through a command of their own that says nothing of the
 * entry it replaces, so that entry is read first, and one that's someone's own is left alone.
 */
export function giveAgent(
  client: McpClient,
  launch: ServerLaunch,
  r: { place: AgentPlace; next: string; keeping?: boolean },
  deps: ClientDeps = machine,
): Added {
  if (client !== 'codex' && client !== 'vscode') return addToClient(client, launch, r, deps)
  const who = CLIENT_NAMES[client]
  const held = heldBy(client, deps)
  if (held.at === 'other' || (held.at === 'agent' && held.env.length > 0)) {
    const why =
      held.at === 'other'
        ? "that doesn't start an Avow agent this command knows"
        : 'that sets environment variables, which this command never sets'
    return {
      ok: false,
      message: `${settingsOf[client](deps)} already holds a server named ${SERVER_NAME} ${why}, so it was left as it is and nothing was added. Remove that entry yourself and run this command again to use this agent.`,
    }
  }
  const added = addToClient(client, launch, r, deps)
  const note = (words: string): Added => ({ ...added, message: `${added.message}\n\n${words}` })
  if (held.at === 'unread') {
    return added.ok
      ? note(
          `${who}'s settings at ${held.file} didn't read before this, so it can't say which agent this took the place of, if any. npx avow-sandbox agent list shows your agents, and npx avow-sandbox agent use <name> ${client} switches to one.`,
        )
      : added
  }
  const now = serverAgentOf(launch.args)
  if (held.at === 'none' || JSON.stringify(held.agent) === JSON.stringify(now)) return added
  // Codex's old entry goes before the new one is tried, so a failed try can leave it with none.
  if (!added.ok && heldBy(client, deps).at !== 'none') return added
  const { which, goOn } = replacedAgentWords(held.agent, client)
  return note(
    `This ${added.ok ? 'replaced' : 'took out'} the Avow entry ${who} kept, which started ${which}. That agent keeps its key where it was, which this command leaves alone. ${goOn}`,
  )
}

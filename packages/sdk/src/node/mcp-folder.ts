import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isSessionId } from '@avow-finance/spec'
import { sessionUrl } from '../sandbox/session.js'
import {
  agentFolderInstructions,
  answerInAgentFolder,
  stringsInAgentFolder,
} from './agent-folder.js'
import type { AgentPlace } from './agent-home.js'
import type { McpHost, McpWords } from './mcp-host.js'
import { INSTRUCTIONS } from './mcp-instructions.js'
import { sliceTools } from './mcp-slices.js'
import { fileStore, takeRun } from './platform.js'

/** An MCP agent kept in a folder on the person's computer, as the server over stdio runs it. */

/** The session the runner opened in this folder, while the runner still runs. */
function runnerSession(avowDir: string): string | null {
  try {
    const { id, pid } = JSON.parse(readFileSync(join(avowDir, 'session.json'), 'utf8')) as {
      id: unknown
      pid: unknown
    }
    if (typeof id !== 'string' || !isSessionId(id) || typeof pid !== 'number') return null
    process.kill(pid, 0)
    return id
  } catch {
    return null
  }
}

/** How answers speak of an agent kept in a folder, with every command line naming that agent. */
export const folderWords = (place: AgentPlace): McpWords => ({
  instructions: `${agentFolderInstructions(place)} ${INSTRUCTIONS}`,
  // In full, since the model's shell may be anywhere: a folder agent's folder, or a named agent's own.
  keptIn: place.kind === 'folder' ? place.folder : place.state,
  anotherAgent:
    'one made with npx avow-sandbox init --name <another name> or one in a fresh folder',
  tool: (tool) => stringsInAgentFolder(place, tool),
  answer: (text) => answerInAgentFolder(place, text),
  strings: (value) => stringsInAgentFolder(place, value),
})

/** The host of the agent kept at `place`, with its workers and the runner's screen. */
export function folderHost(
  place: AgentPlace,
  options: { fetch?: typeof fetch } = {},
): Pick<McpHost, 'store' | 'words' | 'workers' | 'run' | 'screen'> {
  return {
    store: fileStore(place.state),
    words: folderWords(place),
    workers: sliceTools(place, options),
    run: () => {
      const id = runnerSession(place.state)
      return id ? { id, run: takeRun(place.state, id) } : null
    },
    screen: () => {
      const id = runnerSession(place.state)
      return id ? sessionUrl(id) : null
    },
  }
}

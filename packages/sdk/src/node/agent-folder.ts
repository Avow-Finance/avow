import { COMMAND_AVAILABILITY } from './availability.js'
import { shellWord } from './shell-words.js'

/**
 * An MCP client can start the server from any folder, while every `avow-sandbox` command acts on
 * the folder it runs in. So each command line the server gives a model names the agent's folder,
 * and the server's instructions say which folder that is.
 */

const COMMANDS = Object.keys(COMMAND_AVAILABILITY)
  .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|')

/**
 * A command line of the sandbox's command, with or without `npx` and a version, that starts no
 * `cd` of its own yet.
 */
const COMMAND_LINE = new RegExp(
  `(?<!&& )(?<!npx )(?<![\\w/@-])(?:npx )?avow-sandbox(@[^\\s]+)? (?=(?:${COMMANDS})\\b)`,
  'g',
)

/**
 * The text with each command line it gives starting in the agent's folder, as
 * `cd <dir> && npx avow-sandbox ...`, so it acts on that agent wherever the model's shell is.
 */
export function inAgentFolder(dir: string, text: string): string {
  return text.replace(
    COMMAND_LINE,
    (_whole, version: string | undefined) =>
      `cd ${shellWord(dir)} && npx avow-sandbox${version ?? ''} `,
  )
}

/** What the server's instructions say about the folder its agent is kept in. */
export function agentFolderInstructions(dir: string): string {
  return `This server acts as the agent kept in ${dir}, whichever folder your client runs in, and "this folder" in its tools and answers means that one. Every npx avow-sandbox command acts on the folder it runs in, so run one as cd ${shellWord(dir)} && npx avow-sandbox <command>, as the command lines in the answers already read.`
}

/** Every string in a value as `inAgentFolder` writes it, everything else as it is. */
export function stringsInAgentFolder<T>(dir: string, value: T): T {
  if (typeof value === 'string') return inAgentFolder(dir, value) as T
  if (Array.isArray(value)) return value.map((v) => stringsInAgentFolder(dir, v)) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, stringsInAgentFolder(dir, v)]),
    ) as T
  }
  return value
}

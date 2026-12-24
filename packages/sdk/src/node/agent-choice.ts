/**
 * How a command line says which agent it acts on: a leading `--agent <name>` or `--dir <folder>`,
 * read here with nothing opened, so the command line and the check of the docs read it alike.
 */

/** Before the command, the folder whose agent a command acts on, whatever AVOW_AGENT names. */
const DIR_FLAG = '--dir'

/** Before the command, the named agent it acts on. */
const AGENT_FLAG = '--agent'

/** The flags any command takes, before its name. */
export const AGENT_FLAGS: readonly string[] = [AGENT_FLAG, DIR_FLAG]

/** Which agent a line names, with the command and its own arguments, or why it doesn't read. */
export type AgentChoice =
  | { by: 'folder'; folder: string; args: readonly string[] }
  | { by: 'name'; name: string; args: readonly string[] }
  | { by: 'default'; args: readonly string[] }
  | { error: string }

/** Reads a leading `--agent <name>` or `--dir <folder>` off a command line. */
export function readAgentChoice(args: readonly string[]): AgentChoice {
  // Only the first word names the agent, so one anywhere else would be read as nothing at all.
  // The MCP server takes its own `--agent`, which a client's settings pass after `mcp`.
  const later = args.indexOf(AGENT_FLAG, 1)
  if (later >= 0 && !(args[0] === 'mcp' || (args[0] === DIR_FLAG && args[2] === 'mcp'))) {
    return {
      error: `--agent goes before the command, as in npx avow-sandbox --agent <name> ${args[0] === AGENT_FLAG ? (args[2] ?? '<command>') : (args[0] ?? '<command>')}, and nowhere else.`,
    }
  }
  if (args[0] === DIR_FLAG) {
    const [, folder] = args
    return folder === undefined
      ? { error: '--dir names a folder that holds an agent, as in --dir <folder> <command>.' }
      : { by: 'folder', folder, args: args.slice(2) }
  }
  if (args[0] !== AGENT_FLAG) return { by: 'default', args }
  const name = args[1] ?? ''
  if (args[2] === 'init' || args[2] === 'agent') {
    return {
      error: `${args[2]} takes the agent's name itself, so give it without --agent first.`,
    }
  }
  if (args[2] === 'mcp' && args[3] === 'add') {
    return {
      error: `mcp add gives a client the agent in this folder. For a named agent, run npx avow-sandbox agent use ${name} <client>.`,
    }
  }
  return { by: 'name', name, args: args.slice(2) }
}

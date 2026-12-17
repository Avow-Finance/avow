/**
 * A tool's description is what a person reads where a client asks before running the tool, such as
 * Claude Code's permission prompt, so it says in plain words what the tool does and stays short.
 * Everything the model needs beyond that goes in `guidance`, which the server lists as its input
 * schema's own description. Clients pass the input schema to the model with the tool and show a
 * person the arguments, never the schema, so the model reads both and the person reads one or two
 * sentences.
 */

/** The longest description a buying tool lists, in characters. */
export const TOOL_DESCRIPTION_MAX = 240

/** The most sentences a buying tool's description holds. */
export const TOOL_DESCRIPTION_SENTENCES = 2

/** A tool as this server defines it, with the guidance the model reads apart from a person. */
export interface GuidedTool {
  /** What a person reads where a client asks before running the tool. */
  description: string
  /** What the model reads beyond the description, listed as the input schema's description. */
  guidance?: string
  inputSchema: object
}

/**
 * A tool as `tools/list` lists it. The guidance becomes the input schema's description, and the
 * tool's description stays the short line a person reads. A schema that already has a description
 * of its own is refused, since one of the two would be lost, and the tests list every tool.
 */
export function listedTool<T extends GuidedTool>(
  tool: T,
): Omit<T, 'guidance'> & { inputSchema: object } {
  const { guidance, ...rest } = tool
  if (guidance === undefined) return rest
  if ('description' in tool.inputSchema) {
    throw new Error('A tool with guidance has to leave its input schema without a description.')
  }
  return { ...rest, inputSchema: { ...tool.inputSchema, description: guidance } }
}

/** The sentences in a description, each ending at a full stop, a question mark or an exclamation. */
export const sentencesIn = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '')

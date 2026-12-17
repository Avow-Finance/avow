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
  description: string
  guidance?: string
  inputSchema: object
}

/**
 * A tool as `tools/list` lists it. The guidance becomes the input schema's description, and the
 * tool's description stays the short line a person reads.
 */
export function listedTool<T extends GuidedTool>(
  tool: T,
): Omit<T, 'guidance'> & { inputSchema: object } {
  const { guidance, ...rest } = tool
  if (guidance === undefined) return rest
  return { ...rest, inputSchema: { ...tool.inputSchema, description: guidance } }
}

/** Everything the model reads about a tool, its description and then its guidance. */
export const modelText = (tool: GuidedTool): string =>
  tool.guidance === undefined ? tool.description : `${tool.description} ${tool.guidance}`

/** The sentences in a description, each ending at a full stop, a question mark or an exclamation. */
export const sentencesIn = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '')

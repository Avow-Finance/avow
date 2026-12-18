import { MCP_TOOLS } from '../../node/mcp.js'
import { type Block, type DocPage, isHypothetical, type Problem } from './pages.js'

/**
 * The MCP tools and arguments a page names, held to the tools the server lists and the arguments
 * each one's input schema takes.
 *
 * A sentence names an argument when it names a tool, then "with", then a name in backticks before
 * the sentence ends, as in "calls `want` with `wait_seconds`". A code block marked `tool <name>`
 * is that tool's arguments as JSON, and is read against the whole schema.
 */

/** The part of JSON Schema the server's tools use to describe their arguments. */
interface Schema {
  type?: string | readonly string[]
  properties?: Readonly<Record<string, Schema>>
  required?: readonly string[]
  additionalProperties?: boolean | Schema
  items?: Schema
  description?: string
  enum?: readonly unknown[]
  anyOf?: readonly Schema[]
  oneOf?: readonly Schema[]
}

const SCHEMAS: ReadonlyMap<string, Schema> = new Map(
  MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema as Schema]),
)

/** Whether the server lists a tool by this name. */
export const isTool = (name: string): boolean => SCHEMAS.has(name)

/**
 * Every name a page may give a schema: its properties at any depth and the values an enum lists.
 * An object the schema describes only in words takes the names its description gives.
 */
function propertyNames(schema: Schema, names = new Set<string>()): Set<string> {
  for (const [name, inner] of Object.entries(schema.properties ?? {})) {
    names.add(name)
    propertyNames(inner, names)
  }
  for (const value of schema.enum ?? []) if (typeof value === 'string') names.add(value)
  if (schema.type === 'object' && schema.properties === undefined) {
    for (const word of schema.description?.match(/[a-z]+(?:_[a-z]+)*/g) ?? []) names.add(word)
  }
  if (schema.items) propertyNames(schema.items, names)
  if (typeof schema.additionalProperties === 'object') {
    propertyNames(schema.additionalProperties, names)
  }
  for (const inner of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) {
    propertyNames(inner, names)
  }
  return names
}

/** The arguments a tool takes, by name, at any depth of its input, or null for no such tool. */
export function toolArguments(tool: string): ReadonlySet<string> | null {
  const schema = SCHEMAS.get(tool)
  return schema ? propertyNames(schema) : null
}

const NAME = '`[a-z][a-z_]*`'
const LIST = `(?:${NAME}(?:,? (?:and|or) |, ))*${NAME}`

/** The names a line presents as MCP tools: "the `x` tool", "tools `x` and `y`", "MCP server's `x`". */
export function toolNames(line: string): string[] {
  const lists = [
    ...line.matchAll(new RegExp(`(${LIST}) tools?\\b`, 'g')),
    ...line.matchAll(new RegExp(`\\btools? (${LIST})`, 'g')),
    ...line.matchAll(new RegExp(`MCP server's (${LIST})`, 'g')),
  ]
  return lists.flatMap((m) =>
    [...(m[1] as string).matchAll(/`([a-z_]+)`/g)].map((n) => n[1] as string),
  )
}

/** The first column of every table a block heads with `| Tool |`. */
export function toolTableNames(block: Block): string[] {
  const names: string[] = []
  let inTable = false
  for (const line of block.lines) {
    if (/^\| Tool \|/.test(line)) inTable = true
    else if (!line.startsWith('|')) inTable = false
    else if (inTable) {
      const name = /^\| `([a-z_]+)` \|/.exec(line)?.[1]
      if (name !== undefined) names.push(name)
    }
  }
  return names
}

/**
 * The arguments a line gives a tool: each snake case name in backticks after "`tool` with", up to
 * the end of the sentence or the next tool it names.
 */
export function namedArguments(line: string): { tool: string; argument: string }[] {
  const found: { tool: string; argument: string }[] = []
  for (const m of line.matchAll(/`([a-z][a-z_]*)`(?: tool)?(?: again)? with /g)) {
    const tool = m[1] as string
    if (!isTool(tool)) continue
    const sentence = /^[^.|]*/.exec(line.slice(m.index + m[0].length))?.[0] ?? ''
    for (const n of sentence.matchAll(/`([a-z][a-z_]*)`( tools?\b)?/g)) {
      // Another tool named later in the sentence takes what comes after it.
      if (isTool(n[1] as string) || n[2] !== undefined) break
      found.push({ tool, argument: n[1] as string })
    }
  }
  return found
}

/** Why a value doesn't fit a schema, as a path and a reason, or null when it fits. */
function misfit(value: unknown, schema: Schema, path: string): string | null {
  const types = schema.type === undefined ? null : [schema.type].flat()
  const kind = Array.isArray(value)
    ? 'array'
    : value === null
      ? 'null'
      : typeof value === 'number' && Number.isInteger(value)
        ? 'integer'
        : typeof value
  if (types && !types.includes(kind) && !(kind === 'integer' && types.includes('number'))) {
    return `${path} is ${kind === 'object' ? 'an object' : `a ${kind}`}, and the tool takes ${types.join(' or ')}`
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return `${path} is ${JSON.stringify(value)}, and the tool takes ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`
  }
  if (kind === 'array' && schema.items) {
    for (const [at, item] of (value as unknown[]).entries()) {
      const wrong = misfit(item, schema.items, `${path}[${at}]`)
      if (wrong) return wrong
    }
  }
  if (kind !== 'object') return null
  const given = value as Record<string, unknown>
  for (const name of schema.required ?? []) {
    if (!(name in given)) return `${path} leaves out ${name}, which the tool needs`
  }
  for (const [name, inner] of Object.entries(given)) {
    const known = schema.properties?.[name]
    if (known) {
      const wrong = misfit(inner, known, `${path}.${name}`)
      if (wrong) return wrong
    } else if (schema.additionalProperties === false) {
      return `${path}.${name} is no argument of the tool`
    }
  }
  return null
}

/** Why a JSON text isn't arguments the tool takes, or null when it is. */
export function toolCallProblem(tool: string, json: string): string | null {
  const schema = SCHEMAS.get(tool)
  if (!schema) return `The server lists no tool ${tool}`
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return `The block marked as ${tool}'s arguments isn't JSON`
  }
  const wrong = misfit(value, schema, 'The call')
  return wrong === null ? null : `${wrong} (${tool})`
}

/** Every tool and argument a page names that the server doesn't have. */
export function toolProblems(page: DocPage): Problem[] {
  const problems: Problem[] = []
  const at = (line: number, problem: string) => problems.push({ page: page.path, line, problem })
  for (const block of page.blocks) {
    if (isHypothetical(block)) continue
    for (const mark of block.marks) {
      if (mark.kind !== 'tool') continue
      const wrong =
        block.kind === 'code'
          ? toolCallProblem(mark.tool, block.lines.join('\n'))
          : 'A tool mark describes a code block of JSON'
      if (wrong) at(mark.line, wrong)
    }
    if (block.kind !== 'prose') continue
    for (const name of toolTableNames(block)) {
      if (!isTool(name)) at(block.line, `The server lists no tool ${name}`)
    }
    block.lines.forEach((content, i) => {
      for (const name of toolNames(content)) {
        if (!isTool(name)) at(block.line + i, `The server lists no tool ${name}`)
      }
      for (const { tool, argument } of namedArguments(content)) {
        if (!toolArguments(tool)?.has(argument)) {
          at(block.line + i, `The ${tool} tool takes no argument ${argument}`)
        }
      }
    })
  }
  return problems.sort((a, b) => a.line - b.line)
}

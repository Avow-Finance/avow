import { readChangeInput } from '../../node/change-input.js'
import { MCP_TOOLS } from '../../node/mcp.js'
import { readSetupInput } from '../../node/setup-input.js'
import { readWantInput, sellerGiven } from '../../node/want.js'
import { readWantDraft } from '../../node/want-setup.js'
import { readWantWords, sellerUnanswered } from '../../node/want-words.js'
import { A_ZONE } from './commands.js'
import { type Block, type DocPage, isHypothetical, type Problem } from './pages.js'

/**
 * The MCP tools and arguments a page names, held to the tools the server lists and the arguments
 * each one's input schema takes.
 *
 * A sentence names an argument when it names a tool, then "with" or "takes", then a name in
 * backticks before the sentence ends, as in "calls `want` with `wait_seconds`". A code block
 * marked `tool <name>` is that tool's arguments as JSON. It's read against the types, the
 * required names and the limits the tool's input schema states, and then by the reader the server
 * itself runs on those arguments, for the tools `OWN_READERS` lists. A schema states few limits,
 * so for any other tool a value of the right type passes whatever it is.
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
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  minItems?: number
  maxItems?: number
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

/** A call of one or more names, such as "calls `want` and `check`". */
const CALLS = new RegExp(`\\b[Cc]all(?:s|ing)? (${LIST})`, 'g')

/** The names in a list of code spans. */
const namesIn = (list: string): string[] =>
  [...list.matchAll(/`([a-z_]+)`/g)].map((n) => n[1] as string)

/**
 * The names a line presents as MCP tools: "the `x` tool", "tools `x` and `y`", "MCP server's `x`".
 */
export function toolNames(line: string): string[] {
  const lists = [
    ...line.matchAll(new RegExp(`(${LIST}) tools?\\b`, 'g')),
    ...line.matchAll(new RegExp(`\\btools? (${LIST})`, 'g')),
    ...line.matchAll(new RegExp(`MCP server's (${LIST})`, 'g')),
  ]
  return lists.flatMap((m) => namesIn(m[1] as string))
}

/**
 * The names a line says to call, as in "your agent calls `want`", and never one that only says what
 * a thing is called. A tool is called, and so is a function of the SDK or the reader's own, so one
 * that is no tool is listed as a name nothing read. `agentCalls` holds the ones that are the agent's.
 */
export function calledNames(line: string): string[] {
  return [...line.matchAll(CALLS)].flatMap((m) => namesIn(m[1] as string))
}

/** Words that say, before a call, that the sentence is about the reader's own code. */
const OWN_CODE = /\b(?:code|function|handler|script)\b/i

/** A clause, up to a call, in which something other than the agent calls, or nothing does. */
const NOT_THE_AGENT = /\b(?:never|code|function|handler|script|server|app|program)\b[^,;:]*$/i

/**
 * The names a line says to call that have to be tools, which are the ones written as tools are, in
 * snake case. The guides speak to the agent, as in "call `test_sellers`", so a call is the agent's
 * unless the sentence says the reader's own code makes it or that it's never made. Those are only
 * listed, by `unreadNames`.
 */
export function agentCalls(line: string): string[] {
  return [...line.matchAll(CALLS)].flatMap((m) => {
    const before = line
      .slice(0, m.index)
      .split(/[.!?]\s/)
      .at(-1) as string
    if (OWN_CODE.test(before) || NOT_THE_AGENT.test(before)) return []
    return namesIn(m[1] as string).filter((name) => name.includes('_'))
  })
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

/** Words that open what a tool does or answers, so a name after one is no argument of it. */
const OUTCOME =
  /\b(answers?|returns?|gives?|reports?|says?|shows?|tells?|sees?|gets?|hears?|becomes?|means?|names?|lists?|holds?|prints?|keeps?|sends?|refuses?|is|are|then|until|when|while|before|after|for)\b/

/**
 * The arguments a line gives a tool: the names in backticks listed right after "`tool` with" or
 * "`tool` takes", each joined to the one before by a comma, "and", "or" or a second "takes". The list ends at the
 * first name that isn't joined so, at a word that opens what the tool does with them and at another
 * tool. A name past that end is no argument here, and `unreadNames` lists it.
 */
export function namedArguments(line: string): { tool: string; argument: string }[] {
  const found: { tool: string; argument: string }[] = []
  for (const m of line.matchAll(/`([a-z][a-z_]*)`(?: tool)?(?: again)? (?:with|takes) /g)) {
    const tool = m[1] as string
    if (!isTool(tool)) continue
    const sentence = /^[^.|]*/.exec(line.slice(m.index + m[0].length))?.[0] ?? ''
    let end = 0
    for (const n of sentence.matchAll(/`([a-z][a-z_]*)`( tools?\b)?/g)) {
      const between = sentence.slice(end, n.index)
      const joined = end === 0 || /,|\b(and|or)\b|^ takes $/.test(between)
      // Another tool named later in the sentence takes what comes after it.
      const another = isTool(n[1] as string) || n[2] !== undefined
      if (!joined || OUTCOME.test(between) || another) break
      found.push({ tool, argument: n[1] as string })
      end = n.index + n[0].length
    }
  }
  return found
}

/** The limit of a schema a number, a string or a list is outside, in words, or null for none. */
function boundsProblem(value: unknown, schema: Schema): string | null {
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${schema.minimum} or more`
    if (schema.maximum !== undefined && value > schema.maximum) return `${schema.maximum} or less`
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      return `more than ${schema.exclusiveMinimum}`
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      return `less than ${schema.exclusiveMaximum}`
    }
  }
  if (typeof value === 'string') {
    // A placeholder in angle brackets stands for the reader's own words, of any shape.
    if (/^<[^<>]*>$/.test(value)) return null
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      return `${schema.minLength} characters or more`
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return `${schema.maxLength} characters at most`
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      return `text shaped as ${schema.pattern}`
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${schema.minItems} or more of them`
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return `${schema.maxItems} of them at most`
    }
  }
  return null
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
  const bound = boundsProblem(value, schema)
  if (bound) return `${path} is ${JSON.stringify(value)}, and the tool takes ${bound}`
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

/** What a reader of arguments said, when it answers with an error or throws one for them. */
function refusal(read: () => unknown): string | null {
  try {
    const answer = read()
    return typeof answer === 'object' && answer !== null && 'error' in answer
      ? String(answer.error)
      : null
  } catch (error) {
    if (error instanceof RangeError) return error.message
    throw error
  }
}

/**
 * The readers the server runs on a tool's arguments before it does anything, for the tools whose
 * reader is a function of its own. Each is read at a time before any a page could give, so a
 * time is held to its shape and never to the day.
 */
export const OWN_READERS: Record<string, (args: Record<string, unknown>) => string | null> = {
  // The four fields and the person's own words, then the setup's draft where the call gives a
  // business too.
  want: (args) =>
    refusal(() => {
      const want = readWantInput({ ...args, seller: sellerGiven(args.seller) }, 0n, A_ZONE)
      if ('error' in want) return want
      const unanswered = sellerUnanswered(args.seller)
      const words = unanswered
        ? { ok: false as const, answer: unanswered }
        : readWantWords(want, args.asked_in_words, true)
      return words.ok ? want : { error: words.answer.text }
    }) ??
    (args.business_name === undefined && args.country === undefined
      ? null
      : refusal(() => readWantDraft(args))),
  // Several changes in one request, which is the kind a call with no kind of its own shows.
  request_change: (args) =>
    args.kind === undefined || args.kind === 'change' ? refusal(() => readChangeInput(args)) : null,
  set_up_avow: (args) => refusal(() => readSetupInput(args)),
}

/**
 * A block's text with each date the reader fills in, such as `<Friday's date>`, as a day still
 * ahead, so a time written round one is read as the tool reads it.
 */
const withDates = (json: string): string => json.replace(/<[^<>"]*\bdate>/g, '2099-01-01')

/** Why a JSON text isn't arguments the tool takes, or null when it is. */
export function toolCallProblem(tool: string, json: string): string | null {
  const schema = SCHEMAS.get(tool)
  if (!schema) return `The server lists no tool ${tool}`
  let value: unknown
  try {
    value = JSON.parse(withDates(json))
  } catch {
    return `The block marked as ${tool}'s arguments isn't JSON`
  }
  const wrong = misfit(value, schema, 'The call')
  if (wrong !== null) return `${wrong} (${tool})`
  const own = Object.hasOwn(OWN_READERS, tool) ? OWN_READERS[tool] : undefined
  const refused = own?.(value as Record<string, unknown>) ?? null
  return refused === null ? null : `The ${tool} tool refuses the call: ${refused}`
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
      const presented = [...toolNames(content), ...agentCalls(content)]
      for (const name of new Set(presented)) {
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

/**
 * The names in a page's code spans that look like a tool or an argument and that nothing above
 * read as one: snake case with an underscore, no tool's name and no argument of any tool. A
 * request kind or an answer's state is among them, and so would be a tool written wrongly in a
 * sentence the patterns above don't read, so the run lists them.
 */
export function unreadNames(page: DocPage): Problem[] {
  const everyArgument = new Set(
    [...SCHEMAS.values()].flatMap((schema) => [...propertyNames(schema)]),
  )
  const unread: Problem[] = []
  for (const block of page.blocks) {
    if (block.kind !== 'prose' || isHypothetical(block)) continue
    block.lines.forEach((content, at) => {
      const called = calledNames(content).filter((name) => !name.includes('_') && !isTool(name))
      const spans = [...content.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(
        (span) => span[1] as string,
      )
      for (const name of [...called, ...spans]) {
        if (!isTool(name) && !everyArgument.has(name)) {
          unread.push({ page: page.path, line: block.line + at, problem: name })
        }
      }
    })
  }
  return unread
}

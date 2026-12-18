import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A developer page read for checking: its blocks in order, each a fenced code block or a run of
 * prose lines up to a blank line, with the line it starts on and the marks written before it.
 *
 * A mark is a comment the docs build drops, alone on a line before the block it describes.
 *
 *   {/* docs-check: hypothetical *\/}            nothing checks the block
 *   {/* docs-check: run buy.want *\/}            the live tier runs the block's command as that step
 *   {/* docs-check: says "lasts <<spec.THREAD_SECONDS as minutes>> minutes" *\/}
 *                                               the block states that, with each figure read from
 *                                               the constant or from testnet
 *   {/* docs-check: prints buy.want "<<live.reserve(Tinderbrook Compute; Test H100 hour; 24) as usd>> reserved" *\/}
 *                                               the block states that and the step's output has it
 *   {/* docs-check: tool want *\/}               the block is that MCP tool's arguments, as JSON
 *
 * Marks stack, one to a line, and blank lines may sit between a mark and its block. A comment that
 * starts `docs-check:` and reads as none of these is a problem of its own, so a mistyped mark
 * never switches a check off.
 */

/** The folder the docs site is built from. */
export const PAGES_DIR = join(import.meta.dirname, '../../../../../fern/docs/pages')

/**
 * The guides, each one working path a person follows word for word, with the reference pages for
 * the agent's setup and the command line. A guide that marks nothing for the live tier is
 * reported, so the list of what nothing checks yet is always in the run's output.
 */
export const GUIDES = [
  'start-here.mdx',
  'agent-setup.mdx',
  'buy-something.mdx',
  'negotiate-a-deal.mdx',
  'run-a-tender.mdx',
  'cancel-or-dispute.mdx',
  'sell-something.mdx',
  'run-an-auction.mdx',
  'check-before-you-deliver.mdx',
  'charge-for-a-late-cancellation.mdx',
  'resell.mdx',
  'give-your-agent-a-budget.mdx',
  'stop-your-agent.mdx',
  'cli.mdx',
] as const

export type Mark =
  | { kind: 'hypothetical'; line: number }
  | { kind: 'run'; step: string; line: number }
  | { kind: 'says'; template: string; line: number }
  | { kind: 'prints'; step: string; template: string; line: number }
  | { kind: 'tool'; tool: string; line: number }

export interface Block {
  /** A fenced block, or a paragraph, list or table up to a blank line. */
  kind: 'code' | 'prose'
  /** A code block's language, as its fence names it, or an empty string. */
  lang: string
  /** The line the block's first line of content is on, counted from 1. */
  line: number
  lines: string[]
  marks: Mark[]
}

/** Something a check found, with the page and line a person opens to fix it. */
export interface Problem {
  page: string
  line: number
  problem: string
}

export interface DocPage {
  /** The page's path from the pages folder. */
  path: string
  blocks: Block[]
  /** Comments that start `docs-check:` and read as no mark. */
  problems: Problem[]
}

/**
 * Says what a check didn't hold, such as a guide that marks nothing, in the run's own output.
 * It writes to standard output itself, since the test runner drops what a passing test logs, and
 * a report nobody sees is one more thing nothing checks.
 */
export const report = (heading: string, items: readonly string[]): void => {
  if (items.length > 0) process.stdout.write(`${[heading, ...items].join('\n  ')}\n`)
}

/** A problem as one line, which names the file as an editor or a terminal opens it. */
export const problemLine = (p: Problem): string =>
  `fern/docs/pages/${p.page}:${p.line} ${p.problem}`

const COMMENT = /^\s*\{\/\*\s*docs-check:(.*?)\*\/\}\s*$/
const STEP = '[a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9-]*)*'

/** One mark read from the text after `docs-check:`, or why it reads as none. */
export function readMark(text: string, line: number): Mark | { error: string } {
  const said = text.trim()
  if (said === 'hypothetical') return { kind: 'hypothetical', line }
  const run = new RegExp(`^run (${STEP})$`).exec(said)
  if (run) return { kind: 'run', step: run[1] as string, line }
  const says = /^says "(.+)"$/.exec(said)
  if (says) return { kind: 'says', template: says[1] as string, line }
  const prints = new RegExp(`^prints (${STEP}) "(.+)"$`).exec(said)
  if (prints)
    return { kind: 'prints', step: prints[1] as string, template: prints[2] as string, line }
  const tool = /^tool ([a-z][a-z_]*)$/.exec(said)
  if (tool) return { kind: 'tool', tool: tool[1] as string, line }
  return {
    error: `"docs-check: ${said}" is no mark. A mark is hypothetical, run <step>, says "<text>", prints <step> "<text>" or tool <name>.`,
  }
}

/** A page's text split into its blocks, with every mark on the block that follows it. */
export function parsePage(path: string, text: string): DocPage {
  const blocks: Block[] = []
  const problems: Problem[] = []
  let marks: Mark[] = []
  let open: Block | null = null
  let fence: string | null = null
  // A block inside a tab is indented with it, and its lines are read without that indent.
  let indent = 0
  const close = () => {
    if (open) blocks.push(open)
    open = null
  }
  text.split('\n').forEach((content, at) => {
    const line = at + 1
    if (fence !== null) {
      if (content.trim().startsWith(fence)) {
        fence = null
        close()
      } else {
        const leading = /^ */.exec(content)?.[0].length ?? 0
        open?.lines.push(content.slice(Math.min(indent, leading)))
      }
      return
    }
    const fenced = /^(\s*)(```|~~~)\s*([A-Za-z0-9_+-]*)/.exec(content)
    if (fenced) {
      close()
      indent = (fenced[1] as string).length
      fence = fenced[2] as string
      open = { kind: 'code', lang: fenced[3] as string, line: line + 1, lines: [], marks }
      marks = []
      return
    }
    const comment = COMMENT.exec(content)
    if (comment) {
      close()
      const mark = readMark(comment[1] as string, line)
      if ('error' in mark) problems.push({ page: path, line, problem: mark.error })
      else marks.push(mark)
      return
    }
    if (content.trim() === '') {
      close()
      return
    }
    if (!open) {
      open = { kind: 'prose', lang: '', line, lines: [], marks }
      marks = []
    }
    open.lines.push(content)
  })
  close()
  // A mark at the end of a page describes nothing.
  for (const mark of marks) {
    problems.push({ page: path, line: mark.line, problem: 'This mark has no block after it.' })
  }
  return { path, blocks, problems }
}

/** Every `.mdx` under a folder, by its path from there. */
function mdxFiles(dir: string, from = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = from ? `${from}/${entry.name}` : entry.name
    if (entry.isDirectory()) return mdxFiles(join(dir, entry.name), path)
    return entry.name.endsWith('.mdx') ? [path] : []
  })
}

/** Every developer page, read from the folder the docs site is built from. */
export const readPages = (dir: string = PAGES_DIR): DocPage[] =>
  mdxFiles(dir)
    .sort()
    .map((path) => parsePage(path, readFileSync(join(dir, path), 'utf8')))

/** Whether nothing checks a block, since the page marks it as a hypothetical example. */
export const isHypothetical = (block: Block): boolean =>
  block.marks.some((m) => m.kind === 'hypothetical')

/**
 * A block's text as a reader sees it, for holding it to what a mark says: the lines joined, a
 * dollar sign without the backslash MDX needs before it, and every run of white space as one space.
 */
export const shownText = (block: Block): string =>
  block.lines.join(' ').replace(/\\\$/g, '$').replace(/\s+/g, ' ').trim()

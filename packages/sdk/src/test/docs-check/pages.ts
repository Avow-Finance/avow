import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A developer page read for checking: its blocks in order, each a fenced code block or a run of
 * prose lines up to a blank line, with the line it starts on and the marks written for it.
 *
 * A mark is a comment the docs build drops, alone on a line before the block it describes.
 *
 *   {/* docs-check: hypothetical *\/}            nothing checks the block
 *   {/* docs-check: tool want *\/}               the block is that MCP tool's arguments, as JSON
 *   {/* docs-check: says "lasts <<spec.THREAD_SECONDS as minutes>> minutes" *\/}
 *                                               the block states that, with each figure read from
 *                                               the constant, or from testnet by the live tier
 *   {/* docs-check: given "declare const orderId: string" *\/}
 *                                               the block's TypeScript is checked with that before it
 *   {/* docs-check: run buy.want *\/}            the block holds the one command of that step
 *   {/* docs-check: prints buy.want "<<live.reserve(Tinderbrook Compute; Test H100 hour; 24) as usd>> reserved" *\/}
 *                                               the block states that the step's command prints that
 *
 * Ordinary CI runs no command. It holds a `run` mark to a step there is and to one command line,
 * and a `prints` mark to the page's own words, as it holds a `says` mark. Running the command and
 * holding what it printed to the mark is the live tier's, on testnet.
 *
 * Marks stack, one to a line, and blank lines may sit between a mark and its block. A mark that
 * opens with `at "<words>"` describes the one block that holds those words, wherever the mark
 * stands, which is how a mark is written where Fern wouldn't strip it, as `fernLeaves` says.
 *
 * Any line outside a code block that holds `docs-check` or `doc-check` and isn't a mark written
 * exactly so is a problem of its own, so a mistyped mark never switches a check off.
 */

/** The folder the docs site is built from, and the site's own settings beside it. */
export const PAGES_DIR = join(import.meta.dirname, '../../../../../fern/docs/pages')
export const DOCS_YML = join(PAGES_DIR, '../../docs.yml')
export const FERN_CONFIG = join(PAGES_DIR, '../../fern.config.json')

/**
 * The guides, each one working path a person follows word for word, with the reference page for
 * the command line. They are the pages the site lists under the two sections `GUIDE_SECTIONS`
 * names and the pages of its reference whose file starts `cli`, which a test holds this list to,
 * so a guide added or renamed fails until it's listed here. A guide that marks nothing is
 * reported, so the list of what nothing holds beyond the checks every page gets is always in the
 * run's output.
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

/** The sections of the site's navigation whose every page is a guide. */
export const GUIDE_SECTIONS = ['Start', 'What do you want to do?'] as const

/** The section whose pages on the command line are guides too. */
export const REFERENCE_SECTION = 'Reference'

/**
 * The guides as the site's navigation has them, in its order: every page under a guide section,
 * at any depth, and each reference page whose file starts `cli`. It reads the navigation by its
 * indentation, which is all a list of sections and pages needs.
 */
export function guidesIn(docsYml: string): string[] {
  const guides: string[] = []
  // The sections a line sits under, each with the indentation its own line has.
  const open: { name: string; indent: number }[] = []
  for (const line of docsYml.split('\n')) {
    const indent = line.length - line.trimStart().length
    const section = /^\s*- section:\s*(.+?)\s*$/.exec(line)
    if (section) {
      while (open.length > 0 && (open.at(-1)?.indent ?? 0) >= indent) open.pop()
      open.push({ name: section[1] as string, indent })
      continue
    }
    const page = /^\s*(?:- page:.*|path:\s*\.\/docs\/pages\/(\S+\.mdx))\s*$/.exec(line)
    if (!page) continue
    // A page opens with its own line, which ends the sections no longer above it.
    if (page[1] === undefined) {
      while (open.length > 0 && (open.at(-1)?.indent ?? 0) >= indent) open.pop()
      continue
    }
    const [top] = open.filter((s) => s.indent < indent).map((s) => s.name)
    const guide =
      (GUIDE_SECTIONS as readonly string[]).includes(top ?? '') ||
      (top === REFERENCE_SECTION && page[1].startsWith('cli'))
    if (guide && !guides.includes(page[1])) guides.push(page[1])
  }
  return guides
}

export type Mark =
  | { kind: 'hypothetical'; line: number }
  | { kind: 'run'; step: string; line: number }
  | { kind: 'says'; template: string; line: number }
  | { kind: 'prints'; step: string; template: string; line: number }
  | { kind: 'tool'; tool: string; line: number }
  | { kind: 'given'; code: string; line: number }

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
  /** Lines that hold `docs-check` and read as no mark, and marks that describe no one block. */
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

/** Problems as the lines a failing run prints, each naming its page and line. */
export const problemLines = (problems: readonly Problem[]): string[] => problems.map(problemLine)

const COMMENT = /^\s*\{\/\*\s*docs-check:(.*?)\*\/\}\s*$/
/** Anything that looks like it was meant as a mark, however it's spelt. */
const MEANT_AS_MARK = /docs?-check/i
const STEP = '[a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9-]*)*'
const KINDS =
  'hypothetical, tool <name>, says "<text>", given "<code>", run <step> or prints <step> "<text>"'

/** One mark read from the text after `docs-check:` and any `at`, or why it reads as none. */
export function readMark(text: string, line: number): Mark | { error: string } {
  const said = text.trim()
  if (said === 'hypothetical') return { kind: 'hypothetical', line }
  const run = new RegExp(`^run (${STEP})$`).exec(said)
  if (run) return { kind: 'run', step: run[1] as string, line }
  const says = /^says "(.+)"$/.exec(said)
  if (says) return { kind: 'says', template: says[1] as string, line }
  const prints = new RegExp(`^prints (${STEP}) "(.+)"$`).exec(said)
  if (prints) {
    return { kind: 'prints', step: prints[1] as string, template: prints[2] as string, line }
  }
  const tool = /^tool ([a-z][a-z_]*)$/.exec(said)
  if (tool) return { kind: 'tool', tool: tool[1] as string, line }
  const given = /^given "(.+)"$/.exec(said)
  if (given) return { kind: 'given', code: given[1] as string, line }
  return { error: `"docs-check: ${said}" is no mark. A mark is ${KINDS}.` }
}

/** The words a mark names its block by, and the mark's own text after them. */
const ANCHORED = /^at "(.+?)" (hypothetical$|(?:tool|says|given|run|prints) .+$)/

/** A page's text split into its blocks, with every mark on the block it describes. */
export function parsePage(path: string, text: string): DocPage {
  const blocks: Block[] = []
  const problems: Problem[] = []
  const anchored: { words: string; mark: Mark }[] = []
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
    if (MEANT_AS_MARK.test(content)) {
      close()
      const comment = COMMENT.exec(content)
      if (!comment) {
        problems.push({
          page: path,
          line,
          problem: `This line holds "${MEANT_AS_MARK.exec(content)?.[0]}" and is no mark, so nothing reads it. A mark is alone on its line, written {/* docs-check: <mark> */}, where the mark is ${KINDS}.`,
        })
        return
      }
      const named = ANCHORED.exec((comment[1] as string).trim())
      const mark = readMark(named ? (named[2] as string) : (comment[1] as string), line)
      if ('error' in mark) problems.push({ page: path, line, problem: mark.error })
      else if (named) anchored.push({ words: named[1] as string, mark })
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
  for (const { words, mark } of anchored) {
    const held = blocks.filter((block) => block.lines.join('\n').includes(words))
    const [block] = held
    if (held.length === 1 && block) block.marks.push(mark)
    else {
      problems.push({
        page: path,
        line: mark.line,
        problem: `This mark names its block by "${words}", and ${held.length} blocks hold those words. It has to be exactly one.`,
      })
    }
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

/** Every developer page's text, by its path from the folder the docs site is built from. */
export const readPageTexts = (dir: string = PAGES_DIR): { path: string; text: string }[] =>
  mdxFiles(dir)
    .sort()
    .map((path) => ({ path, text: readFileSync(join(dir, path), 'utf8') }))

/** Every developer page, read from the folder the docs site is built from. */
export const readPages = (dir: string = PAGES_DIR): DocPage[] =>
  readPageTexts(dir).map(({ path, text }) => parsePage(path, text))

/** Whether nothing checks a block, since the page marks it as a hypothetical example. */
export const isHypothetical = (block: Block): boolean =>
  block.marks.some((m) => m.kind === 'hypothetical')

/**
 * A block's text as a reader sees it, for holding it to what a mark says: the lines joined, a
 * dollar sign without the backslash MDX needs before it, and every run of white space as one space.
 */
export const shownText = (block: Block): string =>
  block.lines.join(' ').replace(/\\\$/g, '$').replace(/\s+/g, ' ').trim()

// What Fern leaves of a mark in the Markdown it serves to agents.

/** The Fern version `fernStrip` was read from, which the site's own settings have to pin. */
export const FERN_STRIP_READ_AT = '5.190.0'

/**
 * A page as Fern's command line uploads it, for the site and for the Markdown twin and the
 * `llms-full.txt` an agent reads: the page without its MDX comments. This follows, step for step,
 * the `stripMdxComments` in the `fern-api` package at `FERN_STRIP_READ_AT`, which is under the
 * Apache License 2.0, so it's wrong where Fern is wrong.
 *
 * Fern takes a fence for a code block only at the start of a line. After a fence indented inside
 * a tab it reads on as if inside a code span, and strips no comment until a later backtick ends
 * that span. A mark there would reach an agent as text, which `fernLeaves` finds.
 */
export function fernStrip(page: string): string {
  let out = ''
  let at = 0
  let fenced = false
  let span = false
  while (at < page.length) {
    const lineStart = at === 0 || page[at - 1] === '\n'
    if (lineStart && page.startsWith('```', at)) {
      fenced = !fenced
      out += '```'
      at += 3
      continue
    }
    if (!fenced) {
      if (page[at] === '`' && (at === 0 || page[at - 1] !== '\\')) {
        if (page[at + 1] === '`' && page[at + 2] !== '`') {
          const end = page.indexOf('``', at + 2)
          if (end !== -1 && !span) {
            out += page.slice(at, end + 2)
            at = end + 2
            continue
          }
        } else if (page[at + 1] !== '`') span = !span
      }
      if (!span && page.startsWith('{/*', at)) {
        const end = page.indexOf('*/}', at + 3)
        if (end !== -1) {
          const after = end + 3
          const lineAt = out.lastIndexOf('\n') + 1
          const newline = page.indexOf('\n', after)
          const rest = newline === -1 ? page.slice(after) : page.slice(after, newline)
          // A comment alone on its line goes with the line.
          if (out.slice(lineAt).trim() === '' && rest.trim() === '') {
            out = out.slice(0, lineAt)
            at = newline === -1 ? after : newline + 1
          } else at = after
          continue
        }
      }
    }
    out += page[at]
    at += 1
  }
  return out
}

/**
 * The lines of a page whose mark Fern would leave in the Markdown it serves, counted from 1. Each
 * mark is tagged with its line inside the comment, where Fern reads nothing, so the page Fern
 * strips is the page as written.
 */
export function fernLeaves(page: string): number[] {
  const tagged = page
    .split('\n')
    .map((line, at) =>
      COMMENT.test(line) ? line.replace(/docs-check:/, `docs-check#${at + 1}#:`) : line,
    )
    .join('\n')
  return [...fernStrip(tagged).matchAll(/docs-check#(\d+)#:/g)].map((m) => Number(m[1]))
}

/**
 * Every mark Fern would serve to an agent as text. A mark that describes the block after it is
 * written before the page's first tab, or named by its block's words with `at` from there.
 */
export function leakedMarks(path: string, page: string): Problem[] {
  return fernLeaves(page).map((line) => ({
    page: path,
    line,
    problem:
      'Fern would leave this mark in the Markdown it serves to agents, since it stands after a code block indented inside a tab. Move it above the page\'s first tab and name its block, as {/* docs-check: at "<words in the block>" <mark> */}.',
  }))
}

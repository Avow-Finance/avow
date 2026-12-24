import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  commandCoverage,
  commandProblem,
  HELP_COMMANDS,
  isTaken,
  namedFlagProblem,
  namedFlags,
  pageCommands,
  READERS,
  SHELLS,
} from '../test/docs-check/commands.js'
import { constantNamed } from '../test/docs-check/facts.js'
import { markProblems, unmarkedGuides } from '../test/docs-check/marks.js'
import {
  DOCS_YML,
  type DocPage,
  FERN_CONFIG,
  FERN_STRIP_READ_AT,
  GUIDES,
  guidesIn,
  isHypothetical,
  leakedMarks,
  type Problem,
  problemLine,
  problemLines,
  readPages,
  readPageTexts,
  report,
} from '../test/docs-check/pages.js'
import {
  checkSnippets,
  declaresExport,
  PUBLIC_PACKAGES,
  snippetsOf,
} from '../test/docs-check/snippets.js'
import { toolProblems, unreadNames } from '../test/docs-check/tools.js'

/**
 * Holds the developer pages to the packages they document, with nothing but the built packages.
 * It reads what it can name, and each run says how much that is.
 *
 * - An `avow-sandbox` line in a shell block, or a code span that gives arguments, is handed to the
 *   reader its own command runs on its arguments, and each flag in it has to be one that reader
 *   takes. A command among other words, as in a prompt to paste, is held to its name and flags.
 * - A flag a table row or a sentence names is held to the row's command, or to a command the
 *   sentence names before it.
 * - A tool a sentence presents as an MCP tool is one the server lists, with the arguments the
 *   sentence gives it. A block marked `tool <name>` is that tool's arguments, read against the
 *   types, required names and limits its input schema states.
 * - A block of TypeScript type-checks against the public packages.
 * - A sentence marked `says` states the figure the constant holds.
 *
 * Other programs' command lines, unmarked JSON and every sentence nobody marked are read by
 * nothing here, and the run lists them. A page marks what it promises with comments the docs
 * build drops, which `docs-check/pages.ts` describes. A deliberately hypothetical example opts
 * out with `{/* docs-check: hypothetical *\/}` on the line before it. Keep it rare, since an
 * example nobody checks drifts.
 */

const pages = readPages()

/**
 * Every flag a program in this repo reads, as a literal its source compares an argument with: the
 * command line's, and the examples' and the other packages' the pages also name.
 */
const FLAGS = (() => {
  const root = join(import.meta.dirname, '../../../..')
  const flags = new Set<string>()
  const read = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) read(join(dir, entry.name))
      else if (/\.(ts|mjs)$/.test(entry.name) && !/\.test\.(ts|mjs)$/.test(entry.name)) {
        const source = readFileSync(join(dir, entry.name), 'utf8')
        for (const m of source.matchAll(/['"`](--[a-z][a-z-]*)/g)) flags.add(m[1] as string)
      }
    }
  }
  for (const group of ['packages', 'examples']) {
    for (const folder of readdirSync(join(root, group), { withFileTypes: true })) {
      const src = join(root, group, folder.name, 'src')
      if (folder.isDirectory() && existsSync(src)) read(src)
    }
  }
  return flags
})()

/** One import a page's code makes from a package of ours, with its names and whether each is a type. */
interface Import {
  readonly specifier: string
  readonly line: number
  readonly names: { readonly name: string; readonly type: boolean }[]
}

function pageImports(page: DocPage): Import[] {
  return snippetsOf([page]).flatMap(({ block }) =>
    [
      ...block.lines
        .join('\n')
        .matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"](@avow-finance\/[^'"]+)['"]/g),
    ].map((m) => ({
      specifier: m[3] as string,
      line: block.line,
      names: (m[2] as string)
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const type = m[1] !== undefined || part.startsWith('type ')
          const name = part.replace(/^type\s+/, '').split(/\s+as\s+/)[0] as string
          return { name, type }
        }),
    })),
  )
}

describe('the developer pages', () => {
  it('finds the pages and what they show', () => {
    expect(pages.length).toBeGreaterThan(20)
    expect(pages.flatMap(pageCommands).length).toBeGreaterThan(20)
    expect(pages.flatMap(pageImports).length).toBeGreaterThan(5)
    for (const guide of GUIDES) expect(pages.map((p) => p.path)).toContain(guide)
  })

  it('reads a type export through the files an entry re-exports', () => {
    const sdk = PUBLIC_PACKAGES.get('@avow-finance/sdk')?.get('@avow-finance/sdk')
    expect(sdk).toBeDefined()
    expect(declaresExport(sdk?.dts as string, 'SandboxAgent')).toBe(true)
    expect(declaresExport(sdk?.dts as string, 'NoSuchExport')).toBe(false)
  })

  it('has a reader for every command the full help describes, and for no other', () => {
    expect(Object.keys(READERS).sort()).toEqual([...HELP_COMMANDS].sort())
  })

  it('shows only command lines the command line reads, with the flags and values it takes', () => {
    const wrong: Problem[] = []
    for (const page of pages) {
      for (const command of pageCommands(page)) {
        const problem = commandProblem(command)
        if (problem) {
          wrong.push({
            page: page.path,
            line: command.line,
            problem: `avow-sandbox ${command.words.join(' ')} isn't read: ${problem}`,
          })
        }
      }
    }
    expect(problemLines(wrong)).toEqual([])
  })

  it('names in a table row or a sentence only flags the command it is about takes', () => {
    expect(FLAGS).toContain('--reserve')
    const wrong: Problem[] = []
    const loose: string[] = []
    for (const page of pages) {
      for (const named of namedFlags(page)) {
        const problem = namedFlagProblem(named)
        if (problem) wrong.push({ page: page.path, line: named.line, problem })
        const held = named.tied || isTaken(named)
        if (named.commands.length > 0 && !named.elsewhere && held) continue
        // With no command on its line, it has to be a flag some program here reads.
        loose.push(problemLine({ page: page.path, line: named.line, problem: named.flag }))
        if (named.commands.length === 0 && !named.elsewhere && !FLAGS.has(named.flag)) {
          wrong.push({
            page: page.path,
            line: named.line,
            problem: `Nothing reads the flag ${named.flag}`,
          })
        }
      }
    }
    report(
      'Flags held to no command, since the line names none, gives them to another program or names one that takes no such flag further back:',
      loose,
    )
    expect(problemLines(wrong)).toEqual([])
  })

  it('presents as MCP tools only tools the server lists, with arguments they take', () => {
    const unread = pages.flatMap(unreadNames)
    report(
      `Names in code spans that read as neither a tool nor a tool's argument, ${unread.length} in all, which nothing held to the server:`,
      [...new Set(unread.map((u) => u.problem))].sort(),
    )
    expect(problemLines(pages.flatMap(toolProblems))).toEqual([])
  })

  it('imports only packages and exports that exist', async () => {
    const wrong: string[] = []
    for (const page of pages) {
      for (const { specifier, names, line } of pageImports(page)) {
        const pkg = /^(@avow-finance\/[^/]+)/.exec(specifier)?.[1] as string
        const entry = PUBLIC_PACKAGES.get(pkg)?.get(specifier)
        if (entry === undefined) {
          wrong.push(
            problemLine({
              page: page.path,
              line,
              problem: `${specifier} is no public package or export path`,
            }),
          )
          continue
        }
        const loaded = (await import(pathToFileURL(entry.js).href)) as Record<string, unknown>
        for (const { name, type } of names) {
          const exists = type ? declaresExport(entry.dts, name) : name in loaded
          if (!exists) {
            wrong.push(
              problemLine({ page: page.path, line, problem: `${specifier} exports no ${name}` }),
            )
          }
        }
      }
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it('shows only TypeScript that type-checks against the built packages', () => {
    const checked = checkSnippets(pages)
    report(
      'Code that calls something on a name nothing declares, so the call went unchecked. A given mark types it:',
      problemLines(checked.unchecked),
    )
    report(
      "Names the pages' code uses that nothing on the page declares, taken on trust as values:",
      problemLines(checked.trusted),
    )
    expect(problemLines(checked.problems)).toEqual([])
  }, 120_000)

  it('states what each mark says, with every figure a constant holds read from the constant', () => {
    report(
      'Guides that mark nothing yet, so only the checks every page gets hold them:',
      unmarkedGuides(pages),
    )
    expect(problemLines(markProblems(pages, constantNamed))).toEqual([])
  })

  it('lists as guides exactly the pages the site lists as guides', () => {
    expect([...GUIDES]).toEqual(guidesIn(readFileSync(DOCS_YML, 'utf8')))
  })

  it('writes no mark Fern would serve to an agent, at the Fern version the site pins', () => {
    // The stripping here was read from one version of Fern, so a new pin means reading it again.
    expect(JSON.parse(readFileSync(FERN_CONFIG, 'utf8')).version).toBe(FERN_STRIP_READ_AT)
    expect(
      problemLines(readPageTexts().flatMap(({ path, text }) => leakedMarks(path, text))),
    ).toEqual([])
  })

  it('says how much of what the pages show it read', () => {
    const blocks = pages.flatMap((page) =>
      page.blocks.filter((b) => b.kind === 'code').map((block) => ({ page: page.path, block })),
    )
    const read = (b: (typeof blocks)[number]) =>
      !isHypothetical(b.block) &&
      (/^(ts|typescript)$/.test(b.block.lang) ||
        b.block.marks.some((m) => m.kind === 'tool') ||
        (SHELLS.includes(b.block.lang) &&
          pageCommands(pages.find((p) => p.path === b.page) as DocPage).some(
            (c) => c.block === b.block,
          )))
    const skipped = blocks.filter((b) => !read(b))
    const c = commandCoverage(pages)
    const programs = Object.entries(c.otherPrograms)
      .sort((x, y) => y[1] - x[1])
      .map(([program, count]) => `${program} ${count}`)
    report('What the offline check read of the pages:', [
      `${blocks.length - skipped.length} of ${blocks.length} code blocks, the ones with an avow-sandbox line, TypeScript or a tool mark`,
      `${c.shellLinesRead} of ${c.shellLines} command lines in shell blocks, the avow-sandbox ones. The rest are other programs: ${programs.join(', ')}`,
      `${c.spansRead} of ${c.spans} code spans that hold an avow-sandbox command with their arguments. The rest only name a command`,
      `${c.inText} commands among other text, by their name and flags`,
    ])
    report(
      'Code blocks nothing read, by where they start and their language:',
      skipped.map(
        (b) => `fern/docs/pages/${b.page}:${b.block.line} ${b.block.lang || 'no language'}`,
      ),
    )
    // The counts move with the pages. This holds only that the check still reads something.
    expect(c.shellLinesRead).toBeGreaterThan(20)
    expect(blocks.length - skipped.length).toBeGreaterThan(20)
  })
})

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  commandProblem,
  HELP_COMMANDS,
  pageCommands,
  READERS,
} from '../test/docs-check/commands.js'
import { offlineResolve } from '../test/docs-check/live-facts.js'
import { readMarks, unmarkedGuides } from '../test/docs-check/marks.js'
import {
  type DocPage,
  GUIDES,
  isHypothetical,
  type Problem,
  problemLine,
  readPages,
  report,
} from '../test/docs-check/pages.js'
import {
  checkSnippets,
  declaresExport,
  PUBLIC_PACKAGES,
  snippetsOf,
} from '../test/docs-check/snippets.js'
import { toolProblems } from '../test/docs-check/tools.js'

/**
 * Holds every developer page to the package it documents, with nothing but the built packages.
 * Each `avow-sandbox` line is one the command line reads, with the flags and values its command
 * takes. Each tool a page names as an MCP tool is one the server lists, with arguments it takes.
 * Each block of TypeScript type-checks against the public packages. Each figure a page marks as
 * coming from a constant is the constant's.
 *
 * A page marks what it promises with comments the docs build drops, which `docs-check/pages.ts`
 * describes. A deliberately hypothetical example opts out with `{/* docs-check: hypothetical *\/}`
 * on the line before it, which covers the next code block, or the next paragraph or table up to a
 * blank line. Keep it rare, since an example nobody checks drifts.
 *
 * `docs.live.test.ts` is the other half: it runs the commands the pages mark against testnet and
 * reads the figures only testnet knows.
 */

const pages = readPages()

/** Problems as the lines a failing run prints, each naming its page and line. */
const lines = (problems: readonly Problem[]) => problems.map(problemLine)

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

/** The flags a page names in a sentence or a table, away from any command line. */
const flagWords = (page: DocPage): { line: number; flag: string }[] =>
  page.blocks
    .filter((block) => block.kind === 'prose' && !isHypothetical(block))
    .flatMap((block) =>
      block.lines.flatMap((content, at) =>
        [...content.matchAll(/`(--[a-z][a-z-]*)[^`]*`/g)].map((m) => ({
          line: block.line + at,
          flag: m[1] as string,
        })),
      ),
    )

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
    expect(lines(wrong)).toEqual([])
  })

  it('names in its sentences only flags the command line reads', () => {
    expect(FLAGS).toContain('--reserve')
    const wrong: Problem[] = []
    for (const page of pages) {
      for (const { line, flag } of flagWords(page)) {
        if (!FLAGS.has(flag)) {
          wrong.push({ page: page.path, line, problem: `Nothing reads the flag ${flag}` })
        }
      }
    }
    expect(lines(wrong)).toEqual([])
  })

  it('presents as MCP tools only tools the server lists, with arguments they take', () => {
    expect(lines(pages.flatMap(toolProblems))).toEqual([])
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
  })

  it('shows only TypeScript that type-checks against the built packages', () => {
    const checked = checkSnippets(pages)
    report(
      "Names the pages' code uses that nothing on the page declares, taken on trust:",
      lines(checked.trusted),
    )
    expect(lines(checked.problems)).toEqual([])
  }, 120_000)

  it('states what each mark says, with every figure a constant holds read from the constant', () => {
    const read = readMarks(pages, offlineResolve)
    report(
      'Guides that mark nothing yet, so only the checks every page gets hold them:',
      unmarkedGuides(pages),
    )
    expect(lines(read.problems)).toEqual([])
  })
})

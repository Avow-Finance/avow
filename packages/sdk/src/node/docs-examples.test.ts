import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HELP_ALL } from './help.js'
import { MCP_TOOLS } from './mcp.js'

/**
 * Holds every developer page to the package it documents. Each `avow-sandbox` line names a
 * command the full help describes, with flags the command line reads. Each tool a page names as an
 * MCP tool is one the server lists. Each `@avow-finance/*` import names a public package and
 * exports it has.
 *
 * A deliberately hypothetical example opts out with `{/* docs-check: hypothetical *\/}` on the
 * line before it, which covers the next code block, or the next paragraph or table up to a blank
 * line. Keep it rare, since an example nobody checks drifts.
 */

const ROOT = join(import.meta.dirname, '../../../..')
const PAGES = join(ROOT, 'fern/docs/pages')
const OPT_OUT = '{/* docs-check: hypothetical */}'

/** Every `.mdx` under the pages folder, by its path from there. */
function mdxFiles(dir: string, from = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = from ? `${from}/${entry.name}` : entry.name
    if (entry.isDirectory()) return mdxFiles(join(dir, entry.name), path)
    return entry.name.endsWith('.mdx') ? [path] : []
  })
}

/** A page split into the code blocks and the prose it checks, without what opted out. */
interface Page {
  readonly path: string
  readonly prose: string[]
  readonly code: string[]
}

function readPage(path: string): Page {
  const lines = readFileSync(join(PAGES, path), 'utf8').split('\n')
  const prose: string[] = []
  const code: string[] = []
  let fence: string | null = null
  let skipping: 'block' | 'paragraph' | null = null
  let armed = false
  for (const line of lines) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1]
    if (fence === null && marker !== undefined) {
      fence = marker
      skipping = armed ? 'block' : null
      armed = false
      continue
    }
    if (fence !== null) {
      if (line.trim().startsWith(fence)) {
        fence = null
        skipping = null
      } else if (skipping !== 'block') {
        code.push(line)
      }
      continue
    }
    if (line.trim() === OPT_OUT) {
      armed = true
      continue
    }
    if (line.trim() === '') {
      if (skipping === 'paragraph') skipping = null
      continue
    }
    if (armed) {
      skipping = 'paragraph'
      armed = false
    }
    if (skipping !== 'paragraph') prose.push(line)
  }
  return { path, prose, code }
}

const pages = mdxFiles(PAGES).sort().map(readPage)

// The command line.

/** Every command the full help describes, and `help`, which prints it. */
const COMMANDS = new Set([
  'help',
  ...[...HELP_ALL.matchAll(/^ {2}([a-z][a-z-]*)\s/gm)].map((m) => m[1] as string),
])

/** The commands whose second word names what they do, each with the words its help gives. */
const SUBCOMMANDS = new Map(
  ['offer', 'sell', 'mcp'].map((command) => {
    const start = HELP_ALL.search(new RegExp(`^ {2}${command}\\s`, 'm'))
    const rest = HELP_ALL.slice(start + command.length + 2)
    const block = rest.slice(0, rest.search(/^ {2}\S/m))
    return [command, new Set(block.match(/[a-z][a-z-]*/g))] as const
  }),
)

/** Every flag the command line's source reads, as a literal it compares an argument with. */
const FLAGS = (() => {
  const dir = import.meta.dirname
  const flags = new Set<string>()
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
    const source = readFileSync(join(dir, file), 'utf8')
    for (const m of source.matchAll(/['"`](--[a-z][a-z-]*)/g)) flags.add(m[1] as string)
  }
  return flags
})()

/** The words of each `avow-sandbox` command line in a piece of text, from the command on. */
function commandLines(text: string): string[][] {
  const found: string[][] = []
  for (const m of text.matchAll(/(?:^|[\s(])(?:npx\s+)?avow-sandbox(?:@\S+)?(?=\s|$)(.*)/g)) {
    const rest = (m[1] as string).split(/\s(?:\||&&|;|#|>|\|\|)\s|`/)[0] as string
    found.push(rest.trim().split(/\s+/).filter(Boolean))
  }
  return found
}

/** The command lines a page runs, from its code spans and its code blocks. */
function pageCommands(page: Page): string[][] {
  const spans = page.prose.flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]))
  // A shell line can carry on past a trailing backslash.
  const blocks = page.code.join('\n').replace(/\\\n\s*/g, ' ')
  return [...spans.flatMap((span) => commandLines(span as string)), ...commandLines(blocks)]
}

// The MCP server.

const TOOLS = new Set<string>(MCP_TOOLS.map((t) => t.name))
const NAME = '`[a-z][a-z_]*`'
const LIST = `(?:${NAME}(?:,? (?:and|or) |, ))*${NAME}`

/** The names a line presents as MCP tools: "the `x` tool", "tools `x` and `y`", "MCP server's `x`". */
function toolNames(line: string): string[] {
  const lists = [
    ...line.matchAll(new RegExp(`(${LIST}) tools?\\b`, 'g')),
    ...line.matchAll(new RegExp(`\\btools? (${LIST})`, 'g')),
    ...line.matchAll(new RegExp(`MCP server's (${LIST})`, 'g')),
  ]
  return lists.flatMap((m) =>
    [...(m[1] as string).matchAll(/`([a-z_]+)`/g)].map((n) => n[1] as string),
  )
}

/** The first column of every table a page heads with `| Tool |`. */
function toolTableNames(page: Page): string[] {
  const names: string[] = []
  let inTable = false
  for (const line of page.prose) {
    if (/^\| Tool \|/.test(line)) inTable = true
    else if (!line.startsWith('|')) inTable = false
    else if (inTable) {
      const name = /^\| `([a-z_]+)` \|/.exec(line)?.[1]
      if (name !== undefined) names.push(name)
    }
  }
  return names
}

// The packages.

interface PackageEntry {
  readonly js: string
  readonly dts: string
}

/** The public packages by name, each with the files every subpath it exports resolves to. */
const PACKAGES = (() => {
  const packages = new Map<string, Map<string, PackageEntry>>()
  const dir = join(ROOT, 'packages')
  for (const folder of readdirSync(dir)) {
    const file = join(dir, folder, 'package.json')
    if (!existsSync(file)) continue
    const json = JSON.parse(readFileSync(file, 'utf8'))
    if (json.private === true || !String(json.name).startsWith('@avow-finance/')) continue
    const entries = new Map<string, PackageEntry>()
    for (const [subpath, target] of Object.entries(json.exports ?? {})) {
      const pick = (key: 'default' | 'types'): string | undefined => {
        if (typeof target === 'string') return key === 'default' ? target : undefined
        const t = target as Record<string, unknown>
        const node = t.node as Record<string, string> | string | undefined
        if (typeof node === 'string') return key === 'default' ? node : (t[key] as string)
        return node?.[key] ?? (t[key] as string | undefined)
      }
      const js = pick('default')
      const dts = pick('types')
      if (js === undefined || dts === undefined || !js.endsWith('.js')) continue
      entries.set(subpath === '.' ? json.name : `${json.name}/${subpath.slice(2)}`, {
        js: join(dir, folder, js),
        dts: join(dir, folder, dts),
      })
    }
    packages.set(json.name, entries)
  }
  return packages
})()

/** One import a page's code makes from a package of ours, with its names and whether each is a type. */
interface Import {
  readonly specifier: string
  readonly names: { readonly name: string; readonly type: boolean }[]
}

function pageImports(page: Page): Import[] {
  const code = page.code.join('\n')
  return [
    ...code.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"](@avow-finance\/[^'"]+)['"]/g),
  ].map((m) => ({
    specifier: m[3] as string,
    names: (m[2] as string)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const type = m[1] !== undefined || part.startsWith('type ')
        const name = part.replace(/^type\s+/, '').split(/\s+as\s+/)[0] as string
        return { name, type }
      }),
  }))
}

/** Whether a declaration file, or one it re-exports from, exports a type or value by this name. */
function declares(file: string, name: string, seen = new Set<string>()): boolean {
  if (seen.has(file) || !existsSync(file)) return false
  seen.add(file)
  const text = readFileSync(file, 'utf8')
  const word = name.replace(/[$]/g, '\\$')
  const direct = new RegExp(
    `export\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:type|interface|class|function|const|let|enum)\\s+${word}\\b`,
  )
  if (direct.test(text)) return true
  for (const m of text.matchAll(
    /export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/g,
  )) {
    const listed = (m[1] as string).split(',').some((part) => {
      const words = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
      return (words[1] ?? words[0]) === name
    })
    if (listed) return true
  }
  for (const m of text.matchAll(/export\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
    const next = resolve(dirname(file), (m[1] as string).replace(/\.js$/, '.d.ts'))
    if (declares(next, name, seen)) return true
  }
  return false
}

describe('the developer pages', () => {
  it('finds the pages and what they show', () => {
    expect(pages.length).toBeGreaterThan(20)
    expect(pages.flatMap(pageCommands).length).toBeGreaterThan(20)
    expect(pages.flatMap(pageImports).length).toBeGreaterThan(5)
    expect(FLAGS).toContain('--reserve')
  })

  it('reads a type export through the files an entry re-exports', () => {
    const sdk = PACKAGES.get('@avow-finance/sdk')?.get('@avow-finance/sdk')
    expect(sdk).toBeDefined()
    expect(declares(sdk?.dts as string, 'SandboxAgent')).toBe(true)
    expect(declares(sdk?.dts as string, 'NoSuchExport')).toBe(false)
  })

  it('runs only commands the full help describes, with flags the command line reads', () => {
    const wrong: string[] = []
    for (const page of pages) {
      for (const words of pageCommands(page)) {
        const [command, ...rest] = words
        // A bare `avow-sandbox` names the package, and `<command>` stands for any.
        if (command === undefined || command.startsWith('<')) continue
        if (!command.startsWith('-') && !COMMANDS.has(command)) {
          wrong.push(`${page.path}: ${words.join(' ')} names no command`)
        }
        const sub = rest[0]
        const known = SUBCOMMANDS.get(command)
        if (known !== undefined && sub !== undefined && /^[a-z]/.test(sub) && !known.has(sub)) {
          wrong.push(`${page.path}: ${words.join(' ')} names no ${command} command ${sub}`)
        }
        for (const word of command.startsWith('-') ? words : rest) {
          const flag = /^--[a-z][a-z-]*/.exec(word)?.[0]
          if (flag !== undefined && !FLAGS.has(flag)) {
            wrong.push(`${page.path}: ${words.join(' ')} passes ${flag}, which nothing reads`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('presents as MCP tools only tools the server lists', () => {
    const wrong: string[] = []
    for (const page of pages) {
      const named = [...page.prose.flatMap(toolNames), ...toolTableNames(page)]
      for (const name of named) {
        if (!TOOLS.has(name)) wrong.push(`${page.path}: ${name}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('imports only packages and exports that exist', async () => {
    const wrong: string[] = []
    for (const page of pages) {
      for (const { specifier, names } of pageImports(page)) {
        const pkg = /^(@avow-finance\/[^/]+)/.exec(specifier)?.[1] as string
        const entry = PACKAGES.get(pkg)?.get(specifier)
        if (entry === undefined) {
          wrong.push(`${page.path}: ${specifier} is no public package or export path`)
          continue
        }
        const loaded = (await import(pathToFileURL(entry.js).href)) as Record<string, unknown>
        for (const { name, type } of names) {
          const exists = type ? declares(entry.dts, name) : name in loaded
          if (!exists) wrong.push(`${page.path}: ${specifier} exports no ${name}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })
})

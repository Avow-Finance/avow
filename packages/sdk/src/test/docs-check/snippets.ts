import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { type Block, type DocPage, isHypothetical, type Problem } from './pages.js'

/**
 * Type-checks the TypeScript a page shows against the packages as they're built, with the
 * settings the packages themselves compile under.
 *
 * Each code block is a module of its own. A block that uses a name an earlier block on its page
 * declares is checked with that block before it, as a reader who follows the page has it. A
 * `given` mark puts a declaration before a block, which is how a page types a name the reader
 * brings. A name nothing declares is taken on trust, as `any`, and listed, unless a public package
 * exports it, when the block has left its import out. Where the block calls something on such a
 * name, that call and its arguments go unchecked, and the list says so.
 */

const SDK = join(import.meta.dirname, '../../..')
const PACKAGES_DIR = join(SDK, '..')
const TSC = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
)

/**
 * What a reader's project compiles under: strict, as Node resolves modules, and no stricter. The
 * packages' own settings also refuse an index that may be missing, which a page's example needn't
 * guard against to be right.
 */
const READER_OPTIONS = {
  target: 'ES2023',
  lib: ['ES2023'],
  module: 'NodeNext',
  moduleResolution: 'NodeNext',
  strict: true,
  skipLibCheck: true,
  types: ['node'],
  noEmit: true,
}

/** The name a diagnostic says nothing in scope declares, or undefined for any other diagnostic. */
const missingName = (message: string): string | undefined =>
  /^(?:Cannot find name|No value exists in scope for the shorthand property) '([A-Za-z_$][\w$]*)'/.exec(
    message,
  )?.[1]

/** One export path of a public package, with the files Node and the type checker load for it. */
export interface PackageEntry {
  js: string
  dts: string
}

/** The public packages by name, each with the files every subpath it exports resolves to. */
export const PUBLIC_PACKAGES: ReadonlyMap<string, ReadonlyMap<string, PackageEntry>> = (() => {
  const packages = new Map<string, Map<string, PackageEntry>>()
  for (const folder of readdirSync(PACKAGES_DIR)) {
    const file = join(PACKAGES_DIR, folder, 'package.json')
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
        js: join(PACKAGES_DIR, folder, js),
        dts: join(PACKAGES_DIR, folder, dts),
      })
    }
    packages.set(json.name, entries)
  }
  return packages
})()

/** A block of TypeScript a page shows, with the page it's on. */
export interface Snippet {
  page: string
  block: Block
}

const isTypeScript = (block: Block) =>
  block.kind === 'code' && (block.lang === 'ts' || block.lang === 'typescript')

/** Every block of TypeScript the pages show, in the order a reader meets them. */
export const snippetsOf = (pages: readonly DocPage[]): Snippet[] =>
  pages.flatMap((page) =>
    page.blocks
      .filter((block) => isTypeScript(block) && !isHypothetical(block))
      .map((block) => ({ page: page.path, block })),
  )

/** Whether a block declares a name at its top level, as a value later blocks can use. */
const declares = (block: Block, name: string): boolean =>
  block.lines.some((line) =>
    new RegExp(
      `^(?:export\\s+)?(?:(?:const|let|var|class|(?:async\\s+)?function)\\s+${name}\\b|(?:const|let|var)\\s+[{[][^=]*\\b${name}\\b)`,
    ).test(line),
  )

/** One diagnostic the type checker printed, by the file and line it names. */
interface Diagnostic {
  file: string
  line: number
  code: number
  message: string
}

/** The diagnostics in the type checker's plain output, one to a line. */
export function readDiagnostics(output: string): Diagnostic[] {
  return [...output.matchAll(/^(.+?)\((\d+),\d+\): error TS(\d+): (.*)$/gm)].map((m) => ({
    file: (m[1] as string).split(/[\\/]/).at(-1) as string,
    line: Number(m[2]),
    code: Number(m[3]),
    message: m[4] as string,
  }))
}

/** Runs the type checker over a folder of modules, and answers with what it printed. */
function typeCheck(dir: string): string {
  try {
    return execFileSync(
      process.execPath,
      [TSC, '-p', join(dir, 'tsconfig.json'), '--pretty', 'false'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string }
    const output = `${failed.stdout ?? ''}${failed.stderr ?? ''}`
    // A run that printed no diagnostic didn't get as far as checking, so nothing was held.
    if (readDiagnostics(output).length === 0) {
      throw new Error(`The type checker didn't run over the pages' code: ${output}`)
    }
    return output
  }
}

/** Whether a declaration file, or one it re-exports from, exports a type or value by this name. */
export function declaresExport(file: string, name: string, seen = new Set<string>()): boolean {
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
    if (declaresExport(next, name, seen)) return true
  }
  return false
}

/** The public package whose main entry exports this name, or null when none does. */
function exportedBy(name: string): string | null {
  for (const [pkg, entries] of PUBLIC_PACKAGES) {
    const entry = entries.get(pkg)
    if (entry && declaresExport(entry.dts, name)) return pkg
  }
  return null
}

export interface SnippetCheck {
  problems: Problem[]
  /** Names a block uses that nothing declares, which the check took on trust as values. */
  trusted: Problem[]
  /** Names taken on trust that a block calls something on, so those calls went unchecked. */
  unchecked: Problem[]
  /** How many blocks of TypeScript were type-checked. */
  blocks: number
}

/** The declarations a page's `given` marks put before a block, one line each. */
const givenFor = (block: Block): string[] =>
  block.marks.flatMap((mark) => (mark.kind === 'given' ? [mark.code] : []))

/** The most times the blocks are checked again with what earlier blocks declare before them. */
const ROUNDS = 4

/** Type-checks every block of TypeScript the pages show. */
export function checkSnippets(pages: readonly DocPage[]): SnippetCheck {
  const snippets = snippetsOf(pages)
  // Inside the package's own node_modules, so nothing lints it, git ignores it and a module in it
  // resolves what the package itself resolves.
  mkdirSync(join(SDK, 'node_modules'), { recursive: true })
  const dir = mkdtempSync(join(SDK, 'node_modules', '.docs-check-'))
  try {
    const paths: Record<string, string[]> = {}
    for (const entries of PUBLIC_PACKAGES.values()) {
      for (const [specifier, entry] of entries) paths[specifier] = [entry.dts]
    }
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { ...READER_OPTIONS, paths },
        include: ['*.ts'],
      }),
    )
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    // Each snippet with the earlier blocks checked before it and the names it takes on trust.
    const built = snippets.map((snippet, at) => ({
      snippet,
      file: `snippet-${at}.ts`,
      before: [] as Block[],
      trusted: new Set<string>(),
    }))
    const offsetOf = (b: (typeof built)[number]) =>
      givenFor(b.snippet.block).length +
      b.before.reduce((lines, block) => lines + givenFor(block).length + block.lines.length, 0)
    let diagnostics: Diagnostic[] = []
    for (let round = 0; round < ROUNDS; round++) {
      for (const b of built) {
        writeFileSync(
          join(dir, b.file),
          [
            ...b.before.flatMap((block) => [...givenFor(block), ...block.lines]),
            ...givenFor(b.snippet.block),
            ...b.snippet.block.lines,
            'export {}',
            ...[...b.trusted].map((name) => `declare const ${name}: any`),
          ].join('\n'),
        )
      }
      diagnostics = readDiagnostics(typeCheck(dir))
      let changed = false
      for (const d of diagnostics) {
        const missing = missingName(d.message)
        const b = built.find((x) => x.file === d.file)
        if (!missing || !b || b.trusted.has(missing)) continue
        // The nearest earlier block on the page that declares it is checked before this one.
        const declaring = snippets
          .filter((s) => s.page === b.snippet.page && s.block.line < b.snippet.block.line)
          .map((s) => s.block)
          .reverse()
          .find((block) => declares(block, missing))
        if (declaring) {
          if (b.before.includes(declaring)) continue
          b.before = [...b.before, declaring].sort((x, y) => x.line - y.line)
        } else if (exportedBy(missing) === null) b.trusted.add(missing)
        else continue
        changed = true
      }
      if (!changed) break
    }
    const problems: Problem[] = []
    const trusted: Problem[] = []
    const unchecked: Problem[] = []
    for (const b of built) {
      const { page, block } = b.snippet
      const text = block.lines.join('\n')
      for (const name of b.trusted) {
        // A call on a name of no type is a call nothing checked.
        const called = new RegExp(`(?<![\\w$.])${name.replace(/[$]/g, '\\$')}\\s*[.(]`).test(text)
        ;(called ? unchecked : trusted).push({
          page,
          line: block.line,
          problem: called
            ? `${name} is declared nowhere, so what the code calls on it went unchecked`
            : `${name} is declared nowhere on the page`,
        })
      }
      const offset = offsetOf(b)
      for (const d of diagnostics) {
        // What an earlier block gets wrong is said where that block is checked on its own.
        if (d.file !== b.file || d.line <= offset || d.line > offset + block.lines.length) continue
        const missing = missingName(d.message)
        const from = missing ? exportedBy(missing) : null
        problems.push({
          page,
          line: block.line + d.line - offset - 1,
          problem: from
            ? `The code uses ${missing} without importing it from ${from}`
            : `The code doesn't type-check: ${d.message}`,
        })
      }
    }
    return { problems, trusted, unchecked, blocks: snippets.length }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Words that say no money is held, or that nothing was booked, in any order this SDK uses them. */
const SAYS_NOTHING_HELD =
  /\b(?:nothing|no money|no reserve|none)\b[^.`'"]{0,45}\b(?:reserved|reserve|held|booked)\b|\b(?:reserved|reserves|booked|books|holds?) nothing\b/i

/** Each piece of a source file's code that says so, with its comments left out. */
export function moneySentences(text: string): string[] {
  const code = text
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
    .map((line) => line.replace(/\s\/\/ .*$/, ''))
  return code.flatMap((line) => {
    const piece = new RegExp(`[^.\`]{0,60}(?:${SAYS_NOTHING_HELD.source})`, 'gi')
    return [...line.matchAll(piece)].map((m) => m[0].trim())
  })
}

/** Every source file of the SDK but its tests and what only tests use, by its path from `src`. */
export function sourceFiles(src: string): { file: string; text: string }[] {
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((path) => join(src, path))
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path) => ({
      file: relative(src, path).replaceAll('\\', '/'),
      text: readFileSync(path, 'utf8'),
    }))
    .filter(({ file }) => !file.startsWith('test/'))
}

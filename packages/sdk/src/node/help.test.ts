import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HELP, HELP_ALL, helpFor } from './help.js'

/** Every command `cli.ts` runs, read from its source, so a new one can't miss either help. */
const COMMANDS = (() => {
  const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
  const named = [...source.matchAll(/args\[0\] === '([a-z-]+)'/g)].map((m) => m[1] as string)
  const chapters = [...source.matchAll(/command !== '([a-z]+)'/g)].map((m) => m[1] as string)
  return [...new Set([...named, ...chapters])].sort()
})()

describe('the help', () => {
  it('reads every command the command line runs', () => {
    expect(COMMANDS).toEqual(
      expect.arrayContaining(['connect', 'mcp', 'loop', 'verify', 'top-up', 'start', 'counter']),
    )
    expect(COMMANDS.length).toBeGreaterThanOrEqual(18)
  })

  it('names every command in the short help, and describes each in the full one', () => {
    for (const command of COMMANDS) {
      expect(HELP, command).toMatch(new RegExp(`(^|[\\s,:])${command}([\\s,.]|$)`, 'm'))
      expect(HELP_ALL, command).toMatch(new RegExp(`^  ${command}\\s`, 'm'))
    }
  })

  it('keeps the short help to a screen, with the first-hour commands first', () => {
    expect(HELP.split('\n').length).toBeLessThanOrEqual(24)
    const startHere = HELP.slice(HELP.indexOf('Start here'), HELP.indexOf('Also here'))
    for (const command of ['connect', 'mcp add', 'loop', 'verify', 'top-up']) {
      expect(startHere).toContain(`  ${command} `)
    }
    expect(HELP).toContain('help --all')
    expect(HELP).toContain('Nothing here moves real money.')
  })

  it('keeps every line of both helps inside a 100 column terminal', () => {
    for (const line of [...HELP.split('\n'), ...HELP_ALL.split('\n')]) {
      expect(line.length, line).toBeLessThanOrEqual(100)
    }
  })

  it('gives the short help for help, --help and -h, and the full one with --all', () => {
    for (const asked of ['help', '--help', '-h']) {
      expect(helpFor([asked])).toBe(HELP)
      expect(helpFor([asked, '--all'])).toBe(HELP_ALL)
    }
  })

  it('gives no help for a command line that asks for none', () => {
    expect(helpFor([])).toBeNull()
    expect(helpFor(['connect', '--help'])).toBeNull()
    expect(helpFor(['--provider', 'local'])).toBeNull()
  })
})

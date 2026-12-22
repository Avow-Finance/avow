import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { commandHelp, HELP, HELP_ALL, printedOnly } from './help.js'
import { ANSWER_FIRM_QUOTES_FLAG } from './listen.js'

/** Every command `cli.ts` runs, read from its source, so a new one can't miss either help. */
const COMMANDS = (() => {
  const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
  const named = [...source.matchAll(/args\[0\] === '([a-z-]+)'/g)].map((m) => m[1] as string)
  const chapters = [...source.matchAll(/command !== '([a-z]+)'/g)].map((m) => m[1] as string)
  // `--agent` is the choice of an agent before a command, which names no command itself.
  return [...new Set([...named, ...chapters])].filter((c) => c !== '--agent').sort()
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
      expect(printedOnly([asked], '1.2.3')).toBe(HELP)
      expect(printedOnly([asked, '--all'], '1.2.3')).toBe(HELP_ALL)
      expect(printedOnly([asked, 'want'], '1.2.3')).toBe(commandHelp('want'))
    }
  })

  it('gives the version for --version and -v, and from a chosen agent too', () => {
    for (const asked of [
      ['--version'],
      ['-v'],
      ['--agent', 'buyer', '--version'],
      ['want', '--version'],
      ['--dir', '/work', 'offer', 'list', '-v'],
    ]) {
      expect(printedOnly(asked, '1.2.3')).toBe('1.2.3')
    }
  })

  it('prints nothing for a command line that asks for neither, or names no command', () => {
    for (const args of [[], ['connect'], ['--provider', 'local'], ['nonsense', '--help']]) {
      expect(printedOnly(args, '1.2.3'), args.join(' ')).toBeNull()
    }
  })

  it("gives each command's own help and no other command's, wherever --help or -h stands", () => {
    for (const command of COMMANDS) {
      const help = commandHelp(command) as string
      expect(help, command).toMatch(new RegExp(`^avow-sandbox ${command}\\n\\n  ${command}\\s`))
      const described = [...help.matchAll(/^ {2}([a-z][a-z-]*)\s/gm)].map((m) => m[1])
      expect(described, command).toEqual([command])
      for (const line of help.split('\n')) expect(line.length, line).toBeLessThanOrEqual(100)
      for (const args of [
        [command, '--help'],
        [command, '-h'],
        [command, 'status', '--quantity', '1', '--help'],
        ['--agent', 'buyer', command, '--help'],
        ['--dir', '/work', command, '-h'],
      ]) {
        expect(printedOnly(args, '1.2.3'), args.join(' ')).toBe(help)
      }
    }
    expect(printedOnly(['--scripted', '--help'], '1.2.3')).toBe(commandHelp('start'))
  })

  it("names every flag a command's own file reads", () => {
    const files: Record<string, string[]> = {
      connect: ['connect.ts'],
      loop: ['loop.ts'],
      want: ['want.ts', 'want-command.ts'],
      order: ['mailbox.ts'],
      'ask-to-change': ['ask-to-change.ts'],
      'ask-to-sell': ['guided-setup.ts'],
      sell: ['sell-setup.ts'],
      'sell-loop': ['sell-loop.ts'],
      verify: ['verify.ts'],
      sales: ['sales.ts'],
      init: ['agent-commands.ts'],
      negotiate: ['thread-commands.ts'],
    }
    for (const [command, own] of Object.entries(files)) {
      const read = own.map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).join()
      for (const [, flag] of read.matchAll(/'(--[a-z-]+)'/g)) {
        expect(commandHelp(command), `${command} ${flag}`).toContain(flag)
      }
    }
    expect(commandHelp('listen')).toContain(ANSWER_FIRM_QUOTES_FLAG)
  })
})

describe('the built command line asked for help or its version', () => {
  const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node')
  const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    .version as string
  const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'avow-help-')))
  /** Runs a built command in an empty folder with an empty home, and lists what it left in both. */
  const run = (file: string, args: string[]) => {
    const [home, cwd] = [temp(), temp()]
    const done = spawnSync(process.execPath, [join(DIST, file), ...args], {
      cwd,
      env: { ...process.env, HOME: home, USERPROFILE: home, AVOW_AGENT: '' },
      input: '',
      encoding: 'utf8',
    })
    return { ...done, left: [...readdirSync(home), ...readdirSync(cwd)] }
  }

  it("prints every command's own help, and does and writes nothing", () => {
    for (const command of COMMANDS) {
      const done = run('cli.js', [command, '--help'])
      expect(done.stdout, command).toBe(`${commandHelp(command)}\n`)
      expect([done.status, done.stderr, done.left], command).toEqual([0, '', []])
    }
  }, 180_000)

  it("prints this release's version, from the server's command too", () => {
    for (const [file, flag] of [
      ['cli.js', '--version'],
      ['cli.js', '-v'],
      ['mcp.js', '--version'],
    ] as const) {
      const done = run(file, [flag])
      expect([done.status, done.stdout, done.stderr, done.left]).toEqual([
        0,
        `${VERSION}\n`,
        '',
        [],
      ])
    }
    const after = run('cli.js', ['want', '--version'])
    expect([after.status, after.stdout, after.left]).toEqual([0, `${VERSION}\n`, []])
    expect(run('mcp.js', ['--help']).stdout).toBe(`${commandHelp('mcp')}\n`)
  }, 60_000)
})

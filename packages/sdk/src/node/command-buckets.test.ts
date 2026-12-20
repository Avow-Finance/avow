import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { folderHoldsAgent } from './agent-home.js'
import { bucketOf, COMMAND_BUCKETS, noAgentChosen } from './command-buckets.js'
import { addRefusal } from './mcp.js'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node')

/** A folder of its own, with its real path, so no test touches the real home folder. */
const temp = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)))

/** A home folder with a named agent made for each name. */
function homeWith(...names: string[]): string {
  const home = temp('avow-home-')
  for (const name of names) mkdirSync(join(home, '.avow', 'agents', name), { recursive: true })
  return home
}

/** Every command `cli.ts` runs, read from its source, so a new one can't miss a bucket. */
const COMMANDS = (() => {
  const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
  const named = [...source.matchAll(/args\[0\] === '([a-z-]+)'/g)].map((m) => m[1] as string)
  const chapters = [...source.matchAll(/command !== '([a-z]+)'/g)].map((m) => m[1] as string)
  // `--agent` is the choice of an agent before a command, which names no command itself.
  return [...new Set([...named, ...chapters])].filter((c) => c !== '--agent').sort()
})()

const ACTS = Object.entries(COMMAND_BUCKETS)
  .filter(([, bucket]) => bucket === 'acts')
  .map(([command]) => command)

describe('which commands may make an agent', () => {
  it('puts every command the command line runs in a bucket', () => {
    expect(COMMANDS.length).toBeGreaterThanOrEqual(30)
    for (const command of COMMANDS) expect(Object.keys(COMMAND_BUCKETS), command).toContain(command)
  })

  it('lets only connect, set-up, init and agent make an agent where none was chosen', () => {
    const creates = Object.entries(COMMAND_BUCKETS)
      .filter(([, bucket]) => bucket === 'creates')
      .map(([command]) => command)
    expect(creates.sort()).toEqual(['agent', 'connect', 'init', 'set-up'])
  })

  it('runs help, verify and test-sellers with no agent at all', () => {
    for (const command of ['help', '--help', '-h', 'verify', 'test-sellers']) {
      expect(bucketOf([command]), command).toBe('free')
    }
  })

  it('leaves the runner and the MCP server to choose for themselves', () => {
    for (const args of [[], ['--scripted'], ['start'], ['job'], ['fresh'], ['mcp', 'add']]) {
      expect(bucketOf(args), args.join(' ')).toBe('own')
    }
  })

  it('knows no bucket for a word that names no command, which keeps its own refusal', () => {
    expect(bucketOf(['nonsense'])).toBeNull()
    expect(noAgentChosen(['nonsense'], {}, temp('avow-work-'), homeWith())).toBeNull()
  })
})

describe('a command that acts with nothing choosing its agent', () => {
  it('stops every command that acts, with init when there is no main agent', () => {
    const work = temp('avow-work-')
    const home = homeWith()
    for (const command of ACTS) {
      const words = noAgentChosen([command], {}, work, home)
      expect(words, command).not.toBeNull()
      const lines = (words as string).split('\n')
      expect(lines).toHaveLength(3)
      expect(lines[0]).toBe(
        `No agent is named and ${work} keeps none in .avow, so ${command} stops before it makes one.`,
      )
      expect(lines[1]).toBe(
        `For your main agent and budget, run npx avow-sandbox init, then npx avow-sandbox --agent agent ${command}.`,
      )
      expect(lines[2]).toBe(
        `For an agent just for this project, run npx avow-sandbox agent create <name> (or init --name <name>), then npx avow-sandbox --agent <name> ${command}.`,
      )
    }
  })

  it('points to the main agent only when it exists', () => {
    const words = noAgentChosen(
      ['offer', 'search', '--query', 'H100 hours'],
      {},
      temp('avow-work-'),
      homeWith('agent'),
    )
    expect(words).toContain(
      "For your main agent and budget, use npx avow-sandbox --agent agent offer search --query 'H100 hours'.",
    )
    expect(words).not.toContain('npx avow-sandbox init,')
  })

  it('goes on with AVOW_AGENT, or with an agent kept in the working folder', () => {
    const work = temp('avow-work-')
    const home = homeWith()
    expect(noAgentChosen(['loop'], { AVOW_AGENT: 'buyer' }, work, home)).toBeNull()
    mkdirSync(join(work, '.avow'))
    expect(noAgentChosen(['loop'], {}, work, home)).toBeNull()
  })

  it('never reads a folder above the working one', () => {
    const parent = temp('avow-parent-')
    mkdirSync(join(parent, '.avow'))
    const child = join(parent, 'project')
    mkdirSync(child)
    expect(folderHoldsAgent(child, homeWith())).toBe(false)
    expect(noAgentChosen(['top-up'], {}, child, homeWith())).not.toBeNull()
  })

  it("reads the home folder's .avow as an agent only when it holds an agent's own records", () => {
    const home = homeWith('agent')
    writeFileSync(join(home, '.avow', '.gitignore'), '*\n')
    expect(folderHoldsAgent(home, home)).toBe(false)
    expect(noAgentChosen(['loop'], {}, home, home)).not.toBeNull()
    // An agent made in the home folder before names keeps working there.
    writeFileSync(join(home, '.avow', 'agent.json'), '{}')
    expect(folderHoldsAgent(home, home)).toBe(true)
    expect(noAgentChosen(['loop'], {}, home, home)).toBeNull()
  })

  it('stops nothing that makes an agent, needs none or chooses for itself', () => {
    const work = temp('avow-work-')
    const home = homeWith()
    for (const command of [
      'connect',
      'set-up',
      'init',
      'agent',
      'verify',
      'help',
      'mcp',
      'start',
    ]) {
      expect(noAgentChosen([command], {}, work, home), command).toBeNull()
    }
  })
})

describe('mcp add with nothing choosing its agent', () => {
  it('adds nothing for a folder that keeps no agent, and names the client in each line', () => {
    const work = temp('avow-work-')
    const words = addRefusal('claude-code', work, homeWith())
    expect(words).toBe(
      [
        `mcp add gives a client the agent kept in this folder's .avow, and ${work} keeps none, so it adds nothing.`,
        'For your main agent and budget, run npx avow-sandbox init claude-code.',
        'For an agent just for this project, run npx avow-sandbox init --name <name> claude-code.',
      ].join('\n'),
    )
    expect(addRefusal('config', work, homeWith('agent'))).toContain(
      'For your main agent and budget, use npx avow-sandbox agent use agent config.',
    )
  })

  it('goes on for a folder that keeps an agent, or one a leading --dir chose', () => {
    const work = temp('avow-work-')
    expect(addRefusal('cursor', work, homeWith(), true)).toBeNull()
    mkdirSync(join(work, '.avow'))
    expect(addRefusal('cursor', work, homeWith())).toBeNull()
  })
})

describe('the built command line in a folder with no agent', () => {
  const CLI = join(DIST, 'cli.js')
  const run = (file: string, args: string[], home: string, cwd: string) =>
    spawnSync(process.execPath, [file, ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        AVOW_AGENT: '',
        AVOW_SANDBOX_NO_OPEN: '1',
        AVOW_NO_BROWSER: '1',
      },
      input: '',
      encoding: 'utf8',
    })

  it('stops each command that acts, and writes nothing anywhere', () => {
    const lines = [
      ['loop'],
      ['top-up'],
      ['sales'],
      ['sell-loop'],
      ['offer', 'search', '--budget', '10'],
      ['want', '--what', 'H100 hour', '--quantity', '1', '--max-total', '10'],
      ['mcp', 'add', 'claude-code'],
      ['mcp', 'add', 'config'],
    ]
    for (const args of lines) {
      const home = homeWith()
      const work = temp('avow-work-')
      const done = run(CLI, args, home, work)
      expect(done.status, args.join(' ')).toBe(1)
      expect(done.stderr, args.join(' ')).toContain('For an agent just for this project')
      expect(done.stdout, args.join(' ')).toBe('')
      expect(existsSync(join(work, '.avow')), args.join(' ')).toBe(false)
      expect(existsSync(join(home, '.avow', 'agents', 'agent')), args.join(' ')).toBe(false)
    }
  }, 60_000)

  it('runs help and verify with no agent, and makes none', () => {
    const home = homeWith()
    const work = temp('avow-work-')
    expect(run(CLI, ['help'], home, work).status).toBe(0)
    // A link that doesn't parse is refused before anything reads the chain.
    const verify = run(CLI, ['verify', 'https://example.invalid/#verify=x'], home, work)
    expect(verify.stdout).toContain('message.invalid')
    expect(existsSync(join(work, '.avow'))).toBe(false)
    expect(existsSync(join(home, '.avow'))).toBe(false)
  })

  it('acts as before once a leading --dir chooses the folder', () => {
    const home = homeWith()
    const work = temp('avow-work-')
    const done = run(CLI, ['--dir', work, 'sales'], home, home)
    expect(done.status, done.stderr).toBe(0)
  })

  it('starts no MCP server where nothing chose an agent, and makes none', () => {
    const home = homeWith('agent')
    const work = temp('avow-work-')
    const served = run(join(DIST, 'mcp.js'), [], home, work)
    expect(served.status).toBe(1)
    expect(served.stdout).toBe('')
    expect(served.stderr).toContain('no --agent and no --dir')
    expect(served.stderr).toContain('npx avow-sandbox agent use agent <client>')
    expect(existsSync(join(work, '.avow'))).toBe(false)
  })
})

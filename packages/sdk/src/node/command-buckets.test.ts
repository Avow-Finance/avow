import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { folderHoldsAgent } from './agent-home.js'
import {
  addRefusal,
  bucketOf,
  COMMAND_BUCKETS,
  noAgentChosen,
  onlyReads,
} from './command-buckets.js'
import { serverPlace } from './mcp.js'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node')

/** A folder of its own, with its real path, so no test touches the real home folder. */
const temp = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)))

/** A home folder with a named agent made for each name. */
function homeWith(...names: string[]): string {
  const home = temp('avow-home-')
  for (const name of names) mkdirSync(join(home, '.avow', 'agents', name), { recursive: true })
  return home
}

const CLI_SOURCE = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')

/** Every command `cli.ts` runs, read from its source, so a new one can't miss a bucket. */
const COMMANDS = (() => {
  const named = [...CLI_SOURCE.matchAll(/args\[0\] === '([a-z-]+)'/g)].map((m) => m[1] as string)
  const chapters = [...CLI_SOURCE.matchAll(/command !== '([a-z]+)'/g)].map((m) => m[1] as string)
  // `--agent` is the choice of an agent before a command, which names no command itself.
  return [...new Set([...named, ...chapters])].filter((c) => c !== '--agent').sort()
})()

/**
 * The uses of the first word in `cli.ts` that dispatch no command, each written out whole. Any
 * other use, such as a switch or a lookup that a new command could ride on, fails the test below
 * until it's listed here and its commands have a bucket.
 */
const OTHER_USES = [
  "args[0] === '--agent' ? (args[2] ?? '<command>') : (args[0] ?? '<command>')",
  "args[0] === '--agent'",
  'readThen(args[0], args.slice(1))',
  '{ tender: tenderCommand, auction: auctionCommand, bid: bidCommand }[args[0]]',
  "!args[0] || args[0].startsWith('--') ? 'start' : args[0]",
  'args[0] === command',
  'noCommandWords(args[0])',
  'args[0] === DIR_FLAG',
]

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
    for (const command of ['help', '--help', '-h', '--version', '-v', 'verify', 'test-sellers']) {
      expect(bucketOf([command]), command).toBe('free')
    }
  })

  it('leaves the runner and the MCP server to choose for themselves', () => {
    for (const args of [[], ['--scripted'], ['start'], ['job'], ['fresh'], ['mcp', 'add']]) {
      expect(bucketOf(args), args.join(' ')).toBe('own')
    }
  })

  it('reads the first word in cli.ts only to dispatch a command it buckets', () => {
    let rest = CLI_SOURCE
    for (const use of OTHER_USES) rest = rest.replaceAll(use, '')
    for (const match of rest.matchAll(/args\[0\] === '([a-z-]+)'/g)) {
      expect(Object.keys(COMMAND_BUCKETS), match[0]).toContain(match[1])
    }
    rest = rest.replaceAll(/args\[0\] === '[a-z-]+'/g, '')
    expect(rest.match(/.*args\[0\].*/g) ?? []).toEqual([])
    // Nor does it take the first word under another name.
    expect(CLI_SOURCE.match(/const \[\w+\] = (args|given)\b/g) ?? []).toEqual([
      'const [first] = args',
    ])
  })

  it('stops a word that names no command by default', () => {
    expect(bucketOf(['nonsense'])).toBe('unknown')
    expect(noAgentChosen(['nonsense'], {}, temp('avow-work-'), homeWith())).not.toBeNull()
  })
})

describe('a command that acts with nothing choosing its agent', () => {
  it('stops every command that acts, and says how to make the main agent when there is none', () => {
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
        `For your main agent, run npx avow-sandbox agent create agent, then npx avow-sandbox --agent agent ${command}.`,
      )
      expect(lines[2]).toBe(
        `For an agent just for this project, run npx avow-sandbox agent create <name> (or init --name <name>), then npx avow-sandbox --agent <name> ${command}.`,
      )
    }
  })

  it('says a command that only reads has no agent to read, and makes no claim of making one', () => {
    const work = temp('avow-work-')
    for (const command of ['sales', 'thread']) {
      const words = noAgentChosen([command], {}, work, homeWith()) as string
      expect(words.split('\n')[0]).toBe(
        `No agent is named and ${work} keeps none in .avow, so ${command} has no agent to read.`,
      )
      expect(words).not.toContain('makes one')
    }
  })

  it('says the read forms of offer, tender, auction and bid have no agent to read', () => {
    const work = temp('avow-work-')
    const reads = [
      ['offer', 'list'],
      ['offer', 'listed-with-avow'],
      ['offer', 'search', '--budget', '10'],
      ['tender', '0xabc'],
      ['auction', '0xabc'],
      ['bid', '0xabc'],
    ]
    for (const args of reads) {
      expect(onlyReads(args), args.join(' ')).toBe(true)
      expect(noAgentChosen(args, {}, work, homeWith()), args.join(' ')).toContain(
        `so ${args[0]} has no agent to read.`,
      )
    }
    const acts = [
      ['offer', 'publish'],
      ['tender', '--quantity', '1'],
      ['tender', '0xabc', '--order'],
      ['bid', '0xabc', '--price', '1'],
      ['bid', '0xabc', '--decline'],
      ['auction', '--units', '1'],
      ['loop'],
    ]
    for (const args of acts) {
      expect(onlyReads(args), args.join(' ')).toBe(false)
      expect(noAgentChosen(args, {}, work, homeWith()), args.join(' ')).toContain(
        'stops before it makes one',
      )
    }
  })

  it('tells a folder create-avow-agent made to run npm start first', () => {
    const work = temp('avow-work-')
    writeFileSync(join(work, 'business.ts'), 'export default {}')
    writeFileSync(join(work, 'agent.ts'), '')
    const words = noAgentChosen(['loop'], {}, work, homeWith('agent')) as string
    expect(words.split('\n')).toEqual([
      `No agent is named and ${work} keeps none in .avow, so loop stops before it makes one.`,
      "Run npm start here first, which sets up this folder's business and its agent, then run npx avow-sandbox loop again.",
    ])
  })

  it('points to the main agent only when it exists', () => {
    const words = noAgentChosen(
      ['offer', 'search', '--query', 'H100 hours'],
      {},
      temp('avow-work-'),
      homeWith('agent'),
    )
    expect(words).toContain(
      "For your main agent, use npx avow-sandbox --agent agent offer search --query 'H100 hours'.",
    )
    expect(words).not.toContain('npx avow-sandbox init,')
  })

  it('names an agent the person has when none is named agent, which init makes for no client with one', () => {
    const work = temp('avow-work-')
    const one = noAgentChosen(['loop'], {}, work, homeWith('buyer')) as string
    expect(one).toContain('For your agent named buyer, use npx avow-sandbox --agent buyer loop.')
    expect(one).not.toContain('--agent agent')
    const two = noAgentChosen(['loop'], {}, work, homeWith('buyer', 'seller')) as string
    expect(two).toContain('--agent buyer loop. You have buyer, seller.')
    expect(addRefusal('codex', work, homeWith('buyer'))).toContain(
      'For your agent named buyer, use npx avow-sandbox agent use buyer codex.',
    )
  })

  it('goes on with AVOW_AGENT, or with an agent kept in the working folder', () => {
    const work = temp('avow-work-')
    const home = homeWith('buyer')
    expect(noAgentChosen(['loop'], { AVOW_AGENT: 'buyer' }, work, home)).toBeNull()
    // A name no agent was made under is refused, as chosenAgentPlace refuses it.
    expect(() => noAgentChosen(['loop'], { AVOW_AGENT: 'buyr' }, work, home)).toThrow(
      "There's no agent called buyr",
    )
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

/** The home folder as given, and the same folder reached through a link, as HOME may name it. */
function bothHomes(...names: string[]): { real: string; given: string }[] {
  const real = homeWith(...names)
  const given = join(temp('avow-link-'), 'home')
  symlinkSync(real, given)
  return [
    { real, given: real },
    { real, given },
  ]
}

describe('connect and set-up in the home folder', () => {
  it('stop with no agent named, under a plain and a linked HOME, and say how to make one', () => {
    for (const { real, given } of bothHomes()) {
      for (const command of ['connect', 'set-up']) {
        const words = noAgentChosen([command], {}, real, given) as string
        expect(words, `${command} ${given}`).toContain('this is your home folder')
        expect(words).toContain(
          `Run npx avow-sandbox agent create agent, then npx avow-sandbox --agent agent ${command}.`,
        )
      }
    }
  })

  it('point to the named agent to connect, the main one first', () => {
    for (const { real, given } of bothHomes('agent', 'buyer')) {
      const words = noAgentChosen(['connect', '--name', 'Buying agent'], {}, real, given) as string
      expect(words).toContain(
        "Run npx avow-sandbox --agent agent connect --name 'Buying agent', or name another of agent, buyer.",
      )
      expect(words).not.toContain('init')
    }
    const [{ real }] = bothHomes('buyer') as [{ real: string; given: string }]
    expect(noAgentChosen(['set-up'], {}, real, real)).toContain(
      'Run npx avow-sandbox --agent buyer set-up.',
    )
  })

  it('stop even where the home folder keeps an agent made there before names, and say --dir ~ reaches it', () => {
    // Each HOME gets a home folder of its own, since the agent file is written into it.
    for (const { real, given } of [bothHomes('agent')[0], bothHomes('agent')[1]] as {
      real: string
      given: string
    }[]) {
      const before = noAgentChosen(['connect'], {}, real, given) as string
      expect(before).not.toContain('--dir ~')
      writeFileSync(join(real, '.avow', 'agent.json'), '{}')
      const words = noAgentChosen(['connect', '--name', 'x'], {}, real, given) as string
      expect(words).toContain('this is your home folder')
      expect(words).toContain(
        "The agent kept in your home folder's .avow from before names is still there, and npx avow-sandbox --dir ~ connect --name x reaches it.",
      )
    }
  })

  it('say set-up status and set-up cancel have no agent to read', () => {
    for (const { real, given } of bothHomes('agent')) {
      for (const verb of ['status', 'cancel']) {
        const words = noAgentChosen(['set-up', verb], {}, real, given) as string
        expect(words.split('\n')[0]).toBe(
          `No agent is named and this is your home folder, where .avow keeps your named agents, so set-up ${verb} has no agent to read.`,
        )
        expect(words).not.toContain('makes its agent')
        expect(words).toContain(`Run npx avow-sandbox --agent agent set-up ${verb}.`)
      }
      expect(noAgentChosen(['set-up'], {}, real, given)).toContain('set-up makes its agent')
    }
  })

  it('go on with AVOW_AGENT naming an agent, and in any other folder', () => {
    for (const { real, given } of bothHomes('agent')) {
      expect(noAgentChosen(['connect'], { AVOW_AGENT: 'agent' }, real, given)).toBeNull()
      expect(noAgentChosen(['connect'], {}, temp('avow-work-'), given)).toBeNull()
      expect(noAgentChosen(['init'], {}, real, given)).toBeNull()
      expect(noAgentChosen(['agent', 'list'], {}, real, given)).toBeNull()
    }
  })
})

describe('which .avow counts as an agent', () => {
  it('takes the home folder however a link on the way to it is written', () => {
    const real = homeWith('agent')
    const linked = join(temp('avow-link-'), 'home')
    symlinkSync(real, linked)
    // The working folder is always a real path, and the home folder may be written through a link.
    expect(folderHoldsAgent(real, linked)).toBe(false)
    expect(noAgentChosen(['loop'], {}, real, linked)).not.toBeNull()
    expect(addRefusal('config', real, linked)).not.toBeNull()
    expect(serverPlace([], {}, real, linked)).toHaveProperty('error')
    writeFileSync(join(real, '.avow', 'agent.json'), '{}')
    expect(folderHoldsAgent(real, linked)).toBe(true)
  })

  it("never counts a stray file in the home folder's .avow as an agent", () => {
    const home = homeWith('agent')
    for (const stray of ['.DS_Store', 'Thumbs.db', 'tool-sets.json', 'notes.txt']) {
      writeFileSync(join(home, '.avow', stray), '')
    }
    expect(folderHoldsAgent(home, home)).toBe(false)
    expect(noAgentChosen(['sell-loop'], {}, home, home)).not.toBeNull()
  })

  it('counts each file that keeps a key, and never a link to one', () => {
    for (const file of [
      'agent.json',
      'request.json',
      'setup.json',
      'business.json',
      'supplier.json',
    ]) {
      const home = homeWith()
      mkdirSync(join(home, '.avow'), { recursive: true })
      writeFileSync(join(home, '.avow', file), '{}')
      expect(folderHoldsAgent(home, home), file).toBe(true)
    }
    const home = homeWith('agent')
    const elsewhere = join(temp('avow-other-'), 'agent.json')
    writeFileSync(elsewhere, '{}')
    symlinkSync(elsewhere, join(home, '.avow', 'agent.json'))
    expect(folderHoldsAgent(home, home)).toBe(false)
  })
})

describe('mcp add with nothing choosing its agent', () => {
  it('tells a folder create-avow-agent made to run npm start first', () => {
    const work = temp('avow-work-')
    writeFileSync(join(work, 'business.ts'), 'export default {}')
    writeFileSync(join(work, 'agent.ts'), '')
    const words = addRefusal('claude-code', work, homeWith())
    expect(words).toContain('Run npm start here first')
    expect(words).toContain('then run mcp add claude-code again')
    expect(words).not.toContain('init')
  })

  it('adds nothing for a folder that keeps no agent, and names the client in each line', () => {
    const work = temp('avow-work-')
    const words = addRefusal('claude-code', work, homeWith())
    expect(words).toBe(
      [
        `mcp add gives a client the agent kept in this folder's .avow, and ${work} keeps none, so it adds nothing.`,
        'For your main agent, run npx avow-sandbox init claude-code.',
        'For an agent just for this project, run npx avow-sandbox init --name <name> claude-code.',
      ].join('\n'),
    )
    expect(addRefusal('config', work, homeWith('agent'))).toContain(
      'For your main agent, use npx avow-sandbox agent use agent config.',
    )
  })

  it('carries --tools into every line it names', () => {
    const work = temp('avow-work-')
    const words = addRefusal('cursor', work, homeWith('agent'), false, 'selling,workers')
    expect(words).toContain('use npx avow-sandbox agent use agent cursor --tools selling,workers.')
    expect(words).toContain(
      'run npx avow-sandbox init --name <name> cursor --tools selling,workers.',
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
    const unknown = run(CLI, ['nonsense'], home, work)
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toContain("There's no command nonsense here.")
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

  it('stops connect and set-up in the home folder under a plain and a linked HOME, writing nothing', () => {
    for (const { real, given } of bothHomes('agent')) {
      for (const args of [
        ['connect', '--name', 'x'],
        ['set-up', 'status'],
      ]) {
        const done = run(CLI, args, given, real)
        expect(done.status, `${args[0]} ${given}`).toBe(1)
        expect(done.stderr).toContain(
          args[0] === 'connect' ? 'connect makes its agent' : 'set-up status has no agent to read',
        )
        expect(done.stderr).toContain(`npx avow-sandbox --agent agent ${args.join(' ')}`)
        expect(readdirSync(join(real, '.avow'))).toEqual(['agents'])
        expect(readdirSync(join(real, '.avow', 'agents', 'agent'))).toEqual([])
      }
      // A leading --dir chooses the home folder on purpose, and set-up status only reads.
      const chosen = run(CLI, ['--dir', real, 'set-up', 'status'], given, real)
      expect(chosen.status, chosen.stderr).toBe(0)
      expect(chosen.stdout).toContain('no setup')
    }
  }, 60_000)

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

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newSessionId } from '@avow-finance/spec'
import { afterEach, describe, expect, it } from 'vitest'
import { inTurn } from '../sandbox/store.js'
import {
  fileStore,
  keepOutOfGit,
  latestRun,
  nodePlatform,
  RUNNER_ENV,
  takeRun,
  writesInPlace,
} from './platform.js'

describe('takeRun', () => {
  it('gives each run in a session its own number, whichever process takes it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-runs-'))
    const session = newSessionId()
    expect(latestRun(dir, session)).toBe(0)
    expect([takeRun(dir, session), takeRun(dir, session)]).toEqual([1, 2])
    // Another process, such as the MCP server, takes run 3.
    writeFileSync(join(dir, 'runs', session, '3'), '', { flag: 'wx' })
    expect(takeRun(dir, session)).toBe(4)
    expect(latestRun(dir, session)).toBe(4)
    expect(takeRun(dir, newSessionId())).toBe(1)
    expect(() => takeRun(dir, '../elsewhere')).toThrow(RangeError)
  })
})

afterEach(() => {
  for (const name of Object.values(RUNNER_ENV)) delete process.env[name]
})

describe('fileStore', () => {
  it('takes two writes of one item at once, and says when every write is in place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-writes-'))
    const store = fileStore(dir)
    const both = Promise.all([store.write('want', 'one'), store.write('want', 'two')])
    await writesInPlace()
    expect(['one', 'two']).toContain(readFileSync(join(dir, 'want.json'), 'utf8'))
    // No half-written file is left beside it.
    expect(readdirSync(dir).sort()).toEqual(['.gitignore', 'want.json'])
    await both
  })

  it('takes the changes of two stores over the same folder in one turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-turn-'))
    // Two calls of fileStore, as sandboxServices and sandboxMailbox each make in one process.
    const a = fileStore(dir)
    const b = fileStore(join(dir, '.', ''))
    expect(a).not.toBe(b)
    const said: string[] = []
    let release = () => {}
    const first = inTurn(a, async () => {
      said.push('first starts')
      await new Promise<void>((resolve) => {
        release = resolve
      })
      said.push('first ends')
    })
    const second = inTurn(b, async () => {
      said.push('second')
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(said).toEqual(['first starts'])
    release()
    await Promise.all([first, second])
    expect(said).toEqual(['first starts', 'first ends', 'second'])
  })

  it('doesn’t hold a store over another folder back', async () => {
    const a = fileStore(mkdtempSync(join(tmpdir(), 'avow-turn-')))
    const b = fileStore(mkdtempSync(join(tmpdir(), 'avow-turn-')))
    let release = () => {}
    const first = inTurn(a, () => new Promise<void>((resolve) => (release = resolve)))
    await expect(inTurn(b, async () => 'done')).resolves.toBe('done')
    release()
    await first
  })

  it('keeps each item in a file only its owner reads, in a folder git ignores', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'avow-store-')), '.avow')
    const store = fileStore(dir)
    expect(await store.read('business')).toBeNull()
    await store.write('business', '{"a":1}')
    await store.write('business', '{"a":2}')
    expect(await store.read('business')).toBe('{"a":2}')
    expect(statSync(join(dir, 'business.json')).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toMatch(/^\*$/m)
  })
})

describe('keepOutOfGit', () => {
  it('keeps every file in a key folder out of the repository around it, and its own file too', () => {
    const repo = mkdtempSync(join(tmpdir(), 'avow-repo-'))
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
      })
    git('init', '-q')
    const dir = join(repo, '.avow-supplier')
    mkdirSync(join(dir, 'bookings'), { recursive: true })
    writeFileSync(join(dir, 'keys.json'), '{}')
    writeFileSync(join(dir, 'bookings', 'one.json'), '{}')
    keepOutOfGit(dir)
    git('add', '-A')
    expect(git('ls-files')).toBe('')
  })

  it('leaves a .gitignore already in the folder as it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-ignore-'))
    writeFileSync(join(dir, '.gitignore'), 'mine\n')
    keepOutOfGit(dir)
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('mine\n')
  })
})

describe('nodePlatform', () => {
  it('reports to the session the runner passes, and to none otherwise', () => {
    expect(nodePlatform.session?.()).toBeNull()
    const id = newSessionId()
    process.env[RUNNER_ENV.session] = id
    process.env[RUNNER_ENV.run] = '3'
    expect(nodePlatform.session?.()).toEqual({ id, run: 3 })
    process.env[RUNNER_ENV.run] = '0'
    expect(nodePlatform.session?.()).toBeNull()
    process.env[RUNNER_ENV.session] = 'not-a-session'
    process.env[RUNNER_ENV.run] = '1'
    expect(nodePlatform.session?.()).toBeNull()
  })
})

describe('the store a command opens by default', () => {
  const saved = {
    home: process.env.HOME,
    profile: process.env.USERPROFILE,
    agent: process.env.AVOW_AGENT,
  }
  afterEach(() => {
    for (const [name, value] of [
      ['HOME', saved.home],
      ['USERPROFILE', saved.profile],
      ['AVOW_AGENT', saved.agent],
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it('keeps a named agent in the home folder, only its user can open, from any working folder', async () => {
    const home = mkdtempSync(join(tmpdir(), 'avow-home-'))
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.AVOW_AGENT = 'buyer'
    const dir = join(home, '.avow', 'agents', 'buyer')
    // Only init and agent create make a named agent's folder, and the store opens it.
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const store = fileStore()
    expect(store.place).toBe(dir)
    await store.write('agent', '{}')
    expect(readFileSync(join(dir, 'agent.json'), 'utf8')).toBe('{}')
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('*')
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'agent.json')).mode & 0o777).toBe(0o600)
      for (const d of [dir, join(home, '.avow'), join(home, '.avow', 'agents')]) {
        expect(statSync(d).mode & 0o777, d).toBe(0o700)
      }
    }
  })

  it('refuses a name no agent was made under, before anything is written', () => {
    const home = mkdtempSync(join(tmpdir(), 'avow-home-'))
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.AVOW_AGENT = 'buyr'
    expect(() => fileStore()).toThrow("There's no agent called buyr.")
    expect(existsSync(join(home, '.avow'))).toBe(false)
  })

  it("keeps the working folder's .avow when no agent is named", () => {
    delete process.env.AVOW_AGENT
    expect(fileStore().place).toBe(join(process.cwd(), '.avow'))
  })
})

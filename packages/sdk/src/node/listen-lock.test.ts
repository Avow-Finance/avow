import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUYING_LOCK,
  holderEnded,
  judgeLock,
  LISTEN_LOCK,
  type LockFacts,
  type LockHolder,
  takeListenLock,
} from './listen-lock.js'
import { fileStore } from './platform.js'

const made: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'avow-listen-lock-'))
  made.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const holder = (h: Partial<LockHolder> = {}): LockHolder => ({
  pid: 100,
  host: 'seller-box',
  boot: 'boot-a',
  start: '5000',
  ns: 'pid:[1]',
  ...h,
})

/** Facts for a process on seller-box, with the processes given running and their start times. */
const facts = (
  me: Partial<LockHolder> = {},
  running: Record<number, string | null> = {},
): LockFacts => ({
  me: holder({ pid: 200, start: '9000', ...me }),
  exists: (pid) => Object.hasOwn(running, pid),
  startOf: (pid) => running[pid] ?? null,
  nowMs: () => 1_000_000,
})

describe('telling whether a process ended', () => {
  it('knows only of this machine in this boot, and never says so of one that may run', () => {
    expect(holderEnded(holder(), facts())).toBe(true)
    expect(holderEnded(holder(), facts({}, { 100: '7777' }))).toBe(true)
    expect(holderEnded(holder(), facts({}, { 100: '5000' }))).toBe(false)
    expect(holderEnded(holder(), facts({}, { 100: null }))).toBe(false)
    expect(holderEnded(holder({ host: 'elsewhere' }), facts())).toBe(false)
    expect(holderEnded(holder({ boot: 'boot-b' }), facts())).toBe(false)
    expect(holderEnded(holder({ ns: 'pid:[2]' }), facts())).toBe(false)
    // This process is running, and an earlier one that had its id isn't.
    expect(holderEnded(holder({ pid: 200, start: '9000' }), facts())).toBe(false)
    expect(holderEnded(holder({ pid: 200, start: '1' }), facts())).toBe(true)
  })

  it('is what a folder says of the process that named itself there', () => {
    const { process } = fileStore(folder())
    const name = process?.name() ?? ''
    expect(process?.ended(name)).toBe(false)
    const child = spawnSync(globalThis.process.execPath, ['-e', ''])
    expect(process?.ended(JSON.stringify({ ...JSON.parse(name), pid: child.pid }))).toBe(true)
    expect(process?.ended('nothing it wrote')).toBe(false)
  })
})

describe('judging a lock someone holds', () => {
  it('refuses one from another container on this machine, whatever its id says here', () => {
    for (const pid of [100, 200]) {
      const judged = judgeLock(holder({ pid, ns: 'pid:[2]' }), 0, facts())
      expect(judged).toMatchObject({ take: false })
      if (!judged.take) expect(judged.why).toContain('another container')
    }
    // One an earlier release wrote names none, and is judged as it was.
    expect(judgeLock(holder({ ns: null }), 0, facts())).toEqual({ take: true })
  })

  it('takes over from a holder that no longer runs', () => {
    expect(judgeLock(holder(), 0, facts())).toEqual({ take: true })
  })

  it('takes over when the id now belongs to a process that started at another time', () => {
    expect(judgeLock(holder(), 0, facts({}, { 100: '7777' }))).toEqual({ take: true })
  })

  it('refuses a holder that still runs, or whose start time it cannot read', () => {
    expect(judgeLock(holder(), 0, facts({}, { 100: '5000' }))).toMatchObject({ take: false })
    // EPERM, or a system with no process table to read, leaves it unknown, so it's refused.
    const unknown = judgeLock(holder(), 0, facts({}, { 100: null }))
    expect(unknown).toMatchObject({ take: false })
    if (!unknown.take) expect(unknown.why).toContain('another process now has its id')
  })

  it('refuses a lock from another machine or another boot, which it cannot see', () => {
    expect(judgeLock(holder({ host: 'other-box' }), 0, facts())).toMatchObject({ take: false })
    expect(judgeLock(holder({ boot: 'boot-b' }), 0, facts())).toMatchObject({ take: false })
  })

  it('never takes a brief lock from a holder that still runs or may, whatever its age', () => {
    const years = { ...facts({}, { 100: '5000' }), nowMs: () => 1e12 }
    const brief = (h: LockHolder, f: LockFacts) => judgeLock(h, 0, f, 'command', true)
    expect(brief(holder(), years)).toMatchObject({ take: false })
    expect(brief(holder({ start: null, boot: null }), years)).toMatchObject({ take: false })
    expect(brief(holder({ host: 'other-box' }), years)).toMatchObject({ take: false })
    expect(brief(holder({ pid: 101 }), years)).toEqual({ take: true })
    expect(brief(holder({ boot: 'boot-b' }), years)).toEqual({ take: true })
  })

  it('counts a lock that does not read as one being written, for a moment', () => {
    expect(judgeLock(null, 999_000, facts())).toMatchObject({ take: false })
    expect(judgeLock(null, 0, facts())).toEqual({ take: true })
  })
})

describe("a folder's listener lock", () => {
  it('is taken once, refused to a second listener, and released by its owner', async () => {
    const dir = folder()
    const first = await takeListenLock(dir, facts({ pid: 100, start: '5000' }))
    expect(first.ok).toBe(true)
    const second = await takeListenLock(dir, facts({}, { 100: '5000' }))
    expect(second).toMatchObject({ ok: false, file: join(dir, LISTEN_LOCK) })
    if (first.ok) first.release()
    expect(existsSync(join(dir, LISTEN_LOCK))).toBe(false)
    expect((await takeListenLock(dir, facts())).ok).toBe(true)
  })

  it('is taken over in one rename from a holder that is gone, and kept', async () => {
    const dir = folder()
    await takeListenLock(dir, facts({ pid: 100, start: '5000' }))
    const taken = await takeListenLock(dir, facts())
    expect(taken.ok).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, LISTEN_LOCK), 'utf8'))).toMatchObject({ pid: 200 })
    expect(readdirSync(dir)).toEqual([LISTEN_LOCK])
  })

  it('is left alone on release once another listener has taken it over', async () => {
    const dir = folder()
    const first = await takeListenLock(dir, facts({ pid: 100, start: '5000' }))
    await takeListenLock(dir, facts())
    if (first.ok) first.release()
    expect(JSON.parse(readFileSync(join(dir, LISTEN_LOCK), 'utf8'))).toMatchObject({ pid: 200 })
  })

  it("never writes over an agent's key linked under the lock's name or its temporary one", async () => {
    for (const name of [LISTEN_LOCK, `${LISTEN_LOCK}.200.tmp`]) {
      const dir = folder()
      const at = join(dir, name)
      const key = '{"signingKey":"the key"}\n'
      writeFileSync(at, key)
      utimesSync(at, new Date(0), new Date(0))
      symlinkSync(at, join(dir, 'agent.json'))
      const taking = takeListenLock(dir, facts())
      if (name === LISTEN_LOCK) await expect(taking).rejects.toThrow(`${at} holds something`)
      else expect((await taking).ok).toBe(true)
      expect(readFileSync(join(dir, 'agent.json'), 'utf8'), name).toBe(key)
    }
  })

  it('waits on a lock that does not read yet, and takes it once it has been left that way', async () => {
    const dir = folder()
    const file = join(dir, LISTEN_LOCK)
    writeFileSync(file, '')
    const now = Date.now()
    const live = { ...facts(), nowMs: () => now }
    expect(await takeListenLock(dir, live)).toMatchObject({ ok: false })
    utimesSync(file, new Date(now - 60_000), new Date(now - 60_000))
    expect((await takeListenLock(dir, live)).ok).toBe(true)
  })
})

describe("a folder's buying lock", () => {
  it('waits while another process sends an order from the folder, and goes on once it lets go', async () => {
    const dir = folder()
    const file = join(dir, BUYING_LOCK)
    // Process 100 still runs and holds the folder's buying lock.
    writeFileSync(file, `${JSON.stringify(holder())}\n`)
    const live = facts({}, { 100: '5000' })
    const store = fileStore(dir, { facts: live, waitMs: 300 })
    await expect(store.hold?.('buying')).rejects.toThrow(/Another process is sending an order/)
    const waiting = store.hold?.('buying')
    setTimeout(() => rmSync(file), 100)
    const release = await waiting
    expect(readFileSync(file, 'utf8')).toContain('"pid":200')
    release?.()
    expect(existsSync(file)).toBe(false)
  })

  it('names who holds it when it refuses', async () => {
    const dir = folder()
    // A lock that doesn't read yet is one being written right now.
    writeFileSync(join(dir, BUYING_LOCK), '')
    const now = facts({}, {})
    const refused = await takeListenLock(dir, { ...now, nowMs: () => Date.now() }, BUYING_LOCK)
    expect(refused).toMatchObject({
      ok: false,
      why: 'Another process sending an order is taking the folder right now.',
    })
  })
})

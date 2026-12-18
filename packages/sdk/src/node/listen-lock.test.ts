import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUYING_LOCK,
  judgeLock,
  LISTEN_LOCK,
  type LockFacts,
  type LockHolder,
  lockRefusal,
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

describe('judging a lock someone holds', () => {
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
    expect(existsSync(join(dir, `${LISTEN_LOCK}.200.tmp`))).toBe(false)
  })

  it('is left alone on release once another listener has taken it over', async () => {
    const dir = folder()
    const first = await takeListenLock(dir, facts({ pid: 100, start: '5000' }))
    await takeListenLock(dir, facts())
    if (first.ok) first.release()
    expect(JSON.parse(readFileSync(join(dir, LISTEN_LOCK), 'utf8'))).toMatchObject({ pid: 200 })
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

describe('looking at a lock without taking it', () => {
  it('says why a run would be refused while a listener holds the folder, and writes nothing', async () => {
    const dir = folder()
    const held = await takeListenLock(dir, facts({ pid: 100, start: '5000' }))
    expect(held.ok).toBe(true)
    const before = readFileSync(join(dir, LISTEN_LOCK), 'utf8')
    const looked = lockRefusal(dir, facts({}, { 100: '5000' }))
    expect(looked).toEqual({
      why: 'Process 100 holds the folder and still runs.',
      file: join(dir, LISTEN_LOCK),
    })
    // The same answer taking it gives, and the lock is the holder's as it was.
    const taking = await takeListenLock(dir, facts({}, { 100: '5000' }))
    expect(taking).toMatchObject({ ok: false, why: looked?.why })
    expect(readFileSync(join(dir, LISTEN_LOCK), 'utf8')).toBe(before)
  })

  it('finds no refusal for a holder that is gone, or a folder that is not there, and makes neither', () => {
    const dir = folder()
    writeFileSync(join(dir, LISTEN_LOCK), `${JSON.stringify(holder())}\n`)
    expect(lockRefusal(dir, facts())).toBeNull()
    // The gone holder's lock is left for a run to take over.
    expect(existsSync(join(dir, LISTEN_LOCK))).toBe(true)
    const none = join(dir, 'not-there')
    expect(lockRefusal(none, facts())).toBeNull()
    expect(existsSync(none)).toBe(false)
  })
})

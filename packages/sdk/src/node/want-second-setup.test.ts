import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SANDBOX_PATHS, type ServiceOfferVersion } from '@avow-finance/spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SandboxStore } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import { loadPendingWant, type PendingWant, savePendingWant } from '../sandbox/want-setup.js'
import { avow, h100, quotingSeller } from '../test/want-setup-avow.js'
import { machineFacts } from './listen-lock.js'
import { mcpSetup, setupTools } from './mcp-setup.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { runWant } from './want-command.js'
import { wantSetupTool } from './want-setup.js'

/**
 * A folder whose first want's setup lapsed while a second want's setup is on its way to Avow. Until
 * the second lands, the folder's setup still reads as the first one's request, which ended, and
 * nothing the second carries may go with it.
 */

const listed: ServiceOfferVersion = {
  ...h100,
  unitPrice: 2_200_000n,
  negotiation: { open: ['unitPrice'], leadTime: null },
}
const deliverBy = new Date(Date.now() + 48 * 3600_000).toISOString().slice(0, 19)
const wanted = (quantity: number) => ({
  what: 'H100 hour',
  quantity,
  deliver_by: `${deliverBy}+00:00`,
  max_total: 400,
  asked_in_words: `${quantity} H100 hours, no more than $400`,
  business_name: 'Zushi Labs',
  country: 'JP',
})

/** The processes that closed, by their ids, which the folder's others can tell. */
const closed = new Set<number>()

/** One process on the folder: its own store, line of turns and name on the folder's lock. */
function processOn(dir: string, fetch: typeof globalThis.fetch, pid: number) {
  const facts = machineFacts()
  const store: SandboxStore = {
    ...fileStore(join(dir, SANDBOX_DIR), {
      facts: {
        ...facts,
        me: { ...facts.me, pid, start: null },
        exists: (other) => !closed.has(other),
        startOf: () => null,
      },
    }),
    place: `process ${pid}`,
  }
  const setup = mcpSetup({ store, fetch, pollEvery: 20 })
  const never = async () => {
    throw new Error('nothing books here')
  }
  const want = wantSetupTool({
    store,
    setup,
    book: never,
    bookApproved: never,
    clock: () => BigInt(Math.floor(Date.now() / 1000)),
    fetch,
  })
  return { store, want, setup, tools: setupTools({ store, fetch }) }
}

/** The folder with its first setup lapsed and its quote withdrawn, and the second not yet sent. */
async function lapsedFolder() {
  let arrived = () => {}
  let land = () => {}
  const inFlight = new Promise<void>((done) => {
    arrived = done
  })
  const held = new Promise<void>((done) => {
    land = done
  })
  const fake = avow({
    offer: listed,
    ...quotingSeller(listed),
    withdrawals: true,
    beforeSetup: async (nth) => {
      if (nth !== 2) return
      arrived()
      await held
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-want-second-'))
  const one = processOn(dir, fake.fetch, 1001)
  const two = processOn(dir, fake.fetch, 1002)
  const first = await one.want.call(wanted(192))
  expect(first.structured).toMatchObject({ status: 'waiting_for_approval' })
  fake.lapse()
  await vi.waitFor(() => expect(fake.withdrawnAsks).toHaveLength(1), { timeout: 5_000 })
  await vi.waitFor(() => expect(one.setup.running()).toBe(false), { timeout: 5_000 })
  return { dir, fake, one, two, inFlight, land }
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  closed.clear()
})

const flagsFor = (quantity: number) =>
  Object.entries({
    '--what': 'H100 hour',
    '--quantity': String(quantity),
    '--by': `${deliverBy}+00:00`,
    '--max-total': '400',
    '--business': 'Zushi Labs',
    '--country': 'JP',
  }).flat()

describe("a second want's setup, sent after the folder's first one lapsed", () => {
  it.each(['the process that sends it', 'another process'] as const)(
    'keeps its quote while %s reads where the folder stands, in flight and just landed',
    async (reader) => {
      const { fake, one, two, inFlight, land } = await lapsedFolder()
      ends.push(fake.end)
      const by = reader === 'another process' ? two : one
      const second = one.want.call(wanted(190))
      await inFlight
      const kept = await loadPendingWant(one.store)
      expect(kept?.options).toHaveLength(1)

      const read = async () => {
        const [status, setup] = [await by.want.status(0), await by.tools.call('setup_status', {})]
        return { status, setup, want: await by.want.call({}) }
      }
      const during = await read()
      // Each says the newer one is on its way and by when to try again, and none that it lapsed.
      const by5 = momentWords(BigInt(Math.ceil((kept?.setup?.keptAt ?? 0) / 60_000) * 60 + 300), 0)
      for (const told of [during.status, during.setup, during.want]) {
        expect(told).toMatchObject({ isError: false, structured: { status: 'setup_on_its_way' } })
        expect(told?.text).toContain('Try again in a few seconds')
        expect(told?.text).toContain(by5)
        expect(told?.text).not.toContain('lapsed')
      }
      expect(await loadPendingWant(one.store)).toEqual(kept)
      expect(fake.withdrawnAsks).toHaveLength(1)

      land()
      expect((await second).structured).toMatchObject({ status: 'waiting_for_approval' })
      const landed = await read()
      expect(landed.want.structured).toMatchObject({ status: 'waiting_for_approval' })
      expect(landed.setup.structured).toMatchObject({ at: 'waiting' })
      expect(await loadPendingWant(one.store)).toMatchObject({
        options: kept?.options,
        setup: { requestId: 'cd'.repeat(16) },
      })
      expect(fake.withdrawnAsks).toHaveLength(1)

      // Once the second ends itself, its own quote goes, and once only.
      fake.lapse()
      const over = await by.want.call({})
      expect(over.structured).toMatchObject({ status: 'setup_ended' })
      expect(new Set(fake.withdrawnAsks).size).toBe(2)
      expect(fake.withdrawnAsks).toHaveLength(2)
    },
    20_000,
  )

  it('is left alone by another want and by the command, from another process', async () => {
    const { fake, one, two, inFlight, land } = await lapsedFolder()
    ends.push(fake.end)
    const second = one.want.call(wanted(190))
    await inFlight
    const kept = await loadPendingWant(one.store)
    await expect(two.want.call(wanted(150))).rejects.toThrow('is on its way to Avow')
    const err: string[] = []
    const ok = await runWant(flagsFor(190), {
      store: two.store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: () => {},
      err: (text) => err.push(text),
    })
    expect(ok).toBe(false)
    expect(err.join(' ')).toContain('is on its way to Avow')
    expect(fake.asks).toHaveLength(2)
    expect(fake.withdrawnAsks).toHaveLength(1)
    expect(await loadPendingWant(one.store)).toEqual(kept)
    land()
    expect((await second).structured).toMatchObject({ status: 'waiting_for_approval' })
  }, 20_000)

  it('gives way at once when the app sending it closed, and the same want is proposed again', async () => {
    const { fake, one, two, inFlight, land } = await lapsedFolder()
    ends.push(fake.end)
    void one.want.call(wanted(190)).catch(() => {})
    await inFlight
    closed.add(1001)
    // Nothing waits five minutes, and nothing says the older setup is this want's.
    for (const told of [await two.want.status(0), await two.tools.call('setup_status', {})]) {
      expect(told).toMatchObject({ isError: false, structured: { reason: 'never_heard' } })
      expect(told?.text).toContain('Call want again now')
      expect(told?.text).not.toContain('lapsed')
    }
    const again = await two.want.call(wanted(190))
    expect(again.structured).toMatchObject({ status: 'waiting_for_approval' })
    expect(await loadPendingWant(two.store)).toMatchObject({
      setup: { requestId: 'cd'.repeat(16) },
    })
    land()
  }, 20_000)

  it('says so for want with no arguments, and lets the want go', async () => {
    const { fake, one, two, inFlight, land } = await lapsedFolder()
    ends.push(fake.end)
    void one.want.call(wanted(190)).catch(() => {})
    await inFlight
    closed.add(1001)
    const told = await two.want.call({})
    expect(told.structured).toMatchObject({ status: 'setup_ended', reason: 'never_heard' })
    expect(told.text).not.toContain('lapsed')
    expect(await loadPendingWant(two.store)).toBeNull()
    land()
  }, 20_000)

  it('is let go once the process that kept it is long gone', async () => {
    const { fake, one, two, inFlight, land } = await lapsedFolder()
    ends.push(fake.end)
    const second = one.want.call(wanted(190))
    await inFlight
    const kept = (await loadPendingWant(one.store)) as PendingWant
    if (!kept.setup) throw new Error('the want names its setup')
    // As if its process stopped before it heard Avow's answer, six minutes ago.
    const setup = { ...kept.setup, keptAt: Date.now() - 360_000 }
    await savePendingWant(one.store, { ...kept, setup })
    expect((await two.want.call({})).structured).toMatchObject({ status: 'setup_ended' })
    expect(await loadPendingWant(one.store)).toBeNull()
    // Its quote belongs to no setup that ended, so it's left to lapse.
    expect(fake.withdrawnAsks).toHaveLength(1)
    land()
    await second
  }, 20_000)

  it('leaves quotes a folder kept before setups were named to lapse', async () => {
    const { fake, one, two, land } = await lapsedFolder()
    land()
    await one.want.call(wanted(190))
    const { setup: _, ...older } = (await loadPendingWant(one.store)) as PendingWant
    await savePendingWant(one.store, older)
    fake.lapse()
    const over = await two.want.call({})
    expect(over.structured).toMatchObject({ status: 'setup_ended' })
    expect(over.structured).not.toHaveProperty('withdrawn')
    expect(fake.withdrawnAsks).toHaveLength(1)
  }, 20_000)
})

describe('a want whose app closed after Avow took its setup and before it heard so', () => {
  /** A folder whose first want reached Avow from process 1001, which closed before the answer. */
  async function unheardFolder() {
    const fake = avow({ offer: listed, ...quotingSeller(listed), oneSetupAtATime: true })
    ends.push(fake.end)
    let took = () => {}
    const taken = new Promise<void>((done) => {
      took = done
    })
    const cutOff = (async (input, init) => {
      const answer = await fake.fetch(input, init)
      if (new URL(String(input)).pathname !== SANDBOX_PATHS.setupRequests) return answer
      took()
      return new Promise<Response>(() => {})
    }) as typeof globalThis.fetch
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-unheard-'))
    void processOn(dir, cutOff, 1001)
      .want.call(wanted(192))
      .catch(() => {})
    await taken
    return { fake, two: processOn(dir, fake.fetch, 1002) }
  }

  it('is taken back, since nobody has its link, and the next want is proposed at once', async () => {
    const { fake, two } = await unheardFolder()
    closed.add(1001)
    const told = await two.want.call(wanted(190))
    expect(told.structured).toMatchObject({ status: 'waiting_for_approval' })
    // The one nobody heard of, the refused ask, and the same ask again once it was taken back.
    expect(fake.asks).toHaveLength(3)
    expect(await loadPendingWant(two.store)).toMatchObject({
      want: { quantity: 190 },
      setup: { requestId: 'cd'.repeat(16) },
    })
  }, 20_000)

  it('is proposed again by the command too', async () => {
    const { fake, two } = await unheardFolder()
    closed.add(1001)
    const out: string[] = []
    const stop = new AbortController()
    const ran = runWant(flagsFor(192), {
      store: two.store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: stop.signal,
      out: (text) => out.push(text),
      err: (text) => out.push(text),
    }).catch(() => {})
    await vi.waitFor(() => expect(out.join(' ')).toContain('Pairing code'), { timeout: 10_000 })
    stop.abort(new Error('done'))
    await ran
  }, 20_000)

  it('is left with Avow while the app that sent it may still run', async () => {
    const { fake, two } = await unheardFolder()
    await expect(two.want.call(wanted(190))).rejects.toThrow('is on its way to Avow')
    expect(fake.asks).toHaveLength(1)
  }, 20_000)
})

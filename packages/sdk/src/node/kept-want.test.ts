import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SANDBOX_PATHS, SERVICE_CATEGORY } from '@avow-finance/spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WantTenderStarted } from '../sandbox/services.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import { loadPendingWant, type PendingWant, savePendingWant } from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { LOCK } from '../test/sandbox-business.js'
import { approveSetup } from '../test/want-approval.js'
import { closed, flagsFor, listed, processOn, runCommand, wanted } from '../test/want-processes.js'
import { avow, BUYER, TINDERBROOK } from '../test/want-setup-avow.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getCode: async () => '0x6080',
  }),
}))

/** What stands in for `want` on the SDK's services in the one test that runs a tender. */
const tendered = vi.hoisted(() => ({
  want: null as
    | null
    | ((want: unknown, p: { onTender?: (s: WantTenderStarted) => void }) => Promise<never>),
}))
vi.mock('../sandbox/services.js', async (original) => {
  const real = await original<typeof import('../sandbox/services.js')>()
  return {
    ...real,
    sandboxServices: async (o: Parameters<typeof real.sandboxServices>[0]) => {
      const services = await real.sandboxServices(o)
      return tendered.want ? { ...services, want: tendered.want } : services
    },
  }
})

const { mcpAgent } = await import('./mcp.js')
const { runWant } = await import('./want-command.js')

/**
 * A want its folder keeps, booked by whichever app gets there: it stays kept until its order is, so
 * a failure or a closed app loses nothing, and it goes out once.
 */

afterEach(() => {
  closed.clear()
  tendered.want = null
})

type Fake = ReturnType<typeof avow>
type Send = typeof globalThis.fetch

/** Answers requests to paths that end with `path` as `answer` does, and the rest as Avow does. */
const answering = (fake: Fake, path: string, answer: () => Promise<Response>): Send =>
  (async (input, init) =>
    new URL(String(input)).pathname.endsWith(path) ? answer() : fake.fetch(input, init)) as Send

/** Keeps what the agent tells Avow of its wants, and answers the rest as Avow does. */
function hearing(fake: Fake) {
  const heard: { path: string; body: Record<string, unknown> }[] = []
  const fetch = (async (input, init) => {
    const { pathname: path } = new URL(String(input))
    if (!path.startsWith(SANDBOX_PATHS.wants)) return fake.fetch(input, init)
    heard.push({ path, body: JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) })
    return Response.json({ recorded: true })
  }) as Send
  return { heard, fetch }
}

const refused = async () =>
  new Response(JSON.stringify({ error: { reason: 'request.invalid', message: 'Not now' } }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  })

/** A folder whose want its person approved, with Avow serving the approval of its one booking. */
async function approvedFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'avow-kept-want-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const fake = avow()
  await processOn(dir, fake.fetch, 1001).want.call(wanted(192))
  await approveSetup(fake, store)
  const terms = fake.asks[0]?.terms as { booking: { commitmentId: string } }
  // The setup's own wait stops here, and the folder's reads answer from what the page approved.
  fake.lapse()
  return { dir, store, fake, approved: terms.booking.commitmentId }
}

/** A folder whose agent holds authority, keeping a want that no approved booking stands behind. */
async function mandatedFolder(o: Parameters<typeof avow>[0] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'avow-kept-want-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const fake = avow(o)
  await processOn(dir, fake.fetch, 1001).want.call(wanted(192))
  fake.lapse()
  const { booked: _, options: __, ...kept } = (await loadPendingWant(store)) as PendingWant
  await savePendingWant(store, kept)
  await connect(fake, store)
  return { dir, store, fake }
}

/** Puts an agent's authority in the folder, as an approval does. */
async function connect(fake: Fake, store: SandboxStore) {
  const made = await folderWithAgent(BUYER, {
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
  })
  fake.useMandate((await loadAgentItem(made.store))?.mandateHash ?? '')
  await store.write('agent', (await made.store.read('agent')) as string)
}

describe('a booking its person approved', () => {
  it('stays kept when its approval cannot be read, and the call the answer names books it', async () => {
    const { dir, store, fake, approved } = await approvedFolder()
    const failing = mcpAgent(dir, { fetch: answering(fake, '/booking', refused), pollEvery: 20 })
    const told = await failing.call('want', {})
    expect(told.isError).toBe(true)
    expect(told.text).toContain(
      'The booking your person approved is still kept. Call want with no arguments to try again.',
    )
    expect(await loadPendingWant(store)).not.toBeNull()
    expect(fake.orders).toEqual([])

    // The app was closed and opened again, and does what the answer said.
    await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {})
    expect(fake.orders.map((o) => o.commitmentId)).toEqual([approved])
    expect(await loadPendingWant(store)).toBeNull()
  }, 20_000)

  it('is reported under its setup, which holds what was asked, with what followed', async () => {
    const { dir, store, fake, approved } = await approvedFolder()
    const setup = (await loadPendingWant(store))?.setup?.requestId
    const { heard, fetch } = hearing(fake)
    await mcpAgent(dir, { fetch, pollEvery: 20 }).call('want', {})
    const links = SANDBOX_PATHS.wantLinks(String(setup))
    expect(heard).toMatchObject([
      { path: SANDBOX_PATHS.wants, body: { wantId: setup, asked: { setup } } },
      { path: links, body: { requestId: setup } },
      { path: links, body: { commitmentId: approved } },
    ])
  }, 20_000)

  it('stays kept in the command too, which says to run it again', async () => {
    const { dir, store, fake, approved } = await approvedFolder()
    const one = processOn(dir, fake.fetch, 1001)
    const said = await runCommand(one, answering(fake, '/booking', refused), 192)
    expect(said).toContain('is still kept. Run this want again to try again.')
    expect(await loadPendingWant(store)).not.toBeNull()
    await runCommand(one, fake.fetch, 192)
    expect(fake.orders.map((o) => o.commitmentId)).toEqual([approved])
  }, 20_000)

  it('is carried on as the same order when the app closed after sending it', async () => {
    const { dir, store, fake, approved } = await approvedFolder()
    let sent = () => {}
    const left = new Promise<void>((done) => {
      sent = done
    })
    // The app closes once Avow answered its order, before it read where the order got to.
    const cutOff = (async (input, init) => {
      const path = new URL(String(input)).pathname
      const answer = await fake.fetch(input, init)
      if (path !== SANDBOX_PATHS.serviceOrders) return answer
      sent()
      return new Promise<Response>(() => {})
    }) as Send
    void runCommand(processOn(dir, cutOff, 1001), cutOff, 192)
    await left
    const kept = await loadPendingWant(store)
    expect(kept?.order?.id).toBe(fake.orders[0]?.orderId)
    closed.add(1001)

    // Its approval is reached through the want alone, so order points there and funds nothing.
    const order = kept?.order?.id
    const pointed = await mcpAgent(dir, { fetch: fake.fetch }).call('order', { order })
    expect(pointed.structured).toMatchObject({ status: 'approved_booking' })
    expect(pointed.text).toContain('Call want with no arguments')

    await runCommand(processOn(dir, fake.fetch, 1002), fake.fetch, 192)
    expect(fake.orders).toHaveLength(1)
    expect(fake.orders[0]?.commitmentId).toBe(approved)
    expect(await loadPendingWant(store)).toBeNull()
  }, 20_000)

  it('says until when another app may still be booking it, never a few seconds', async () => {
    const { dir, store, fake } = await approvedFolder()
    const kept = (await loadPendingWant(store)) as PendingWant
    const at = Date.now()
    // An app this one can't judge took the booking up just now.
    const order = { id: 'ef'.repeat(16), at, by: 'an app somewhere else' }
    await savePendingWant(store, { ...kept, order })
    const told = await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {})
    expect(told.structured).toMatchObject({ status: 'booking_on_its_way' })
    const until = momentWords(BigInt(Math.ceil((at + 600_000) / 1000)), 0)
    expect(told.text).toContain(`this one can carry the booking on at ${until} at the latest`)
    const said = await runCommand(processOn(dir, fake.fetch, 1002), fake.fetch, 192)
    expect(said).toContain(`at ${until} at the latest`)
    for (const text of [told.text, said]) expect(text).not.toContain('few seconds')
    expect(fake.orders).toEqual([])
  }, 20_000)

  it('is told again to a client that stopped waiting before it heard', async () => {
    const { dir, fake } = await approvedFolder()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    await agent.call('want', {})
    const again = await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {})
    const orderId = fake.orders[0]?.orderId
    expect(again.text).toContain(
      `Nothing waits to be booked. The last want, for "H100 hour", went out as order ${orderId}.`,
    )
    expect(again.text).not.toContain('Nothing was booked')
    expect(again.structured).toMatchObject({ status: 'already_ordered', order: orderId })
    expect(fake.orders).toHaveLength(1)
  }, 20_000)

  it('goes out as one order when two apps carry it on at once', async () => {
    const { dir, fake, approved } = await approvedFolder()
    // Neither hears the approval until both have asked for it, so both go to order it.
    let reads = 0
    let both = () => {}
    const asked = new Promise<void>((done) => {
      both = done
    })
    const together = (async (input, init) => {
      if (new URL(String(input)).pathname.endsWith('/booking')) {
        reads += 1
        if (reads === 2) both()
        await asked
      }
      return fake.fetch(input, init)
    }) as Send
    const said = await Promise.all(
      [1001, 1002].map((pid) => runCommand(processOn(dir, together, pid), together, 192)),
    )
    expect(reads).toBe(2)
    expect(fake.orders.map((o) => o.commitmentId)).toEqual([approved])
    // The one that didn't send it says so.
    expect(said.filter((s) => /nothing more was sent/.test(s))).toHaveLength(1)
  }, 20_000)

  it('stays kept when its person asks for something else first', async () => {
    const { dir, store, fake, approved } = await approvedFolder()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const { business_name: _, country: __, ...other } = wanted(100)
    const told = await agent.call('want', other)
    expect(told.text).toContain('is still kept. Call want with no arguments to book it.')
    expect(await loadPendingWant(store)).toMatchObject({ want: { quantity: 192 } })
    await agent.call('want', {})
    expect(fake.orders.at(-1)?.commitmentId).toBe(approved)
  }, 20_000)
})

describe('a kept want with no approved booking', () => {
  it('opens one bargain when two apps carry it on, and the other says how to follow it', async () => {
    const { dir, store, fake } = await mandatedFolder({ offer: listed })
    const opened: string[] = []
    // Avow never answers, so the first bargain is still open when the second app asks.
    const waiting = (async (input, init) => {
      if (new URL(String(input)).pathname !== SANDBOX_PATHS.threadOrders)
        return fake.fetch(input, init)
      opened.push(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)).orderId)
      return new Promise<Response>(() => {})
    }) as Send
    const runs = [1001, 1002].map((pid) => {
      const said: string[] = []
      void runCommand(processOn(dir, waiting, pid), waiting, 192).then((s) => said.push(s))
      return said
    })
    await vi.waitFor(() => expect(runs.flat()).toHaveLength(1), { timeout: 10_000 })
    expect(opened).toHaveLength(1)
    expect(runs.flat()[0]).toContain(`negotiate ${opened[0]}`)
    expect(await loadPendingWant(store)).toBeNull()

    // An app opened later hears of the bargain too, and opens none.
    const told = await mcpAgent(dir, { fetch: waiting }).call('want', {})
    expect(told.structured).toMatchObject({ status: 'already_ordered', order: opened[0] })
    expect(opened).toHaveLength(1)
  }, 20_000)

  it('goes with the tender the command posts for it, so it never books beside the award', async () => {
    const { dir, store, fake } = await mandatedFolder()
    const { want } = (await loadPendingWant(store)) as PendingWant
    // The tender is posted, and the run stops while it waits for the close.
    tendered.want = async (_, p) => {
      p.onTender?.({
        carried: false,
        tender: {
          want,
          item: 'Test H100 hour',
          invited: [],
          noticeHash: `0x${'7e'.repeat(32)}`,
          closesAt: BigInt(Math.floor(Date.now() / 1000) + 300),
        } as unknown as WantTenderStarted['tender'],
      })
      throw new Error('Stopped waiting for the close')
    }
    const said: string[] = []
    const run = runWant([...flagsFor(192), '--tender'], {
      store: processOn(dir, fake.fetch, 1002).store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text) => said.push(text),
      err: (text) => said.push(text),
    })
    await expect(run).rejects.toThrow(/^Stopped waiting for the close$/)
    expect(await loadPendingWant(store)).toBeNull()
  }, 20_000)

  it('is given back when Avow refuses its order, so the next call books it', async () => {
    const { dir, store, fake } = await mandatedFolder()
    const refusing = answering(fake, SANDBOX_PATHS.serviceOrders, refused)
    const told = await mcpAgent(dir, { fetch: refusing, pollEvery: 20 }).call('want', {})
    expect(told.text).toContain('This want is still kept. Call want with no arguments')
    expect(await loadPendingWant(store)).toMatchObject({ want: { quantity: 192 } })
    await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {})
    expect(fake.orders).toHaveLength(1)
    expect(await loadPendingWant(store)).toBeNull()
  }, 20_000)
})

/** A folder whose app closed before it heard its person moved the setup, and whose agent is approved. */
async function movedFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'avow-kept-want-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const fake = avow()
  let open = true
  const asking = ((input, init) =>
    open ? fake.fetch(input, init) : new Promise<Response>(() => {})) as Send
  await processOn(dir, asking, 1001).want.call(wanted(192))
  open = false
  fake.move()
  await connect(fake, store)
  expect(await loadPendingWant(store)).not.toHaveProperty('moved')
  return { dir, store, fake }
}

describe('a want whose setup its person moved to a business they already have', () => {
  it('books within that business, though the app that asked closed before it heard of the move', async () => {
    const { dir, store, fake } = await movedFolder()
    const told = await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {})
    expect(told.text).toContain(
      `connected to ${BUYER}, the business your person already has. They approved no booking there`,
    )
    expect(told.text).not.toMatch(/hands every booking|by the setup your person approved/)
    const terms = fake.asks[0]?.terms as { booking: { commitmentId: string } }
    expect(fake.orders).toHaveLength(1)
    expect(fake.orders[0]?.commitmentId).not.toBe(terms.booking.commitmentId)
    expect(await loadPendingWant(store)).toBeNull()
  }, 20_000)

  it.each(['the MCP server', 'the command'])(
    'is reported by %s with what was asked, since the setup is no part of that business',
    async (by) => {
      const { dir, fake } = await movedFolder()
      const { heard, fetch } = hearing(fake)
      if (by === 'the command') await runCommand(processOn(dir, fetch, 1002), fetch, 192)
      else await mcpAgent(dir, { fetch, pollEvery: 20 }).call('want', {})
      const [report] = heard.filter((h) => h.path === SANDBOX_PATHS.wants)
      expect(report?.body).toMatchObject({ asked: { want: { quantity: 192 } } })
      expect(fake.orders).toHaveLength(1)
    },
    20_000,
  )
})

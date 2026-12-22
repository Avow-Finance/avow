import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEMO_GPU_SUPPLIER,
  pairingCode,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  verifyApiRequest,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { loadAgentItem, memoryStore, saveAgentItem, write } from '../sandbox/store.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { SELLER, testSellersList } from '../test/test-sellers.js'
import { type AgentPlace, agentNameOf, folderAgent, homeAgent } from './agent-home.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { readSetupInput } from './setup-input.js'

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getCode: async () => '0x6080',
  }),
}))

const { mcpAgent } = await import('./mcp.js')
const { approvalOpener } = await import('./open-approval.js')
const { buyWith, folderNamesDemoGpu, onceConnected, SETUP_BOOKS_NOTHING, WANT_FIRST } =
  await import('./want-first.js')
const { TOOL_SET_OF } = await import('./tool-sets.js')

/** The phrase every answer and description before authority uses to send a purchase to want. */
const SENDS_TO_WANT = /call want with (their|your person's) words/

/** Everything a model reads about a listed tool: its description, title and guidance. */
type Listed = { name: string; title: string; description: string; inputSchema: object }
const readOf = (t: Listed) =>
  `${t.title} ${t.description} ${(t.inputSchema as { description?: string }).description ?? ''}`

/** Avow's API as a sequence needs it: the deployment with its test sellers, and a connect. */
function avow(
  answer: (path: string, body: Record<string, unknown>) => Response | null = () => null,
) {
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    if (path === '/config.json') return json(wire({ ...deployment, testSellers: testSellersList }))
    const body = init?.body
      ? (JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as Record<string, unknown>)
      : {}
    if (path === SANDBOX_PATHS.openAgentRequests && init?.body) {
      const checked = verifyApiRequest({
        audience: deployment.apiUrl,
        chainId: deployment.chainId,
        method: 'POST',
        path,
        body: init.body as Uint8Array,
        authorization: new Headers(init.headers).get('authorization'),
      })
      if (!checked.ok) return json({ error: { reason: checked.reason } }, 401)
      const signer = checked.value.credentials.signer.toLowerCase()
      return json({
        agentKey: signer,
        label: 'Research agent',
        pairingCode: pairingCode(signer as `0x${string}`),
        requestedAt: String(Math.floor(Date.now() / 1000)),
        expiresAt: String(Math.floor(Date.now() / 1000) + 3600),
        signingKey: null,
        state: 'open',
      })
    }
    return answer(path, body) ?? json({ error: { reason: 'request.invalid' } }, 404)
  }) as typeof globalThis.fetch
  return { fetch, paths }
}

function recordingOpener() {
  const launched: (readonly string[])[] = []
  const opener = approvalOpener({
    place: () => ({ platform: 'darwin', env: {}, client: 'claude-code' }),
    launch: async (_command, args) => {
      launched.push(args)
      return true
    },
  })
  return { opener, launched }
}

/** A folder on disk whose agent is connected under a mandate naming one test seller's services. */
async function connectedFolder(o: { demoGpu: boolean; otherAdapter?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'avow-want-first-'))
  await connectedAt(join(dir, SANDBOX_DIR), o)
  return dir
}

/**
 * An agent's records, in the folder `state` names, connected under a mandate naming one test
 * seller's services, and Avow's demo GPU supplier's adapter where `demoGpu` says.
 */
async function connectedAt(state: string, o: { demoGpu: boolean; otherAdapter?: boolean }) {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const store = fileStore(state)
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('no agent')
  // The fixture reaches Avow's demo GPU supplier, which a mandate naming only a test seller doesn't.
  // A folder npm start set up can keep an adapter for a GPU supplier of the developer's own.
  const other = { id: 'sandbox-gpu', url: 'https://gpu.example.test' }
  const suppliers = [...(o.demoGpu ? item.suppliers : []), ...(o.otherAdapter ? [other] : [])]
  await saveAgentItem(store, { ...item, suppliers })
}

/** A connect ask's proposal naming one supplier, as the folder keeps it. */
function proposalNaming(supplier: string) {
  const p = readSetupInput({
    businessName: 'Acme Robotics',
    country: 'JP',
    name: 'Research agent',
    buyer: {
      suppliers: [supplier],
      perCommitment: 200,
      atOnce: 200,
      ends: '2099-12-31',
      reasons: { suppliers: 'a', perCommitment: 'b', atOnce: 'c', ends: 'd' },
    },
  })
  return { buyer: p.buyer, seller: null, reasons: { buyer: p.reasons.buyer, seller: null } }
}

describe('a capable model takes want for a purchase from any state', () => {
  it('reads want first, and nothing before authority sends a purchase anywhere else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-first-'))
    const { fetch } = avow()
    const agent = mcpAgent(dir, { fetch, pollEvery: 20 })
    const listed = (await agent.listed()) as Listed[]
    // The list a new folder shows leads with want, and holds book after the buying tools, since
    // Avow's quickstart prompt books the demo GPU supplier before the agent connects.
    expect(listed[0]?.name).toBe('want')
    expect(listed.at(-1)?.name).toBe('book')
    expect(
      listed
        .slice(0, -1)
        .every((t) => TOOL_SET_OF[t.name as keyof typeof TOOL_SET_OF] === 'buying'),
    ).toBe(true)
    // Each tool a model could take for a way in names want for a purchase, in what it reads.
    for (const name of ['status', 'connect', 'set_up_avow', 'test_sellers', 'enable_tools']) {
      const t = listed.find((l) => l.name === name)
      expect(t, name).toBeDefined()
      expect(readOf(t as Listed), name).toMatch(SENDS_TO_WANT)
    }
    const setUp = listed.find((t) => t.name === 'set_up_avow') as Listed
    expect(setUp.description).toMatch(/budget and no particular purchase/)
    expect(readOf(setUp)).toContain("don't call set_up_avow or test_sellers first")

    // At none, status says it in the text and in the structured answer alike.
    const none = await agent.call('status', {})
    expect(none.structured).toEqual({ at: 'none', next: WANT_FIRST })
    expect(none.text).toContain(WANT_FIRST)
    const noSetup = await agent.call('setup_status', {})
    expect(noSetup.structured).toMatchObject({ at: 'none', next: WANT_FIRST })
    expect(noSetup.text).toContain(WANT_FIRST)
    // A tool that needs authority refuses, and names want first too.
    const authority = await agent.call('authority', {})
    expect(authority.isError).toBe(true)
    expect(authority.text).toContain(WANT_FIRST)
    // A test seller's list names want before the steps to order one by hand.
    const sellers = await agent.call('test_sellers', {})
    expect(sellers.text).toContain(WANT_FIRST)
  })

  it('names want while a connect waits, and once connected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-first-'))
    const { fetch } = avow()
    const agent = mcpAgent(dir, { fetch, pollEvery: 20 })
    const waiting = await agent.call('connect', {})
    expect(waiting.structured).toMatchObject({ at: 'waiting', next: onceConnected(false) })
    expect(waiting.text).toContain(onceConnected(false))
    const status = await agent.call('status', {})
    expect(status.text).toContain(onceConnected(false))

    const connected = mcpAgent(await connectedFolder({ demoGpu: false }), { fetch })
    const told = await connected.call('status', {})
    expect(told.structured).toMatchObject({ at: 'connected' })
    expect(told.text).toMatch(SENDS_TO_WANT)
    expect(told.text).not.toContain('call book')
    const listed = (await connected.listed()).map((t) => t.name)
    expect(listed[0]).toBe('want')
    // Once connected, a mandate that reaches no GPU adapter lists no book.
    expect(listed).not.toContain('book')
  })

  it('says want alone where the folder keeps an adapter for some other GPU supplier', async () => {
    const { fetch } = avow()
    const other = mcpAgent(await connectedFolder({ demoGpu: false, otherAdapter: true }), {
      fetch,
    })
    const told = await other.call('status', {})
    expect(told.text).toContain(buyWith(false))
    expect(told.text).not.toContain(buyWith(true))
    expect(told.text).not.toContain(DEMO_GPU_SUPPLIER)
    // book still reaches that adapter, so it stays listed.
    expect((await other.listed()).map((t) => t.name)).toContain('book')
  })

  it("says book for Avow's demo GPU supplier and want for the rest, where the folder names it", async () => {
    const { fetch } = avow()
    const demo = mcpAgent(await connectedFolder({ demoGpu: true }), { fetch })
    const told = await demo.call('status', {})
    expect(told.text).toContain(buyWith(true))
    expect(told.text).not.toContain(buyWith(false))
    // Before it connects, the folder's connect ask is what names the supplier.
    const store = memoryStore()
    expect(await folderNamesDemoGpu(store)).toBe(false)
    await write(store, 'request', {
      agentKey: `0x${'1'.repeat(64)}`,
      businessId: null,
      trial: true,
    })
    expect(await folderNamesDemoGpu(store)).toBe(true)
    await write(store, 'request', {
      agentKey: `0x${'1'.repeat(64)}`,
      businessId: null,
      proposal: proposalNaming(DEMO_GPU_SUPPLIER),
    })
    expect(await folderNamesDemoGpu(store)).toBe(true)
    await write(store, 'request', {
      agentKey: `0x${'1'.repeat(64)}`,
      businessId: null,
      proposal: proposalNaming(SELLER),
    })
    expect(await folderNamesDemoGpu(store)).toBe(false)
    // A request file that doesn't read as one names nothing.
    await write(store, 'request', {
      agentKey: `0x${'1'.repeat(64)}`,
      businessId: null,
      proposal: { buyer: { suppliers: [DEMO_GPU_SUPPLIER] } },
    })
    expect(await folderNamesDemoGpu(store)).toBe(false)
    expect(onceConnected(true)).toContain(
      `call book for Avow's demo GPU supplier (${DEMO_GPU_SUPPLIER})`,
    )
    expect(WANT_FIRST).toContain(`${DEMO_GPU_SUPPLIER}, which only book reaches`)
  })

  it("keeps book apart, as Avow's demo GPU supplier's alone, listed where the mandate reaches it", async () => {
    const { fetch } = avow()
    const demo = mcpAgent(await connectedFolder({ demoGpu: true }), { fetch })
    const book = ((await demo.listed()) as Listed[]).find((t) => t.name === 'book')
    expect(book).toBeDefined()
    const b = book as Listed
    expect(b.title).toBe("Book Avow's demo GPU supplier")
    expect(b.description).toMatch(/^Books Avow's demo GPU supplier only/)
    expect(b.description).toContain('call want instead')
    expect(readOf(b)).toMatch(/never reaches the test sellers/)
    // want's own description is the one that reads as the general way to buy.
    const want = ((await demo.listed()) as Listed[]).find((t) => t.name === 'want') as Listed
    expect(want.description).toMatch(/^Call it first for anything your person wants to buy/)
    expect(b.description).not.toMatch(/^Call it first/)
  })

  it('refuses a setup whose categories could never book the test seller it names', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-first-'))
    const { fetch, paths } = avow()
    const agent = mcpAgent(dir, { fetch, pollEvery: 20 })
    const refused = await agent.call('set_up_avow', {
      businessName: 'Acme Robotics',
      country: 'JP',
      name: 'Research agent',
      buyer: {
        suppliers: [SELLER],
        categories: ['compute'],
        perCommitment: 400,
        atOnce: 400,
        ends: '2099-12-31',
        reasons: {
          suppliers: 'The seller with H100 hours',
          categories: 'GPUs',
          perCommitment: 'The budget',
          atOnce: 'The budget',
          ends: 'A week out',
        },
      },
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('buyer.categories names compute')
    expect(refused.text).toContain('sells only service')
    expect(refused.text).toContain(WANT_FIRST)
    // Nothing reached Avow's setup route.
    expect(paths).not.toContain(SANDBOX_PATHS.setupRequests)
  })

  it('turns a near word on as its set, and answers an unknown one with every set and want', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-first-'))
    const agent = mcpAgent(dir, { fetch: avow().fetch })
    const bargain = await agent.call('enable_tools', { sets: ['bargain'] })
    expect(bargain.isError).toBe(false)
    expect(bargain.structured).toMatchObject({ added: ['negotiation'] })
    const unknown = await agent.call('enable_tools', { sets: ['shopping'] })
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain('The sets are buying, selling, negotiation')
    expect(unknown.text).toContain('call want with their words')
  })
})

/** A named agent kept in a home folder made for the test, with its folder made as init makes it. */
function namedAgent(): AgentPlace & { kind: 'home' } {
  const name = agentNameOf('researcher')
  if (name === null) throw new Error('no name')
  const place = homeAgent(name, mkdtempSync(join(tmpdir(), 'avow-want-first-home-')))
  mkdirSync(place.state, { recursive: true, mode: 0o700 })
  return place as AgentPlace & { kind: 'home' }
}

/**
 * Every command line in a text that acts on one agent, as the word that follows the command's
 * name. The commands that pick their own agent, init and agent, are left out.
 */
const agentWordsIn = (text: string): string[] =>
  [...text.matchAll(/(?<![\w/@:-])avow-sandbox(?:@\S+)? (\S+)/g)]
    .map((m) => m[1] as string)
    .filter((w) => w !== 'init' && w !== 'agent' && w !== 'update' && w !== 'remove')

describe('want first, for an agent kept anywhere', () => {
  const places: [string, () => { place: AgentPlace; flag: string }][] = [
    [
      'a named agent',
      () => {
        const place = namedAgent()
        return { place, flag: '--agent' }
      },
    ],
    [
      'a folder agent',
      () => ({
        place: folderAgent(mkdtempSync(join(tmpdir(), 'avow-want-first-'))),
        flag: '--dir',
      }),
    ],
  ]

  for (const [kind, make] of places) {
    it(`sends a purchase to want before authority, with each command line naming ${kind}`, async () => {
      const { place, flag } = make()
      const { fetch } = avow()
      const agent = mcpAgent(place, { fetch, pollEvery: 20 })
      const listed = (await agent.listed()) as Listed[]
      expect(listed[0]?.name).toBe('want')
      const none = await agent.call('status', {})
      expect(none.structured).toEqual({ at: 'none', next: WANT_FIRST })
      const noSetup = await agent.call('setup_status', {})
      const authority = await agent.call('authority', {})
      const sellers = await agent.call('test_sellers', {})
      const texts = [none, noSetup, authority, sellers].map((a) => a.text)
      for (const text of texts) expect(text).toContain(WANT_FIRST)
      const lines = [...texts, ...listed.map((t) => JSON.stringify(t))].flatMap(agentWordsIn)
      // Every command line names this agent, the way the server's agent is named.
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.every((w) => w === flag)).toBe(true)
      const waiting = await agent.call('connect', {})
      expect(waiting.structured).toMatchObject({ at: 'waiting', next: onceConnected(false) })
      expect(agentWordsIn(waiting.text).every((w) => w === flag)).toBe(true)
    })
  }

  it("says book for Avow's demo GPU supplier to a named agent whose mandate or ask names it", async () => {
    const { fetch } = avow()
    const demo = namedAgent()
    await connectedAt(demo.state, { demoGpu: true })
    const told = await mcpAgent(demo, { fetch }).call('status', {})
    expect(told.text).toContain(buyWith(true))
    expect(told.text).not.toContain(buyWith(false))
    expect(agentWordsIn(told.text).every((w) => w === '--agent')).toBe(true)

    const plain = namedAgent()
    await connectedAt(plain.state, { demoGpu: false })
    const plainTold = await mcpAgent(plain, { fetch }).call('status', {})
    expect(plainTold.text).toContain(buyWith(false))
    expect(plainTold.text).not.toContain(DEMO_GPU_SUPPLIER)

    // Before it connects, the named agent's own connect ask is what names the supplier.
    const asking = namedAgent()
    expect(await folderNamesDemoGpu(fileStore(asking.state))).toBe(false)
    await write(fileStore(asking.state), 'request', {
      agentKey: `0x${'1'.repeat(64)}`,
      businessId: null,
      trial: true,
    })
    expect(await folderNamesDemoGpu(fileStore(asking.state))).toBe(true)
  })
})

describe('a request an agent asks for', () => {
  const ID = 'ef'.repeat(16)

  function requestAvow() {
    const asks: Record<string, unknown>[] = []
    let state: Record<string, unknown> = { state: 'waiting' }
    const asRequest = () => ({
      id: ID,
      businessId: 'sandbox-buyer',
      agentKey: `0x${'11'.repeat(20)}`,
      requestedAt: '1800000000',
      expiresAt: '1800086400',
      ...asks[0],
      basis: { mandate: `0x${'ab'.repeat(32)}`, supplier: LOCK, supplierChanges: '0' },
      status: state,
    })
    const { fetch } = avow((path, body) => {
      if (path === SANDBOX_PATHS.approvalRequests) {
        asks.push(body)
        return json(asRequest())
      }
      if (path === SANDBOX_PATHS.approvalRequest(ID)) return json(asRequest())
      return null
    })
    return {
      fetch,
      asks,
      set: (s: Record<string, unknown>) => {
        state = s
      },
    }
  }

  it('reads its kind from the fields, opens the page once and leads with the link', async () => {
    const dir = await connectedFolder({ demoGpu: false })
    const api = requestAvow()
    const { opener, launched } = recordingOpener()
    const agent = mcpAgent(dir, { fetch: api.fetch, opener, pollEvery: 20 })
    // No kind, and a supplier alone, which only name_supplier takes.
    const asked = await agent.call('request_change', { supplier: 'sandbox-gpu' })
    expect(asked.isError).toBe(false)
    expect(api.asks[0]).toMatchObject({ kind: 'name_supplier' })
    const link = `https://testnet.avow.finance/#sign-${ID}`
    expect(launched).toEqual([[link]])
    expect(asked.structured).toMatchObject({ opened: true, link })
    expect(asked.text.split('\n\n')[0]).toContain(
      'Opened the page where your person approves this with their passkey',
    )
    expect(asked.text.split('\n\n')[0]).toContain(link)
    // Asking again answers with the same request and opens nothing more.
    const again = await agent.call('request_change', {
      kind: 'name_supplier',
      supplier: 'sandbox-gpu',
    })
    expect(again.structured).toMatchObject({ opened: false })
    expect(again.text.split('\n\n')[0]).toContain(`Send your person this link`)
    expect(launched).toHaveLength(1)

    // request_status with no id reads the one request that waits, with a wait sent as text.
    const read = await agent.call('request_status', { wait_seconds: '0' })
    expect(read.isError).toBe(false)
    expect(read.structured).toMatchObject({ id: ID, state: 'waiting' })
    api.set({ state: 'declined', at: '1800000100' })
    const none = await agent.call('request_status', {})
    expect(none.isError).toBe(true)
    expect(none.text).toMatch(/No request this folder asked for still waits/)
    const byId = await agent.call('request_status', { id: ID })
    expect(byId.structured).toMatchObject({ id: ID, state: 'declined' })
  })

  it('says exactly which kind to send when the fields name none or several', async () => {
    const dir = await connectedFolder({ demoGpu: false })
    const api = requestAvow()
    const agent = mcpAgent(dir, { fetch: api.fetch })
    const empty = await agent.call('request_change', {})
    expect(empty.isError).toBe(true)
    expect(empty.text).toContain('kind is missing')
    expect(empty.text).toContain('Send kind change with')
    const mixed = await agent.call('request_change', { supplier: 'x', per_commitment: 5 })
    expect(mixed.text).toContain('belong to name_supplier and change')
    // A cap alone never opens the lock to every listed supplier.
    const cap = await agent.call('request_change', { cap: '400' })
    expect(cap.isError).toBe(true)
    expect(cap.text).toContain('Send kind open_mode with cap')
    expect(api.asks).toEqual([])
  })
})

describe('a setup set_up_avow proposes', () => {
  it('says want would have approved one booking, since it approves none', () => {
    expect(SETUP_BOOKS_NOTHING).toContain('want would have proposed one booking at an agreed price')
    expect(SETUP_BOOKS_NOTHING).toContain('cancel_setup')
  })
})

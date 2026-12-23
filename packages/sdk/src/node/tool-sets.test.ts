import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it } from 'vitest'
import { loadAgentItem, memoryStore, saveAgentItem } from '../sandbox/store.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { tempFolder } from '../test/temp.js'
import { machineFacts } from './listen-lock.js'
import { MCP_TOOLS, toolSetsLine } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import {
  keepToolSets,
  keptToolSets,
  readToolSets,
  TOOL_SET_OF,
  TOOL_SETS,
  toolSetsInUse,
  toolsIn,
} from './tool-sets.js'
import { WORKERS_DIR } from './worker-socket.js'

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node', 'mcp.js')
const PAGE = readFileSync(
  join(import.meta.dirname, '../../../../fern/docs/pages/tools.mdx'),
  'utf8',
)

/** The tools a first buy needs, which every server lists. */
/** The buying tools in the order a new folder lists them, want first. */
const BUYING = [
  'want',
  'status',
  'connect',
  'set_up_avow',
  'setup_status',
  'cancel_setup',
  'authority',
  'test_sellers',
  'check',
  'order',
  'confirm_booking',
  'request_change',
  'request_status',
  'commitments',
  'verify',
  'top_up',
  'enable_tools',
]

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

async function start(dir: string, extra: readonly string[] = [], env: Record<string, string> = {}) {
  client = new Client({ name: 'avow-test', version: '0.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER, '--dir', dir, ...extra],
      env: { ...(process.env as Record<string, string>), ...env },
      stderr: 'ignore',
    }),
  )
  return client
}
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort()

describe('the tool sets', () => {
  it('put every tool the server has in one set, and leave no set empty', () => {
    expect(Object.keys(TOOL_SET_OF).sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort())
    for (const set of TOOL_SETS) expect(Object.values(TOOL_SET_OF), set).toContain(set)
    expect(toolsIn(TOOL_SETS).sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort())
  })

  it('list the buying tools by default, which take a first buy to a checked commitment', () => {
    expect([...toolsIn([])].sort()).toEqual([...BUYING].sort())
    // Buying is always on, so naming another set only adds to it.
    expect(toolsIn(['workers'])).toEqual(
      expect.arrayContaining([...BUYING, 'delegate', 'slices', 'end_slice']),
    )
  })

  it('read set names from a flag, a variable or a tool, and keep unknown words apart', () => {
    expect(readToolSets('selling, workers')).toEqual({ sets: ['selling', 'workers'], unknown: [] })
    expect(readToolSets(['ALL']).sets).toEqual([...TOOL_SETS])
    expect(readToolSets('')).toEqual({ sets: [], unknown: [] })
    expect(readToolSets('selling,shopping')).toEqual({ sets: ['selling'], unknown: ['shopping'] })
    // A word a model reaches for reads as the set it plainly means, which grants nothing.
    expect(readToolSets(['bargain', 'sell'])).toEqual({
      sets: ['selling', 'negotiation'],
      unknown: [],
    })
  })

  it('keep both sets when two calls turn one on at once, from two stores on one folder', async () => {
    const dir = tempFolder('avow-sets-')
    for (let i = 0; i < 5; i += 1) {
      const state = join(dir, String(i))
      await Promise.all([
        keepToolSets(fileStore(state), ['selling']),
        keepToolSets(fileStore(state), ['auctions']),
      ])
      expect(await keptToolSets(fileStore(state))).toEqual(['selling', 'auctions'])
    }
  })

  it('keep both sets when two servers on one folder turn one on at once', async () => {
    const facts = machineFacts()
    /** A store as another process has it: a name of its own on the lock, and no shared turn. */
    const server = (state: string, pid: number) => ({
      ...fileStore(state, {
        facts: { ...facts, me: { ...facts.me, pid }, exists: () => true, startOf: () => null },
      }),
      place: `process ${pid}`,
    })
    const dir = tempFolder('avow-sets-')
    for (let i = 0; i < 5; i += 1) {
      const state = join(dir, String(i))
      await Promise.all([
        keepToolSets(server(state, 1001), ['selling']),
        keepToolSets(server(state, 1002), ['auctions']),
      ])
      expect(await keptToolSets(fileStore(state))).toEqual(['selling', 'auctions'])
    }
  })

  it('keep the sets turned on in the folder, adding to what it kept', async () => {
    const store = memoryStore()
    expect(await keptToolSets(store)).toEqual([])
    expect(await keepToolSets(store, ['selling'])).toEqual(['selling'])
    expect(await keepToolSets(store, ['buying', 'auctions'])).toEqual(['selling', 'auctions'])
    expect(await keptToolSets(store)).toEqual(['selling', 'auctions'])
    // A file that doesn't read keeps nothing, rather than stopping the server.
    await store.write('tool-sets', 'not json')
    expect(await keptToolSets(store)).toEqual([])
  })

  it('turn on what a folder already uses, so an existing setup keeps its tools', async () => {
    const none = async () => [] as string[]
    /** A folder connected under a mandate that reaches no GPU adapter, so book isn't listed. */
    const connected = async () => {
      const made = await folderWithAgent('sandbox-buyer', { suppliers: ['x'], categories: [] })
      const item = await loadAgentItem(made.store)
      if (!item) throw new Error('no agent')
      const store = memoryStore()
      await saveAgentItem(store, { ...item, suppliers: [] })
      return store
    }
    // A folder that hasn't connected lists book, which Avow's quickstart prompt books.
    expect(await toolSetsInUse(memoryStore(), none)).toEqual(['gpu_demo'])
    const store = await connected()
    expect(await toolSetsInUse(store, none)).toEqual([])
    await store.write('seller-ask', '{}')
    await store.write('threads', '{"threads":[]}')
    await store.write('auctions', '{"auctions":[]}')
    expect(await toolSetsInUse(store, none)).toEqual(['selling', 'negotiation', 'auctions'])
    // A GPU booking waiting on its administrator is one only book makes.
    const gpu = await connected()
    await gpu.write('bookings', '{"bookings":[]}')
    expect(await toolSetsInUse(gpu, none)).toEqual(['gpu_demo'])
    // A mandate that reaches the demo GPU supplier keeps an adapter for it, so book stays listed.
    const demo = await folderWithAgent('sandbox-buyer', { suppliers: ['x'], categories: [] })
    expect(await toolSetsInUse(demo.store, none)).toEqual(['gpu_demo'])
    expect(await toolSetsInUse(await connected(), async () => ['0123456789ab'])).toEqual([
      'workers',
    ])
    // A record that can't be read counts as one there.
    const broken = await connected()
    await broken.write('services', 'not json')
    expect(await toolSetsInUse(broken, none)).toEqual(['selling', 'negotiation'])
  })

  it('are listed in the tools reference, each with every tool in it', () => {
    const start = PAGE.indexOf('\n### Tool sets\n')
    expect(start).toBeGreaterThanOrEqual(0)
    const section = PAGE.slice(start, PAGE.indexOf('\n### ', start + 5))
    for (const set of TOOL_SETS) {
      const row = new RegExp(`^\\| \`${set}\` \\|[^|]+\\|(.+)\\|$`, 'm').exec(section)?.[1] ?? ''
      expect(row, set).not.toBe('')
      const listed = [...row.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).sort()
      const inSet = Object.entries(TOOL_SET_OF)
        .filter(([, s]) => s === set)
        .map(([t]) => t)
        .sort()
      expect(listed, set).toEqual(inSet)
    }
  })
})

describe('the MCP server with tool sets', () => {
  it('lists the buying tools in a new folder, and still answers a tool it does not list', async () => {
    const c = await start(tempFolder('avow-sets-'))
    // A new folder's list leads with want, and holds book after the buying tools until it connects.
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual([...BUYING, 'book'])
    expect(c.getServerCapabilities()?.tools?.listChanged).toBe(true)
    expect(c.getInstructions()).toContain('call enable_tools with that set')
    // A tool from a set that's off answers as it always did, here refusing until the agent connects.
    const offers = await c.callTool({ name: 'offers', arguments: {} })
    const text = (offers.content as { text: string }[])[0]?.text ?? ''
    expect(text).not.toContain("There's no tool named")
    expect(offers.isError).toBe(true)
  }, 30_000)

  it('turns a set on with enable_tools, tells the client, and keeps it for the next start', async () => {
    const dir = tempFolder('avow-sets-')
    const c = await start(dir)
    await names(c)
    let told = 0
    c.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      told += 1
    })
    const asked = await c.callTool({ name: 'enable_tools', arguments: { sets: ['selling'] } })
    expect(asked.isError).toBe(false)
    // A folder that hasn't connected lists book as well, in gpu_demo.
    expect(asked.structuredContent).toMatchObject({
      sets: ['buying', 'selling', 'gpu_demo'],
      added: ['selling'],
    })
    await expect.poll(() => told).toBe(1)
    expect(await names(c)).toContain('publish_offer')
    // Asking again changes nothing, so the client hears nothing new.
    await c.callTool({ name: 'enable_tools', arguments: { sets: ['selling'] } })
    const refused = await c.callTool({ name: 'enable_tools', arguments: { sets: ['shopping'] } })
    expect(refused.isError).toBe(true)
    const refusal = (refused.content as { text: string }[])[0]?.text ?? ''
    expect(refusal).toContain('Nothing was turned on')
    // The refusal names every set and what it's for, and sends a purchase to want.
    for (const set of TOOL_SETS) expect(refusal).toContain(set)
    expect(refusal).toContain('call want with their words')
    expect(refused.structuredContent).toMatchObject({ unknown: ['shopping'], added: [] })
    expect(told).toBe(1)
    await c.close()
    const again = await start(dir)
    expect(await names(again)).toEqual(
      [
        ...BUYING,
        'book',
        ...Object.keys(TOOL_SET_OF).filter(
          (t) => TOOL_SET_OF[t as keyof typeof TOOL_SET_OF] === 'selling',
        ),
      ].sort(),
    )
  }, 30_000)

  it('lists the sets --tools and AVOW_MCP_TOOLS name, and what the folder already uses', async () => {
    const dir = tempFolder('avow-sets-')
    mkdirSync(join(dir, SANDBOX_DIR, WORKERS_DIR, '0123456789ab'), { recursive: true })
    await fileStore(join(dir, SANDBOX_DIR)).write('threads', '{"threads":[]}')
    const c = await start(dir, ['--tools', 'auctions'], { AVOW_MCP_TOOLS: 'advanced' })
    const listed = await names(c)
    for (const tool of ['delegate', 'negotiate', 'post_tender', 'search_offers']) {
      expect(listed).toContain(tool)
    }
    expect(listed).not.toContain('publish_offer')
  }, 30_000)

  it('adds the server with the sets --tools names, and refuses a set that does not exist', () => {
    const dir = tempFolder('avow-sets-add-')
    // mcp add gives a client the agent a folder keeps, so the folder keeps one.
    mkdirSync(join(dir, '.avow'))
    const home = tempFolder('avow-sets-home-')
    const run = spawnSync(
      process.execPath,
      [SERVER, 'add', 'config', '--tools', 'selling,workers'],
      {
        cwd: dir,
        // It keeps a copy of the server in the home folder, so the run gets one of its own.
        env: { ...process.env, HOME: home, USERPROFILE: home },
        encoding: 'utf8',
      },
    )
    expect(run.status).toBe(0)
    const servers: Record<string, { args: string[] }> = JSON.parse(run.stdout).mcpServers
    expect(Object.values(servers)[0]?.args.slice(1)).toEqual([
      '--dir',
      dir,
      '--tools',
      'selling,workers',
    ])
    const wrong = spawnSync(process.execPath, [SERVER, 'add', 'config', '--tools', 'shopping'], {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(wrong.status).toBe(1)
    expect(wrong.stderr).toContain("There's no tool set named shopping")
    expect(toolSetsLine(null)).toContain('--tools all')
  }, 30_000)
})

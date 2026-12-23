import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRequestClient } from '../http.js'
import { mcpServed, placeWords } from '../mcp-entry.js'
import { memoryStore, type SandboxStore } from '../sandbox/store.js'
import { avow } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { INSTRUCTIONS } from './mcp-instructions.js'

/** The tools a person can browse with before anything is signed in or set up. */
const BROWSING = ['want', 'status', 'test_sellers'] as const

const words = placeWords({
  instructions: 'These tools browse sellers on Avow, on testnet with test dollars.',
  keptIn: 'your Avow connection',
  anotherAgent: 'one you add as another connection',
  here: 'this connection',
  keyStays: 'Avow keeps the key that signs for this agent, and it can move no money.',
})

const ask = (method: string, params: object = {}, id = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params })

type Fake = ReturnType<typeof avow>

/** One person's agent on a server that holds many, with what it asks Avow and under which name. */
function connection(fake: Fake, o: { client?: string; store?: SandboxStore } = {}) {
  const labels: (string | null)[] = []
  const store = o.store ?? memoryStore()
  const { client } = o
  const served = mcpServed({
    store,
    words,
    tools: BROWSING,
    pollEvery: 20,
    ...(client === undefined ? {} : { client: () => client }),
    fetch: (async (input, init) => {
      const headers = new Headers(init?.headers)
      if (headers.has('authorization')) labels.push(headers.get('avow-client'))
      return fake.fetch(input, init)
    }) as typeof fetch,
  })
  const send = async (method: string, params?: object) =>
    JSON.parse((await served.handle(ask(method, params))) ?? 'null')
  const call = async (name: string, args: object = {}) =>
    (await send('tools/call', { name, arguments: args })).result as {
      content: { text: string }[]
      structuredContent: Record<string, unknown>
      isError: boolean
    }
  return { served, store, labels, send, call }
}

const want = {
  what: 'H100 hour',
  quantity: 192,
  deliver_by: new Date(Date.now() + 48 * 3600_000).toISOString(),
  max_total: 400,
  asked_in_words: '192 H100 hours, no more than $400',
  business_name: 'Zushi Labs',
  country: 'JP',
}

/** Words that are true only of an agent kept in a folder on the person's own computer. */
const FOLDER_WORDS = /(?<!\w)\.avow\b|npx |this machine|this folder|the folder/i

/** The sentences that hold any, so a failure names them. */
const folderWordsIn = (text: string) => text.split(/(?<=\.) /).filter((s) => FOLDER_WORDS.test(s))

const cwd = process.cwd()
let empty = ''
beforeEach(() => {
  empty = mkdtempSync(join(tmpdir(), 'avow-served-'))
  process.chdir(empty)
  // Anything that reached past the fetch it was given would ask the network.
  vi.stubGlobal('fetch', async (input: unknown) => {
    throw new Error(`reached past its own fetch to ${String(input)}`)
  })
})
afterEach(() => {
  process.chdir(cwd)
  vi.unstubAllGlobals()
  setRequestClient(null)
})

describe('the MCP tools on a server of your own', () => {
  it('answers each request with its answer, and a notice with none', async () => {
    const { served, send } = connection(avow())
    const started = await send('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-ai' },
    })
    expect(started.result).toMatchObject({
      protocolVersion: '2025-06-18',
      // Nothing carries a message to the client that it didn't ask for.
      capabilities: { tools: { listChanged: false } },
      instructions: words.instructions,
    })
    expect(
      await served.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    ).toBeNull()
    expect(await served.handle('{')).toContain('"error"')
    const both = await served.handle(`[${ask('ping', {}, 1)},${ask('ping', {}, 2)}]`)
    expect(JSON.parse(both ?? '')).toHaveLength(2)
  })

  it('has only the tools it was given, listed or not', async () => {
    const { send, call } = connection(avow())
    const { result } = await send('tools/list')
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([...BROWSING].sort())
    for (const name of ['connect', 'book', 'order', 'delegate', 'enable_tools', 'publish_offer']) {
      const refused = await call(name, {})
      expect(refused.isError, name).toBe(true)
      expect(refused.content[0]?.text).toBe(`There's no tool named ${name}.`)
    }
  })

  it('names no tool to buy with where it has none', async () => {
    const fake = avow()
    const served = mcpServed({
      store: memoryStore(),
      words,
      tools: ['test_sellers'],
      fetch: fake.fetch,
    })
    const send = async (method: string, params?: object) =>
      JSON.parse((await served.handle(ask(method, params))) ?? 'null').result
    const listed = JSON.stringify((await send('tools/list')).tools)
    const answer = (await send('tools/call', { name: 'test_sellers' })).content[0].text as string
    expect(answer).toContain('(test business)')
    for (const text of [listed, answer]) {
      expect(text).not.toMatch(
        /call (want|check|order|enable_tools|connect)|request_change|set_up_avow/,
      )
    }
    // With want beside it, the answer says to call it.
    expect((await connection(fake).call('test_sellers')).content[0]?.text).toContain('call want')
    fake.end()
  })

  it("speaks of no folder, command or machine, and keeps a seller's own words", async () => {
    const fake = avow()
    const { send, call } = connection(fake)
    expect(JSON.stringify((await send('tools/list')).result)).not.toMatch(FOLDER_WORDS)
    const answers = [
      await call('test_sellers'),
      await call('status'),
      await call('want', want),
      await call('want', want),
      await call('status'),
    ]
    for (const a of answers) expect(folderWordsIn(a.content[0]?.text ?? '')).toEqual([])
    expect(answers[2]?.structuredContent).toMatchObject({ status: 'waiting_for_approval' })
    expect(answers[2]?.content[0]?.text).toContain('Avow keeps the key that signs for this agent')
    expect(words.answer('This folder sells "a folder, this folder".')).toBe(
      'This connection sells "a folder, this folder".',
    )
    fake.end()
  })

  it("keeps each person's records and client apart, and writes no file", async () => {
    const [one, two] = [avow(), avow()]
    // A name this process set for itself never reaches either.
    setRequestClient('Terminal')
    const a = connection(one)
    const b = connection(two, { client: 'ChatGPT' })
    await a.send('initialize', { clientInfo: { name: 'claude-ai' } })
    await b.send('initialize', { clientInfo: { name: 'something it says' } })
    await Promise.all([
      a.call('want', want),
      b.call('want', { ...want, quantity: 96, asked_in_words: '96 H100 hours, no more than $400' }),
    ])
    expect(new Set(a.labels)).toEqual(new Set(['MCP: claude-ai']))
    expect(new Set(b.labels)).toEqual(new Set(['MCP: ChatGPT']))
    expect(one.asks).toHaveLength(1)
    expect(two.asks).toHaveLength(1)
    expect(await a.store.read('setup')).not.toBe(await b.store.read('setup'))
    // Another request over the same store, as after a restart, finds the same setup.
    const again = connection(one, { store: a.store })
    expect((await again.call('want')).structuredContent).toMatchObject({
      status: 'waiting_for_approval',
    })
    expect(existsSync(join(empty, '.avow'))).toBe(false)
    expect(readdirSync(empty)).toEqual([])
    one.end()
    two.end()
  })
})

describe('the server over stdio', () => {
  it('lists every tool and says the words of its folder, as before', async () => {
    const agent = mcpAgent(empty, { toolSets: ['selling', 'workers'] })
    const names = (await agent.listed()).map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['want', 'connect', 'delegate', 'publish_offer']))
    expect(INSTRUCTIONS).toContain("the agent's key never leaves this machine")
    expect((await agent.call('nothing', {})).text).toBe("There's no tool named nothing.")
  })
})

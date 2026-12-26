import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRequestClient } from '../http.js'
import { mcpServed, placeWords } from '../mcp-entry.js'
import { memoryStore, type SandboxStore } from '../sandbox/store.js'
import { avow, h100 } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { CARDS } from './mcp-cards.js'
import { INSTRUCTIONS } from './mcp-instructions.js'
import { testSellersTool } from './mcp-tools.js'
import { TOOL_SET_OF } from './tool-sets.js'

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
  seller: 'nobody named',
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

  /** Every string in a value, at any depth. */
  const stringsIn = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(stringsIn)
        : []

  /**
   * The tools a text sends a model to. A name with an underscore is a tool wherever it stands, and
   * one that is also a plain word, such as order, is one where the text says to use it.
   */
  const toolsNamedIn = (text: string) =>
    Object.keys(TOOL_SET_OF).filter((name) =>
      (name.includes('_')
        ? new RegExp(`\\b${name}\\b`)
        : new RegExp(
            `\\b(?:call|calling|with|give|giving|use|using|after|when|then|through) ${name}\\b`,
          )
      ).test(text),
    )

  const opened = { ...h100, negotiation: { open: ['unitPrice' as const], leadTime: null } }

  /** Everything a server can send a client that only lists the test sellers, by what it answers. */
  async function everythingSaid(tools?: readonly string[]) {
    const fake = avow({ offer: opened })
    const file = async () =>
      (await (await fake.fetch('https://sandbox.example/config.json')).json()) as Record<
        string,
        unknown
      >
    /** The sandbox's published file, changed as `edit` says. */
    const publishing = (edit: (file: Record<string, unknown>) => unknown) =>
      (async () => Response.json(edit(await file()))) as unknown as typeof fetch
    const sandboxes = {
      listed: fake.fetch,
      none: publishing(({ testSellers: _, ...rest }) => rest),
      unreadable: publishing((f) => ({ ...f, testSellers: 'nothing' })),
      down: (async () => {
        throw new Error('connect ECONNREFUSED')
      }) as typeof fetch,
    }
    const said: Record<string, string[]> = {}
    for (const [state, fetch] of Object.entries(sandboxes)) {
      const served = mcpServed({ store: memoryStore(), words, ...(tools ? { tools } : {}), fetch })
      const send = async (method: string, params?: object) =>
        JSON.parse((await served.handle(ask(method, params))) ?? 'null')
      said[`test_sellers, ${state}`] = stringsIn(await send('tools/call', { name: 'test_sellers' }))
      if (state !== 'listed') continue
      for (const method of ['initialize', 'tools/list', 'resources/list', 'prompts/list', 'ping']) {
        said[method] = stringsIn(await send(method))
      }
      for (const { card } of CARDS) {
        said[card.uri] = stringsIn(await send('resources/read', { uri: card.uri })).filter(
          (text) => text !== `Resource not found: ${card.uri}`,
        )
      }
      for (const name of tools ? Object.keys(TOOL_SET_OF) : []) {
        if (tools?.includes(name)) continue
        // The one answer that has to hold the name is the one that says it isn't there.
        said[`calling ${name}`] = stringsIn(await send('tools/call', { name })).filter(
          (text) => text !== `There's no tool named ${name}.`,
        )
      }
    }
    fake.end()
    return said
  }

  it('sends a model to no tool it lacks, in any string a server that only browses can send', async () => {
    const said = await everythingSaid(['test_sellers'])
    // Each answer was the one meant, so none passes for having said nothing.
    expect(said['test_sellers, listed']?.join()).toContain('to bargaining')
    // Nothing here orders, so it never sends anyone to order somewhere else.
    expect(said['test_sellers, none']).toContain('The sandbox lists no test sellers right now.')
    expect(said['test_sellers, unreadable']?.join()).toContain("can't read the sandbox's list")
    expect(said['test_sellers, down']?.join()).toContain("didn't answer")
    expect(said['tools/list']?.join()).toContain('This server orders nothing.')
    for (const [from, texts] of Object.entries(said)) {
      const named = texts.flatMap(toolsNamedIn).filter((name) => name !== 'test_sellers')
      expect(named, from).toEqual([])
    }
  })

  it('names the tools to buy and bargain with where the server has them', async () => {
    const said = await everythingSaid()
    const named = (from: string) => new Set((said[from] ?? []).flatMap(toolsNamedIn))
    // The reader finds each in the answers it has to be missing from above.
    for (const name of ['want', 'check', 'order', 'request_change', 'negotiate', 'enable_tools']) {
      expect(named('test_sellers, listed'), name).toContain(name)
    }
    expect(named('ui://avow-sandbox/booking')).toContain('confirm_booking')
    expect(said['test_sellers, none']?.join()).toContain('Order from an offer')
  })

  it('says how to order by hand, and nothing of want, where it has order and check alone', async () => {
    const said = await everythingSaid(['test_sellers', 'check', 'order'])
    const sellers = said['test_sellers, listed'] ?? []
    expect(new Set(sellers.flatMap(toolsNamedIn))).toEqual(new Set(['check', 'order']))
    expect(testSellersTool((n) => ['check', 'order'].includes(n)).guidance).not.toMatch(
      /orders nothing|call want|request_change/,
    )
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
      b.call('want', {
        ...want,
        quantity: 96,
        seller: 'nobody named',
        asked_in_words: '96 H100 hours, no more than $400',
      }),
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

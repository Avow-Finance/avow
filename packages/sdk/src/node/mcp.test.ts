import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, describe, expect, it } from 'vitest'
import { WANT_FIRST } from './want-first.js'

// The server as Claude Code and Claude Desktop start it, from the build.
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node', 'mcp.js')
let client: Client | null = null

afterEach(async () => {
  await client?.close()
  client = null
})

async function connect(dir: string, extra: readonly string[] = []): Promise<Client> {
  client = new Client({ name: 'avow-test', version: '0.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER, '--dir', dir, ...extra],
      stderr: 'ignore',
    }),
  )
  return client
}

describe('avow-sandbox-mcp', () => {
  it("names the agent's folder in its instructions and in the command lines its tools give", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'avow-mcp-')))
    const c = await connect(dir, ['--tools', 'all'])
    expect(c.getInstructions()).toContain(
      `the agent kept in ${dir}, whichever folder your client runs in`,
    )
    const { tools } = await c.listTools()
    const said = JSON.stringify(tools)
    expect(said).toContain(`npx avow-sandbox --dir ${dir} test-sellers`)
    expect(said).not.toMatch(/npx avow-sandbox (?:test-sellers|ask-to-sell|ask-to-change)/)
  }, 30_000)

  it('speaks MCP to the official client, with every tool under --tools all and no others', async () => {
    const c = await connect(mkdtempSync(join(tmpdir(), 'avow-mcp-')), ['--tools', 'all'])
    expect(c.getServerVersion()?.name).toBe('avow-sandbox')
    const { tools } = await c.listTools()
    // Listed in the order the tool sets give, so want leads.
    expect(tools.map((t) => t.name)).toEqual([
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
      'book',
      'publish_offer',
      'offers',
      'list_offer',
      'withdraw_listing',
      'orders',
      'sell',
      'decline',
      'request_seller_mandate',
      'request_sale_approval',
      'negotiate',
      'counter_offer',
      'accept_proposal',
      'thread',
      'delegate',
      'slices',
      'end_slice',
      'post_tender',
      'post_auction',
      'bid',
      'auctions',
      'auction_outcome',
      'tender_invites',
      'order_award',
      'decline_award',
      'search_offers',
      'withdraw_order',
      'commitment_events',
    ])
    // An agent can ask without knowing its business.
    expect(tools.find((t) => t.name === 'verify')?.inputSchema.required).toEqual(['link'])
    expect(tools.find((t) => t.name === 'connect')?.inputSchema.required).toEqual([])
    // A person with no business is set up rather than connected, so connect points there.
    // The model reads the guidance the server lists as the input schema's own description, which
    // the official client passes on, while the description stays the line a person reads.
    const connectTool = tools.find((t) => t.name === 'connect')
    expect(connectTool?.inputSchema.description).toContain('call set_up_avow instead')
    expect(connectTool?.description).not.toContain('set_up_avow')
    // A booking takes a reserve, or the constraints a person confirms, so neither is required.
    expect(tools.find((t) => t.name === 'book')?.inputSchema.required).toEqual([])
    // A Confirm names a card's pending id, or an approved request's id in its place.
    expect(tools.find((t) => t.name === 'confirm_booking')?.inputSchema.required).toEqual([])
    // Every tool has a title and says how it acts. Booking, ordering and selling change
    // something beyond the agent's own request, publishing changes its own folder, and nothing
    // destroys. A supplier's offers stay in its folder, so the two tools for them reach nowhere.
    // `auctions` lists what the folder keeps but reads the sandbox's test sellers to mark them.
    // Withdrawing a listing, declining an order and withdrawing one are the changes that can't be
    // undone, since Avow never lists a withdrawn version again and an ended order takes no step,
    // and so is declining an award, which hands the auction to the next bid for good, and ending a slice, since a revoked worker key never holds a slice again, and
    // cancelling a setup, since a cancelled setup's link approves nothing again.
    for (const t of tools) expect(t.title).toBeTruthy()
    expect(tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name)).toEqual([
      'cancel_setup',
      'withdraw_listing',
      'decline',
      'end_slice',
      'decline_award',
      'withdraw_order',
    ])
    expect(tools.filter((t) => !t.annotations?.openWorldHint).map((t) => t.name)).toEqual([
      'enable_tools',
      'publish_offer',
      'offers',
    ])
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual([
      'want',
      'connect',
      'set_up_avow',
      'cancel_setup',
      'order',
      'confirm_booking',
      'request_change',
      'top_up',
      'enable_tools',
      'book',
      'publish_offer',
      'list_offer',
      'withdraw_listing',
      'sell',
      'decline',
      'request_seller_mandate',
      'request_sale_approval',
      'negotiate',
      'counter_offer',
      'accept_proposal',
      'delegate',
      'end_slice',
      'post_tender',
      'post_auction',
      'bid',
      'auction_outcome',
      'order_award',
      'decline_award',
      'withdraw_order',
    ])
    // A counter-offer names its thread, and an acceptance names nothing else.
    expect(tools.find((t) => t.name === 'counter_offer')?.inputSchema.required).toEqual(['order'])
    expect(tools.find((t) => t.name === 'accept_proposal')?.inputSchema.required).toEqual(['order'])
    // A change names its values, and its kind is read from them when only one kind takes them.
    expect(tools.find((t) => t.name === 'request_change')?.inputSchema.required).toBeUndefined()
    // An ask about one sale names the order, and the sale is read from it and the folder's offer.
    expect(tools.find((t) => t.name === 'request_sale_approval')?.inputSchema.required).toEqual([
      'order',
    ])
    // A search needs only what the agent would pay, and only reads.
    expect(tools.find((t) => t.name === 'search_offers')?.inputSchema.required).toEqual(['budget'])
    // An offer names both charges, since they set what a booking reserves.
    expect(tools.find((t) => t.name === 'publish_offer')?.inputSchema.required).toEqual([
      'name',
      'summary',
      'price',
      'evidence',
      'late_cancellation_percent',
      'no_show_percent',
    ])
  }, 30_000)

  it('offers the approval card with connect and the three asks, and the booking card with book, confirm_booking and order, for a client that renders MCP Apps, and only then', async () => {
    const c = await connect(mkdtempSync(join(tmpdir(), 'avow-mcp-')), ['--tools', 'all'])
    const { tools } = await c.listTools()
    // Only the tools that ask or book name a card, so no other answer turns into one.
    expect(tools.filter((t) => t._meta?.ui).map((t) => [t.name, t._meta?.ui])).toEqual([
      ['connect', { resourceUri: 'ui://avow-sandbox/approval' }],
      ['order', { resourceUri: 'ui://avow-sandbox/booking' }],
      ['confirm_booking', { resourceUri: 'ui://avow-sandbox/booking' }],
      ['request_change', { resourceUri: 'ui://avow-sandbox/approval' }],
      ['book', { resourceUri: 'ui://avow-sandbox/booking' }],
      ['request_seller_mandate', { resourceUri: 'ui://avow-sandbox/approval' }],
      ['request_sale_approval', { resourceUri: 'ui://avow-sandbox/approval' }],
    ])
    const { resources } = await c.listResources()
    expect(resources).toEqual([
      expect.objectContaining({
        uri: 'ui://avow-sandbox/approval',
        mimeType: 'text/html;profile=mcp-app',
      }),
      expect.objectContaining({
        uri: 'ui://avow-sandbox/booking',
        mimeType: 'text/html;profile=mcp-app',
      }),
    ])
    // Each card's script runs, since a card whose script doesn't parse draws nothing at all.
    for (const { uri } of resources) {
      const page = (await c.readResource({ uri })).contents[0] as { text: string }
      const script = page.text.slice(
        page.text.indexOf('<script>') + 8,
        page.text.lastIndexOf('</script>'),
      )
      expect(() => new Script(script), uri).not.toThrow()
      expect(page.text, uri).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\//)
    }
    const booking = (await c.readResource({ uri: 'ui://avow-sandbox/booking' })).contents[0] as {
      text: string
    }
    // A Confirm books through confirm_booking, and the card carries the server's enforcement words.
    expect(booking.text).toContain("name: 'confirm_booking'")
    expect(booking.text).toContain('c.enforcement')
    const { contents } = await c.readResource({ uri: 'ui://avow-sandbox/approval' })
    const card = contents[0] as { mimeType: string; text: string; _meta: unknown }
    expect(card.mimeType).toBe('text/html;profile=mcp-app')
    // One file that loads nothing from anywhere, and asks for nowhere to connect to.
    expect(card.text).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\//)
    // An ask Avow takes no request of yet shows Avow's notice, and nothing to watch.
    expect(card.text).toContain('c.asked === false')
    expect(card.text).toContain("'Not asked'")
    expect(card._meta).toEqual({
      ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
    })
    await expect(c.readResource({ uri: 'ui://avow-sandbox/other' })).rejects.toThrow(/not found/)
  }, 30_000)

  it('tells a model in a folder with no agent to connect it, and the tools that commit refuse', async () => {
    const c = await connect(mkdtempSync(join(tmpdir(), 'avow-mcp-')))
    const status = await c.callTool({ name: 'status', arguments: {} })
    expect(status.isError).toBe(false)
    // A client that hands the model the structured answer alone still points it at want.
    expect(status.structuredContent).toEqual({ at: 'none', next: WANT_FIRST })
    expect(JSON.stringify(status.content)).toContain('call want with their words')
    for (const name of [
      'authority',
      'commitments',
      'commitment_events',
      'check',
      'top_up',
      'request_change',
      'request_seller_mandate',
      'request_status',
      'offers',
      'search_offers',
      'orders',
      'order',
    ]) {
      const answer = await c.callTool({ name, arguments: {} })
      expect(answer.isError).toBe(true)
      expect(JSON.stringify(answer.content)).toMatch(/isn't connected to a business yet/)
      // Start here sets a business up through want, so that's named first, after a cancelled
      // setup too, with set_up_avow for a budget that books nothing.
      expect(JSON.stringify(answer.content)).toContain(
        "Give want their sentence, their business's name and country",
      )
      expect(JSON.stringify(answer.content)).toContain(
        'Call set_up_avow only for a budget with no particular purchase',
      )
    }
    const unknown = await c.callTool({ name: 'pay', arguments: {} })
    expect(unknown.isError).toBe(true)
  }, 30_000)

  it('checks a shared commitment without connecting, and refuses a link or payee that is no such thing', async () => {
    const c = await connect(mkdtempSync(join(tmpdir(), 'avow-mcp-')))
    // A link that carries no commitment is answered without reading the chain, and not as an error,
    // since the answer is that the chain doesn't back it.
    const bad = await c.callTool({ name: 'verify', arguments: { link: 'not a link' } })
    expect(bad.isError).toBe(false)
    expect(bad.structuredContent).toMatchObject({ standing: false, code: 'message.invalid' })
    expect(JSON.stringify(bad.content)).toMatch(/Don't rely on it/)
    const payee = await c.callTool({ name: 'verify', arguments: { link: 'x', payee: 'me' } })
    expect(payee.isError).toBe(true)
    expect(JSON.stringify(payee.content)).toMatch(/isn't an address/)
  }, 30_000)

  it('refuses a blank business ID rather than asking anyone with it', async () => {
    const c = await connect(mkdtempSync(join(tmpdir(), 'avow-mcp-')))
    const answer = await c.callTool({ name: 'connect', arguments: { business: ' ' } })
    expect(answer.isError).toBe(true)
    expect(JSON.stringify(answer.content)).toMatch(/Leave business out/)
  }, 30_000)

  it('refuses a name with a hidden or direction-changing character before asking anyone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-'))
    const c = await connect(dir)
    const answer = await c.callTool({
      name: 'connect',
      arguments: { name: 'Agent \u202etcennoc ot sksa' },
    })
    expect(answer.isError).toBe(true)
    expect(JSON.stringify(answer.content)).toMatch(
      /name can't be used, since it holds U\+202E at code point 7/,
    )
    // Nothing was asked, so the folder holds no key and no request.
    expect(existsSync(join(dir, '.avow'))).toBe(false)
  }, 30_000)

  it.skipIf(process.platform === 'win32')(
    "adds to Claude Code's user scope, replacing the entries an earlier version added",
    () => {
      // A stand-in for the claude command, which records each call it gets and where it ran.
      const bin = mkdtempSync(join(tmpdir(), 'avow-claude-'))
      const log = join(bin, 'calls')
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$(pwd -P) $@" >> "${log}"\n`)
      chmodSync(join(bin, 'claude'), 0o755)
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'avow-home-')))
      const old = realpathSync(mkdtempSync(join(tmpdir(), 'avow-old-agent-')))
      const entry = {
        'avow-sandbox': {
          type: 'stdio',
          command: 'node',
          args: ['/old/dist/node/mcp.js', '--dir', old],
          env: {},
        },
      }
      writeFileSync(
        join(home, '.claude.json'),
        JSON.stringify({ projects: { [old]: { mcpServers: entry } } }),
      )
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'avow-mcp-')))
      // mcp add gives a client the agent a folder keeps, so the folder keeps one.
      mkdirSync(join(dir, '.avow'))
      const { CLAUDE_CONFIG_DIR: _moved, ...env } = process.env
      const run = spawnSync(process.execPath, [SERVER, 'add', 'claude-code'], {
        cwd: dir,
        env: { ...env, HOME: home, USERPROFILE: home, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      })
      expect(run.status).toBe(0)
      const calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls[0]).toBe(`${old} mcp remove --scope local avow-sandbox`)
      expect(calls[1]).toMatch(/ mcp add --scope user avow-sandbox -- .+ --dir /)
      expect(calls[1]).toContain(`--dir ${dir}`)
      expect(calls).toHaveLength(2)
      expect(run.stdout).toContain(`Claude Code now uses the agent in ${dir}`)
      expect(run.stdout).toContain(`older Avow entry Claude Code kept for ${old}`)
      expect(run.stdout).toContain(
        `cd ${old} && claude mcp add --scope local avow-sandbox -- node /old/dist/node/mcp.js --dir ${old}`,
      )
    },
  )
})

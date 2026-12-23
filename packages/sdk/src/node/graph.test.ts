import { readFileSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist')

/**
 * Every SDK module a module loads, following its relative imports through the build, without
 * following any module in `apart`.
 */
function graph(entry: string, apart: readonly string[] = []): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    const path = normalize(file)
    if (seen.has(path) || apart.includes(relative(DIST, path).split('\\').join('/'))) return
    seen.add(path)
    const text = readFileSync(path, 'utf8')
    for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      visit(join(dirname(path), spec as string))
    }
  }
  visit(join(DIST, entry))
  return new Set([...seen].map((p) => relative(DIST, p).split('\\').join('/')))
}

/** The modules that hold the business's key, sign its mandates or change its keys on the account. */
const BUSINESS_SIDE = [
  'sandbox/setup.js',
  'sandbox/business-store.js',
  'sandbox/vault.js',
  'sandbox/keys.js',
  'sandbox/mandate.js',
  'sandbox/business.js',
  'sign.js',
  'node/cli.js',
]

describe("the agent's side of the SDK", () => {
  it('loads none of the modules that hold the business key or change the authority', () => {
    for (const entry of [
      'agent-entry.js',
      'node-agent.js',
      'node/mcp.js',
      'node/loop.js',
      'node/try.js',
      'node/want.js',
      'node/want-command.js',
    ]) {
      const loaded = graph(entry)
      expect(loaded.has('sandbox/agent.js'), entry).toBe(true)
      expect(
        BUSINESS_SIDE.filter((m) => loaded.has(m)),
        entry,
      ).toEqual([])
    }
  })

  it('leaves the same modules out of the one file every client starts', () => {
    const text = readFileSync(join(DIST, 'server', 'mcp.js'), 'utf8')
    // The build names each module it holds in a comment above it.
    const held = new Set([...text.matchAll(/^\/\/ dist\/(.+\.js)$/gm)].map((m) => m[1] as string))
    expect(held.has('node/mcp.js')).toBe(true)
    expect(held.has('sandbox/agent.js')).toBe(true)
    expect(BUSINESS_SIDE.filter((m) => held.has(m))).toEqual([])
  })

  it('keeps the auction calls and the commands and tools that run them free of the business key', () => {
    for (const entry of [
      'sandbox/auctions.js',
      'node/auction-commands.js',
      'node/mcp-auctions.js',
    ]) {
      expect(
        BUSINESS_SIDE.filter((m) => graph(entry).has(m)),
        entry,
      ).toEqual([])
    }
    expect(graph('sandbox/auctions.js').has('sandbox/agent.js')).toBe(true)
    expect(graph('node/mcp.js').has('node/mcp-auctions.js')).toBe(true)
  })

  it('keeps the slices entry, the signer an agent runs for its workers, free of the business key', () => {
    for (const entry of ['slices-entry.js', 'node-slices.js']) {
      const loaded = graph(entry)
      for (const m of [
        'slices/hand-out.js',
        'slices/parent-signer.js',
        'slices/worker-request.js',
      ]) {
        expect(loaded.has(m), `${entry} loads ${m}`).toBe(true)
      }
      expect(
        BUSINESS_SIDE.filter((m) => loaded.has(m)),
        entry,
      ).toEqual([])
    }
    expect(graph('node-slices.js').has('node/worker-socket.js')).toBe(true)
    // The browser's entry opens no socket, and the agent's own entries load no slice code.
    expect(graph('slices-entry.js').has('node/worker-socket.js')).toBe(false)
    for (const entry of ['agent-entry.js', 'node-agent.js']) {
      expect(graph(entry).has('slices/parent-signer.js'), entry).toBe(false)
    }
  })

  it('keeps the commands that make, list, switch and move named agents away from every key', () => {
    // init and agent make and move folders and write the clients' settings. They load neither the
    // business's key nor the agent's, so nothing they print can carry one.
    for (const entry of [
      'node/agent-commands.js',
      'node/client-agents.js',
      'node/agent-home.js',
      'node/lasting-server.js',
      'node/update.js',
      'node/remove.js',
    ]) {
      const loaded = graph(entry)
      expect(
        BUSINESS_SIDE.filter((m) => loaded.has(m)),
        entry,
      ).toEqual([])
      for (const m of ['sandbox/agent.js', 'agent-key.js', 'sandbox/connect.js']) {
        expect(loaded.has(m), `${entry} loads ${m}`).toBe(false)
      }
    }
    // The server finds a named agent through the same module every command does.
    expect(graph('node/mcp.js').has('node/agent-home.js')).toBe(true)
    expect(graph('node/mcp.js').has('node/agent-commands.js')).toBe(false)
  })

  it('keeps the MCP tools for a server of your own free of every key and folder but the agent it is given', () => {
    const loaded = graph('mcp-entry.js')
    expect(loaded.has('sandbox/agent.js')).toBe(true)
    expect(loaded.has('node/mcp-agent.js')).toBe(true)
    expect(BUSINESS_SIDE.filter((m) => loaded.has(m))).toEqual([])
    // The stdio server answers through the same tools and the same messages.
    for (const m of ['node/mcp-agent.js', 'node/mcp-messages.js']) {
      expect(graph('node/mcp.js').has(m), m).toBe(true)
    }
    for (const m of [
      // The entries that make the working folder's .avow the store of an agent that names none.
      'node.js',
      'node-agent.js',
      // The agent kept in a folder, its workers' signer and the clients' own settings.
      'node/mcp.js',
      'node/mcp-folder.js',
      'node/mcp-slices.js',
      'node/delegation.js',
      'node/worker-socket.js',
      'slices/hand-out.js',
      'slices/parent-signer.js',
      'node/mcp-clients.js',
      'node/agent-commands.js',
      'node/runner.js',
    ]) {
      expect(loaded.has(m), m).toBe(false)
    }
  })

  it("keeps sell-loop to the test buyer's own key, and never the developer's business key", () => {
    // sell-loop sets up a test buyer, a business of its own, whose root key registers it, puts its
    // buying agent's key on and names the seller on its own lock. Those modules load only through
    // the test buyer's module, which opens only the test buyer's folder.
    const buyer = 'node/sell-loop-buyer.js'
    const loaded = graph('node/sell-loop.js')
    expect(loaded.has(buyer)).toBe(true)
    expect(loaded.has('sandbox/services.js')).toBe(true)
    expect(BUSINESS_SIDE.filter((m) => graph('node/sell-loop.js', [buyer]).has(m))).toEqual([])
    expect(BUSINESS_SIDE.filter((m) => graph(buyer).has(m))).toEqual([
      'sandbox/mandate.js',
      'sandbox/business.js',
    ])
    // The developer's own root key is sealed in business.json, which only these read and open.
    for (const m of ['sandbox/business-store.js', 'sandbox/vault.js', 'sandbox/setup.js']) {
      expect(loaded.has(m), m).toBe(false)
    }
  })
})

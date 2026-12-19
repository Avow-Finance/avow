import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codexAgentOf } from './client-agents.js'
import { serverPlace } from './mcp.js'
import { isAvowServer, serverAgentOf } from './mcp-clients.js'

const F = '/home/dev/.codex/config.toml'

/** A temporary home folder with a named agent made for each name. */
function homeWith(...names: string[]): string {
  const home = mkdtempSync(join(tmpdir(), 'avow-home-'))
  for (const name of names) mkdirSync(join(home, '.avow', 'agents', name), { recursive: true })
  return home
}

describe('which agent a client starts', () => {
  it('reads a named agent and a folder agent from an entry, in both shapes', () => {
    expect(serverAgentOf(['/x/dist/node/mcp.js', '--agent', 'buyer'])).toEqual({
      kind: 'home',
      name: 'buyer',
    })
    expect(serverAgentOf(['-y', 'avow-sandbox@latest', 'mcp', '--dir', '/w'])).toEqual({
      kind: 'folder',
      folder: '/w',
    })
    expect(serverAgentOf(['/x/other.js', '--agent', 'buyer'])).toBeNull()
    expect(serverAgentOf(['/x/dist/node/mcp.js', '--agent'])).toBeNull()
    expect(
      isAvowServer({
        kind: 'stdio',
        server: { command: 'node', args: ['/x/dist/node/mcp.js', '--agent', 'buyer'], env: {} },
      }),
    ).toBe(true)
  })

  it("reads Codex's table for the server, and nothing past it", () => {
    const toml = [
      '[mcp_servers.other]',
      'args = ["/x/dist/node/mcp.js", "--agent", "wrong"]',
      '[mcp_servers.avow-sandbox]',
      'command = "/usr/bin/node"',
      'args = ["/x/dist/node/mcp.js", "--agent", "seller"]',
      '[other]',
    ].join('\n')
    expect(codexAgentOf(toml, F)).toEqual({ at: 'agent', agent: { kind: 'home', name: 'seller' } })
    expect(codexAgentOf('[mcp_servers.other]\n', F)).toEqual({ at: 'none' })
    expect(codexAgentOf('[mcp_servers.avow-sandbox]\ncommand = "x"\n', F)).toEqual({ at: 'other' })
  })

  it('reads single-quoted strings, a list over several lines and a quoted table name', () => {
    const toml = [
      '[mcp_servers."avow-sandbox"]  # Avow',
      "command = '/usr/bin/node'",
      'args = [',
      "  'C:\\Users\\me\\mcp.js'.replace('', ''),",
    ].join('\n')
    // A form it can't read is named, never guessed.
    expect(codexAgentOf(toml, F)).toEqual({ at: 'unread', file: F })
    const several = [
      "[mcp_servers.'avow-sandbox']",
      'args = [',
      "  'C:\\Users\\me\\dist\\node\\mcp.js', # the server",
      '  "--agent",',
      "  'buyer',",
      ']',
    ].join('\n')
    expect(codexAgentOf(several, F)).toEqual({
      at: 'agent',
      agent: { kind: 'home', name: 'buyer' },
    })
  })

  it('says it cannot read a server it finds in a form it does not know', () => {
    const inline = '[mcp_servers]\navow-sandbox = { command = "node", args = ["x"] }\n'
    expect(codexAgentOf(inline, F)).toEqual({ at: 'unread', file: F })
    expect(codexAgentOf('[mcp_servers.avow-sandbox]\nargs = ["a", 3]\n', F)).toEqual({
      at: 'unread',
      file: F,
    })
  })

  it('holds a name in an entry to the rule for names', () => {
    expect(serverAgentOf(['/x/dist/node/mcp.js', '--agent', '../etc'])).toBeNull()
  })
})

describe('the agent a server acts as', () => {
  it('takes --agent, then --dir, then AVOW_AGENT, then the working folder', () => {
    const home = homeWith('buyer', 'seller')
    const at = (argv: string[], env: NodeJS.ProcessEnv = {}) =>
      serverPlace(argv, env, '/work/x', home)
    expect(at(['--agent', 'buyer'])).toMatchObject({ place: { kind: 'home', name: 'buyer' } })
    expect(at(['--dir', '/work/y'], { AVOW_AGENT: 'buyer' })).toMatchObject({
      place: { kind: 'folder', folder: '/work/y' },
    })
    expect(at([], { AVOW_AGENT: 'seller' })).toMatchObject({ place: { name: 'seller' } })
    expect(at([])).toMatchObject({ place: { kind: 'folder', folder: '/work/x' } })
  })

  it('refuses both flags at once and a name that breaks the rule', () => {
    const home = homeWith('a')
    expect(serverPlace(['--agent', 'a', '--dir', '/w'], {}, '/w', home)).toHaveProperty('error')
    expect(serverPlace(['--agent', '../x'], {}, '/w', home)).toHaveProperty('error')
    expect(serverPlace([], { AVOW_AGENT: 'A B' }, '/w', home)).toHaveProperty('error')
  })

  it('refuses a name no agent was made under, so a typo in a client never makes a key', () => {
    const home = homeWith('buyer')
    expect(serverPlace(['--agent', 'buyr'], {}, '/w', home)).toEqual({
      error:
        "There's no agent called buyr. Run npx avow-sandbox init --name buyr or npx avow-sandbox agent create buyr to make it.",
    })
    expect(serverPlace([], { AVOW_AGENT: 'buyr' }, '/w', home)).toHaveProperty('error')
  })
})

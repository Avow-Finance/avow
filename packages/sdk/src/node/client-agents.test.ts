import { describe, expect, it } from 'vitest'
import { codexAgentOf } from './client-agents.js'
import { serverPlace } from './mcp.js'
import { isAvowServer, serverAgentOf } from './mcp-clients.js'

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
    expect(codexAgentOf(toml)).toEqual({ at: 'agent', agent: { kind: 'home', name: 'seller' } })
    expect(codexAgentOf('[mcp_servers.other]\n')).toEqual({ at: 'none' })
    expect(codexAgentOf('[mcp_servers.avow-sandbox]\ncommand = "x"\n')).toEqual({ at: 'other' })
  })
})

describe('the agent a server acts as', () => {
  it('takes --agent, then --dir, then AVOW_AGENT, then the working folder', () => {
    const at = (argv: string[], env: NodeJS.ProcessEnv = {}) => serverPlace(argv, env, '/work/x')
    expect(at(['--agent', 'buyer'])).toMatchObject({ place: { kind: 'home', name: 'buyer' } })
    expect(at(['--dir', '/work/y'], { AVOW_AGENT: 'buyer' })).toMatchObject({
      place: { kind: 'folder', folder: '/work/y' },
    })
    expect(at([], { AVOW_AGENT: 'seller' })).toMatchObject({ place: { name: 'seller' } })
    expect(at([])).toMatchObject({ place: { kind: 'folder', folder: '/work/x' } })
  })

  it('refuses both flags at once and a name that breaks the rule', () => {
    expect(serverPlace(['--agent', 'a', '--dir', '/w'])).toHaveProperty('error')
    expect(serverPlace(['--agent', '../x'])).toHaveProperty('error')
    expect(serverPlace([], { AVOW_AGENT: 'A B' })).toHaveProperty('error')
  })
})

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, describe, expect, it } from 'vitest'
import { MCP_TOOLS } from './mcp.js'

// The repository root is also a Claude Code plugin, so `/plugin marketplace add` and
// `/plugin install` bring the avow-commitments skill and the MCP server in one step. Claude Code
// starts the server from the plugin's manifest alone, so these tests hold the manifest to the
// package a release publishes and to the way `avow-sandbox mcp add` starts the same server.
const ROOT = join(import.meta.dirname, '../../../..')
const read = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'))

interface Server {
  command: string
  args: string[]
}
interface Plugin {
  name: string
  version: string
  license: string
  homepage: string
  mcpServers: Record<string, Server>
}
interface Marketplace {
  name: string
  plugins: { name: string; source: string }[]
}

const plugin: Plugin = read('.claude-plugin/plugin.json')
const marketplace: Marketplace = read('.claude-plugin/marketplace.json')
const sandbox = read('packages/avow-sandbox/package.json')
const SANDBOX_CLI = join(ROOT, 'packages/avow-sandbox', sandbox.bin[sandbox.name])
const MCP_SERVER = join(ROOT, 'packages/sdk/dist/node/mcp.js')
/** What Claude Code puts in place of the folder it was started in. */
const PROJECT_DIR = '${CLAUDE_PROJECT_DIR}'

const servers = Object.entries(plugin.mcpServers)
const [serverName, server] = servers[0] ?? []
/** The arguments `avow-sandbox` gets once npx has found the package. */
const commandArgs = (dir: string) => {
  const args = server?.args ?? []
  return args.slice(args.indexOf(`${sandbox.name}@${sandbox.version}`) + 1).map((a) => {
    return a === PROJECT_DIR ? dir : a
  })
}

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

describe('the Claude Code plugin', () => {
  it('starts the avow-sandbox package at exactly the version this repo releases', () => {
    // A release bumps every public package together, and the plugin's pin moves with them, so the
    // server a plugin starts is always the one the release published.
    expect(servers).toHaveLength(1)
    expect(server?.command).toBe('npx')
    expect(server?.args.slice(0, 2)).toEqual(['-y', `${sandbox.name}@${sandbox.version}`])
    expect(plugin.version).toBe(sandbox.version)
    expect(plugin.license).toBe(sandbox.license)
    expect(plugin.homepage).toBe(sandbox.homepage)
  })

  it('is the one plugin the repository marketplace lists, at the repository root', () => {
    expect(marketplace.plugins).toEqual([{ name: plugin.name, source: './' }])
  })

  it("carries the avow-commitments skill from Claude Code's default skills folder", () => {
    const skill = readFileSync(join(ROOT, 'skills/avow-commitments/SKILL.md'), 'utf8')
    expect(skill).toMatch(/^---\nname: avow-commitments\n/)
    expect(readdirSync(join(ROOT, 'skills'))).toEqual(['avow-commitments'])
  })

  it('loads nothing else from the repository root and installs no packages there', () => {
    // At the root, each of these would load into every install as a component of its own, and a
    // monitor would run a command in every session.
    const components = [
      '.mcp.json',
      '.lsp.json',
      'bin',
      'hooks',
      'commands',
      'agents',
      'monitors',
      'output-styles',
      'workflows',
      'themes',
      'SKILL.md',
    ]
    // Claude Code installs a plugin's packages when its root holds one of these beside
    // package.json, so with none the repository's own packages stay out of every install.
    const lockfiles = ['bun.lock', 'npm-shrinkwrap.json', 'package-lock.json']
    for (const path of [...components, ...lockfiles]) {
      expect(existsSync(join(ROOT, path)), path).toBe(false)
    }
  })

  it("refuses a folder the client didn't fill in, and makes nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-plugin-'))
    const run = spawnSync(process.execPath, [MCP_SERVER, '--dir', PROJECT_DIR], {
      cwd: dir,
      encoding: 'utf8',
      input: '',
    })
    expect(run.status).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain("a variable it didn't fill in")
    expect(readdirSync(dir)).toEqual([])
  }, 30_000)

  it('names the server and passes the agent folder the way avow-sandbox mcp add does', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'avow-plugin-')))
    const run = spawnSync(process.execPath, [MCP_SERVER, 'add', 'config'], {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(run.status).toBe(0)
    const added: Record<string, Server> = JSON.parse(run.stdout).mcpServers
    const [name, launch] = Object.entries(added)[0] ?? []
    expect(serverName).toBe(name)
    // `add` starts mcp.js itself, and the plugin starts it through `avow-sandbox mcp`, with the
    // same arguments after that, the folder Claude Code runs in among them.
    expect(commandArgs(dir)[0]).toBe('mcp')
    expect(commandArgs(dir).slice(1)).toEqual(launch?.args.slice(1))
  }, 30_000)

  it('starts the server for the folder Claude Code runs in, which holds nothing until connect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-plugin-'))
    const elsewhere = mkdtempSync(join(tmpdir(), 'avow-elsewhere-'))
    client = new Client({ name: 'avow-test', version: '0.0.0' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [SANDBOX_CLI, ...commandArgs(dir)],
        cwd: elsewhere,
        stderr: 'ignore',
      }),
    )
    expect(client.getServerVersion()).toEqual({ name: serverName, version: sandbox.version })
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name))
    const status = await client.callTool({ name: 'status', arguments: {} })
    expect(status.isError).not.toBe(true)
    // Installing the plugin makes no key anywhere. Only connect or set_up_avow makes one.
    expect(readdirSync(dir)).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
  }, 30_000)
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HELP_ALL } from './help.js'
import { MCP_TOOLS } from './mcp.js'
import { MCP_CLIENTS } from './mcp-clients.js'
import { TOOL_SETS } from './tool-sets.js'

const ROOT = join(import.meta.dirname, '../../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const SKILL = read('skills/avow-commitments/SKILL.md')
const AGENT_PAGE = read('fern/docs/pages/agent-setup.mdx')
const TOOLS = MCP_TOOLS.map((t) => t.name) as readonly string[]

/** Words in backticks that look like an MCP tool's name. */
const toolLikeNames = (text: string) => new Set([...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]))

/**
 * Words in backticks that look like a tool's name and are the names of a tool's arguments, or the
 * values one takes, such as the categories a buyer's mandate commits to.
 */
const ARGUMENTS = new Set<string>([
  'payee',
  'wait_seconds',
  'another',
  'asked_in_words',
  'tender',
  'seller',
  'try',
  'proposal',
  'buyer',
  'compute',
  'service',
  // The name init gives an agent when the person names none.
  'offer_id',
  'agent',
  // The tool sets enable_tools takes.
  ...TOOL_SETS,
])

/**
 * Each command line the text runs through npx, as the words after `npx`, from a code span or from a
 * line of a code block.
 */
const npxLines = (text: string) =>
  [...text.matchAll(/`npx ([^`]+)`|^npx (.+)$/gm)].map((m) =>
    ((m[1] ?? m[2]) as string).trim().split(/\s+/),
  )

// The one place the agent page says how an agent starts setup, so a change to it lands here and
// nowhere else in the page.
const START_SETUP =
  'Start setup with the `set_up_avow` tool when your person has no Avow business yet and names nothing to buy, or with the `connect` tool and the business ID they gave you when they have one.'

describe('the agent skill', () => {
  it('names every tool the MCP server has, and none it lacks', () => {
    const named = toolLikeNames(SKILL)
    for (const tool of TOOLS) expect(named, `the skill should mention ${tool}`).toContain(tool)
    // Words in backticks that look like tools have to be tools, or one of the few arguments.
    for (const name of named) {
      if (name && !ARGUMENTS.has(name)) expect(TOOLS).toContain(name)
    }
  })

  it('opens with the name and a description an agent can match on', () => {
    expect(SKILL).toMatch(/^---\nname: avow-commitments\ndescription: Use when .+\n---\n/)
    const description = /^description: (.+)$/m.exec(SKILL)?.[1] ?? ''
    // Agent Skills cap a description at 1024 characters, and a harness picks the skill by it.
    expect(description.length).toBeLessThanOrEqual(1024)
    for (const ask of ['set up Avow', 'buy or reserve compute', 'make a commitment']) {
      expect(description).toContain(ask)
    }
  })

  it('sends an agent without the tools to the agent page', () => {
    expect(SKILL).toContain('https://avow.docs.buildwithfern.com/docs/get-started/agent-setup.md')
  })
})

describe('the tools reference', () => {
  it('lists every tool the MCP server has', () => {
    const page = read('fern/docs/pages/tools.mdx')
    for (const tool of MCP_TOOLS) expect(page).toContain(`| \`${tool.name}\` |`)
  })
})

describe('the page for coding agents', () => {
  it('is listed on the docs site, at the address the README and the starter point to', () => {
    expect(read('fern/docs.yml')).toContain('path: ./docs/pages/agent-setup.mdx')
    expect(AGENT_PAGE).toMatch(/^slug: docs\/get-started\/agent-setup$/m)
    for (const file of ['README.md', 'examples/starter/template/AGENTS.md']) {
      expect(read(file), file).toContain('docs/get-started/agent-setup')
    }
  })

  it('gives the init line for every client the command sets up, and none it lacks', () => {
    const added = npxLines(AGENT_PAGE)
      .filter((words) => words[1] === 'init' && words.length === 3)
      .map((words) => words[2])
    expect(new Set(added)).toEqual(new Set([...MCP_CLIENTS, 'config']))
    // One code block for each, under the client's own heading, so a person or an agent finds its
    // client's line in one place.
    for (const client of [...MCP_CLIENTS, 'config']) {
      expect(AGENT_PAGE).toMatch(
        new RegExp(
          `^### [^\\n]+\\n\\n(?:[^\\n]+\\n\\n)?\`\`\`bash\\nnpx avow-sandbox@latest init ${client}\\n\`\`\`$`,
          'm',
        ),
      )
    }
  })

  it('runs only the avow-sandbox command, with commands it has, and installs the SDK by name', () => {
    const lines = npxLines(AGENT_PAGE).filter((words) => words[0] !== 'skills')
    expect(lines.length).toBeGreaterThan(0)
    for (const words of lines) {
      expect(words[0]).toMatch(/^avow-sandbox(@latest)?$/)
      // A bare `npx avow-sandbox` names the package, and anything after it is a command it has.
      if (words[1] !== undefined) {
        expect(HELP_ALL, words.join(' ')).toMatch(new RegExp(`^  ${words[1]}\\s`, 'm'))
      }
    }
    const sdk = JSON.parse(read('packages/sdk/package.json')).name as string
    expect(AGENT_PAGE).toContain(`\`npm install ${sdk}\``)
  })

  it('installs the skill with the skills command only from this repository, where it finds it', () => {
    const lines = npxLines(AGENT_PAGE).filter((words) => words[0] === 'skills')
    const repository = JSON.parse(read('packages/sdk/package.json')).repository.url as string
    const slug = /github\.com\/([^/]+\/[^/.]+)/.exec(repository)?.[1]
    expect(lines.map((words) => words.join(' '))).toEqual([`skills add ${slug}`])
    // The skills command looks for skills/<name>/SKILL.md, and installs it under its name.
    expect(SKILL).toMatch(/^---\nname: avow-commitments\n/)
  })

  it('names only tools the MCP server has', () => {
    for (const name of toolLikeNames(AGENT_PAGE)) {
      if (name && ARGUMENTS.has(name)) continue
      expect(TOOLS, `the page names ${name}, which the MCP server lacks`).toContain(name)
    }
  })

  it('says once how to start setup', () => {
    expect(AGENT_PAGE.split(START_SETUP)).toHaveLength(2)
  })

  it('asks before installing, and never lets the agent approve or hand over its key', () => {
    expect(AGENT_PAGE).toContain("Get your person's yes before each of these")
    expect(AGENT_PAGE).toContain('Approve your own request.')
    expect(AGENT_PAGE).toContain('Print, return, copy or send your key')
  })
})

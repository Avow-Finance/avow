import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type Availability,
  availabilityCell,
  COMMAND_AVAILABILITY,
  TOOL_AVAILABILITY,
} from './availability.js'
import { HELP_ALL } from './help.js'
import { MCP_TOOLS } from './mcp.js'

const read = (page: string) =>
  readFileSync(join(import.meta.dirname, `../../../../fern/docs/pages/${page}`), 'utf8')
const TOOLS_PAGE = read('tools.mdx')
// The CLI page lists each command in one line, and the reference beside it holds every command in
// full with where it runs today.
const CLI_PAGE = read('cli-reference.mdx')

/** Every command the full help describes, by the first word of its line. */
const COMMANDS = [...HELP_ALL.matchAll(/^ {2}([a-z][a-z-]*)\s/gm)].map((m) => m[1] as string)

/**
 * The rows of the table under one heading, each as its first word in backticks and its cells. A
 * cell can hold an escaped pipe, which stays in the cell.
 */
function rows(page: string, heading: string): Map<string, string[]> {
  const start = page.indexOf(`\n${heading}\n`)
  expect(start, heading).toBeGreaterThanOrEqual(0)
  const rest = page.slice(start + heading.length + 2)
  const end = rest.search(/\n#{2,3} /)
  const table = new Map<string, string[]>()
  for (const line of (end < 0 ? rest : rest.slice(0, end)).split('\n')) {
    const name = /^\| `([a-z][a-z_-]*)[^`]*` \|/.exec(line)?.[1]
    if (name === undefined) continue
    const cells = line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim())
    expect(table.has(name), `${heading} lists ${name} twice`).toBe(false)
    table.set(name, cells)
  }
  return table
}

/** Holds a table's Available column, its second, to the availability of each entry. */
function expectColumn(page: string, heading: string, entries: Record<string, Availability>) {
  const table = rows(page, heading)
  expect([...table.keys()].sort()).toEqual(Object.keys(entries).sort())
  for (const [name, cells] of table) {
    expect(cells[1], name).toBe(availabilityCell(entries[name] as Availability))
  }
}

describe('availability', () => {
  it('has an entry for every tool the MCP server lists, and none it lacks', () => {
    expect(Object.keys(TOOL_AVAILABILITY).sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort())
  })

  it('lists no tool that reports a charge, which a selling agent files only through the SDK', () => {
    expect(MCP_TOOLS.map((t) => t.name).filter((name) => /report|charge/.test(name))).toEqual([])
  })

  it('has an entry for every command the full help describes, and none it lacks', () => {
    expect(COMMANDS.length).toBeGreaterThanOrEqual(18)
    expect(Object.keys(COMMAND_AVAILABILITY).sort()).toEqual([...COMMANDS].sort())
  })

  it('says why whatever is coming is not live yet, in one line', () => {
    for (const entry of [
      ...Object.values(TOOL_AVAILABILITY),
      ...Object.values(COMMAND_AVAILABILITY),
    ] as Availability[]) {
      if (entry.status !== 'coming') continue
      expect(entry.why).not.toContain('\n')
      expect(entry.why.length).toBeGreaterThan(0)
    }
  })

  it('words each status for the page', () => {
    expect(availabilityCell({ status: 'testnet' })).toBe('Testnet')
    expect(availabilityCell({ status: 'testnet', nextRelease: '`x`' })).toBe(
      'Testnet. The next release adds `x`',
    )
    expect(availabilityCell({ status: 'next-release' })).toBe('Next release')
    expect(availabilityCell({ status: 'coming', why: 'Because' })).toBe(
      'Not live on testnet yet. Because',
    )
  })
})

describe('the tools and CLI references', () => {
  it('heads both tables with an Available column', () => {
    expect(TOOLS_PAGE).toContain('| Tool | Available | Changes anything | What it does |')
    expect(CLI_PAGE).toContain('| Command | Available | What it does |')
  })

  it('shows each MCP tool as available where availability says', () => {
    expectColumn(TOOLS_PAGE, '## MCP tools', TOOL_AVAILABILITY)
  })

  it('shows each command as available where availability says', () => {
    expectColumn(CLI_PAGE, '## Terminal commands', COMMAND_AVAILABILITY)
  })

  it('says of --by what the command takes, a time with no offset among them', () => {
    const says = rows(CLI_PAGE, '## Terminal commands').get('want')?.[2] ?? ''
    expect(HELP_ALL).toContain('--by <day or time>')
    expect(says).toContain('`--by <day or time>`')
    expect(says).toContain("Without an offset it's read in this computer's time zone")
    expect(says).not.toContain('time with its offset')
  })
})

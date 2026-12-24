import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentFolderInstructions } from './agent-folder.js'
import { folderAgent } from './agent-home.js'
import { type Availability, type McpToolName, TOOL_AVAILABILITY } from './availability.js'
import {
  CAPABILITIES_HEADING,
  CAPABILITIES_SAID,
  CAPABILITIES_SUMMARY,
  capabilitiesPage,
  capabilitiesSection,
  NOT_YET,
  type Version,
  WORKS,
  type Works,
} from './capabilities.js'
import { MCP_TOOLS, SERVER } from './mcp.js'
import { INSTRUCTIONS } from './mcp-instructions.js'

/**
 * Holds every text an agent reads about what Avow does to the one list in `capabilities.ts`.
 * AVOW_WRITE_CAPABILITIES=1 rewrites the docs page and the skill's section after a change to it.
 */

const ROOT = join(import.meta.dirname, '../../../..')
const PAGE = join(ROOT, 'fern/docs/pages/what-works-today.mdx')
const SKILL = join(ROOT, 'skills/avow-commitments/SKILL.md')
const DOCS_YML = readFileSync(join(ROOT, 'fern/docs.yml'), 'utf8')
const WRITES = process.env.AVOW_WRITE_CAPABILITIES === '1'

/**
 * The release each MCP tool first shipped in, read from the tags. A new tool needs a line here, or
 * this doesn't compile, and a line never changes.
 */
const FIRST_IN = {
  authority: '0.4.1',
  book: '0.4.1',
  commitments: '0.4.1',
  connect: '0.4.1',
  status: '0.4.1',
  check: '0.5.0',
  verify: '0.6.0',
  offers: '0.8.0',
  order: '0.8.0',
  orders: '0.8.0',
  publish_offer: '0.8.0',
  sell: '0.8.0',
  top_up: '0.11.0',
  request_change: '0.12.0',
  request_status: '0.12.0',
  accept_proposal: '0.13.0',
  commitment_events: '0.13.0',
  confirm_booking: '0.13.0',
  counter_offer: '0.13.0',
  decline: '0.13.0',
  delegate: '0.13.0',
  end_slice: '0.13.0',
  list_offer: '0.13.0',
  request_seller_mandate: '0.13.0',
  search_offers: '0.13.0',
  slices: '0.13.0',
  test_sellers: '0.13.0',
  thread: '0.13.0',
  withdraw_listing: '0.13.0',
  withdraw_order: '0.13.0',
  cancel_setup: '0.14.0',
  request_sale_approval: '0.14.0',
  set_up_avow: '0.14.0',
  setup_status: '0.14.0',
  negotiate: '0.15.0',
  want: '0.16.0',
  auction_outcome: '0.16.2',
  auctions: '0.16.2',
  bid: '0.16.2',
  post_auction: '0.16.2',
  post_tender: '0.16.2',
  enable_tools: '0.16.3',
  tender_invites: '0.16.3',
  decline_award: '0.16.6',
  order_award: '0.16.6',
} as const satisfies Record<McpToolName, Version>

/** A version as one number two versions can be compared by. */
const order = (version: string): number => {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  return major * 1e6 + minor * 1e3 + patch
}

/** The skill with its own section replaced by what the list says. */
function skillWritten(skill: string): string {
  const start = skill.indexOf(`${CAPABILITIES_HEADING}\n`)
  expect(start, `the skill has a section headed ${CAPABILITIES_HEADING}`).toBeGreaterThan(0)
  const end = skill.indexOf('\n## ', start + 1) + 1
  return skill.slice(0, start) + capabilitiesSection() + skill.slice(end)
}

describe('the capability list', () => {
  it('puts every MCP tool under exactly one thing an agent can do', () => {
    const listed = WORKS.flatMap((w): readonly McpToolName[] => w.tools)
    expect([...listed].sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort())
  })

  it('says something works only where its tools run on testnet', () => {
    for (const works of WORKS as readonly Works[]) {
      for (const tool of works.tools) {
        expect(TOOL_AVAILABILITY[tool].status, `${tool}, to ${works.does}`).toBe('testnet')
      }
    }
  })

  it('names a version past the released one only for what the next release adds', () => {
    const later = (WORKS as readonly Works[]).filter((w) => order(w.since) > order(SERVER.version))
    for (const works of later) {
      const adds = works.tools.some((tool) => {
        const availability: Availability = TOOL_AVAILABILITY[tool]
        return availability.status === 'testnet' && availability.nextRelease !== undefined
      })
      expect(adds, `${works.does}, from ${works.since}`).toBe(true)
    }
  })

  it('names no version from before one of its tools', () => {
    for (const works of WORKS as readonly Works[]) {
      for (const tool of works.tools) {
        expect(order(works.since), `${tool}, to ${works.does}`).toBeGreaterThanOrEqual(
          order(FIRST_IN[tool]),
        )
      }
    }
  })

  it('links only pages the docs site has', () => {
    const slugs = [...DOCS_YML.matchAll(/path: \.\/(docs\/pages\/\S+\.mdx)/g)].map((m) => {
      const page = readFileSync(join(ROOT, 'fern', m[1] as string), 'utf8')
      return `/${/^slug: (\S+)$/m.exec(page)?.[1]}`
    })
    for (const { page } of [...WORKS, ...NOT_YET]) expect(slugs).toContain(page)
  })
})

describe('the texts written from it', () => {
  it('are the docs page, whole', () => {
    if (WRITES) writeFileSync(PAGE, capabilitiesPage())
    expect(readFileSync(PAGE, 'utf8')).toBe(capabilitiesPage())
  })

  it("are the page's summary, which llms.txt gives beside its link", () => {
    expect(DOCS_YML).toContain('path: ./docs/pages/what-works-today.mdx')
    expect(readFileSync(PAGE, 'utf8')).toContain(
      `\nsubtitle: ${JSON.stringify(CAPABILITIES_SUMMARY)}\n`,
    )
    // An agent meets a summary cut short past a few hundred characters.
    expect(CAPABILITIES_SUMMARY.length).toBeLessThanOrEqual(500)
    for (const { name } of [...WORKS, ...NOT_YET]) {
      expect(CAPABILITIES_SUMMARY.toLowerCase()).toContain(name.toLowerCase())
    }
  })

  it("are the line every page's Markdown opens with, which points an agent at the page", () => {
    const slug = /^slug: (\S+)$/m.exec(capabilitiesPage())?.[1]
    const directive = DOCS_YML.slice(DOCS_YML.indexOf('page-directive:'))
    expect(directive).toContain(`https://avow.docs.buildwithfern.com/${slug}.md`)
  })

  it("are the skill's own section", () => {
    const skill = readFileSync(SKILL, 'utf8')
    if (WRITES) writeFileSync(SKILL, skillWritten(skill))
    expect(readFileSync(SKILL, 'utf8')).toBe(skillWritten(skill))
  })

  it('never send a person to init without the name of the agent they approved', () => {
    for (const text of [capabilitiesPage(), capabilitiesSection()]) {
      const inits = [...text.matchAll(/`npx avow-sandbox@latest init([^`]*)`/g)].map((m) => m[1])
      for (const rest of inits) expect(rest).toMatch(/^ --name <your agent> <client>$/)
    }
    expect(capabilitiesSection()).toContain('init --name <your agent> <client>')
  })

  it('are what the MCP server tells a model first', () => {
    expect(INSTRUCTIONS).toContain(CAPABILITIES_SAID)
    for (const { name } of [...WORKS, ...NOT_YET]) expect(CAPABILITIES_SAID).toContain(name)
    // Claude Code cuts a server's instructions at 4,096 characters, and the folder's come first.
    const folder = folderAgent(`/Users/someone/${'a-long-folder-name/'.repeat(8)}agent`)
    expect(`${agentFolderInstructions(folder)} ${INSTRUCTIONS}`.length).toBeLessThan(4_096)
  })
})

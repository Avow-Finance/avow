import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type Availability, type McpToolName, TOOL_AVAILABILITY } from './availability.js'
import {
  CAPABILITIES_HEADING,
  CAPABILITIES_SAID,
  CAPABILITIES_SUMMARY,
  capabilitiesPage,
  capabilitiesSection,
  NOT_YET,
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

  it('are what the MCP server tells a model first', () => {
    expect(INSTRUCTIONS).toContain(CAPABILITIES_SAID)
    for (const { does } of [...WORKS, ...NOT_YET]) expect(CAPABILITIES_SAID).toContain(does)
  })
})

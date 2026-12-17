import { describe, expect, it } from 'vitest'
import { MCP_TOOLS } from './mcp.js'
import {
  type GuidedTool,
  listedTool,
  modelText,
  sentencesIn,
  TOOL_DESCRIPTION_MAX,
  TOOL_DESCRIPTION_SENTENCES,
} from './tool-description.js'
import { TOOL_SET_OF } from './tool-sets.js'
import { ASK_FOR_BUSINESS, WANT_SETUP_PROPERTIES } from './want-setup.js'

/** The tools a new folder lists, which every developer meets on a first booking. */
const BUYING = MCP_TOOLS.filter((t) => TOOL_SET_OF[t.name] === 'buying')

const tool = (name: string): GuidedTool => {
  const found = MCP_TOOLS.find((t) => t.name === name)
  if (!found) throw new Error(`no tool ${name}`)
  return found
}

describe("a buying tool's description", () => {
  it('is one or two short sentences a person reads where a client asks to run it', () => {
    for (const t of BUYING) {
      expect(t.description.length, t.name).toBeLessThanOrEqual(TOOL_DESCRIPTION_MAX)
      expect(sentencesIn(t.description).length, t.name).toBeLessThanOrEqual(
        TOOL_DESCRIPTION_SENTENCES,
      )
      // A person reads it, so it names no argument or other tool, and holds no em dash.
      expect(t.description, t.name).not.toMatch(/\b[a-z]+_[a-z_]+\b/)
      expect(t.description, t.name).not.toContain('—')
    }
  })

  it("says want books within limits a person approves, and leaves the model's steps to guidance", () => {
    const want = tool('want')
    expect(want.description).toMatch(/within the limits your administrator approves/)
    expect(want.guidance).toContain('Turn their sentence into what, quantity, deliver_by')
    expect(want.guidance).toContain('Send the sentences to your person as they are.')
  })
})

describe('the tool list', () => {
  it("lists a tool's guidance as its input schema's description and keeps every argument", () => {
    for (const t of MCP_TOOLS) {
      const listed = listedTool(t)
      expect(listed.description, t.name).toBe(t.description)
      expect('guidance' in listed, t.name).toBe(false)
      const schema = listed.inputSchema as { description?: string; properties?: object }
      expect(schema.description, t.name).toBe((t as GuidedTool).guidance)
      expect(schema.properties, t.name).toEqual(
        (t.inputSchema as { properties?: object }).properties,
      )
    }
  })

  it('gives the model the description and then the guidance', () => {
    const want = tool('want')
    expect(modelText(want)).toBe(`${want.description} ${want.guidance}`)
    expect(modelText(tool('offers'))).toBe(tool('offers').description)
  })
})

describe("a business's name and country for a setup", () => {
  it('come from the person, who is asked, and never from a guess', () => {
    const { business_name: name, country } = WANT_SETUP_PROPERTIES
    expect(name.description).toContain('exactly as your person told you it')
    expect(name.description).toContain('never make one up or use a placeholder')
    expect(country.description).toContain('never guess it')
    expect(ASK_FOR_BUSINESS).toContain(
      'unless they already told you both, and never make either up',
    )
    expect(ASK_FOR_BUSINESS).not.toMatch(/you already know/)
    expect(tool('want').guidance).not.toMatch(/what you know/)
    expect(tool('want').guidance).toContain('never make one up')
    expect(tool('set_up_avow').guidance).toContain('never make one up or use a placeholder')
  })
})

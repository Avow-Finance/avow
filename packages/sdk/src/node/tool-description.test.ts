import { describe, expect, it } from 'vitest'
import { MCP_TOOLS, NOT_CONNECTED } from './mcp.js'
import {
  type GuidedTool,
  listedTool,
  sentencesIn,
  TOOL_DESCRIPTION_MAX,
  TOOL_DESCRIPTION_SENTENCES,
} from './tool-description.js'
import { TOOL_SET_OF } from './tool-sets.js'
import { ASK_FOR_BUSINESS, BUSINESS_FROM_PERSON, WANT_SETUP_PROPERTIES } from './want-setup.js'

/** Everything the model reads about a tool, its description and then its guidance. */
const modelText = (tool: GuidedTool): string =>
  tool.guidance === undefined ? tool.description : `${tool.description} ${tool.guidance}`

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

  it("tells the model to count the seller's unit, give the words and lead with the code", () => {
    const want = tool('want')
    expect(want.guidance).toContain('8 H100s for 24 hours is quantity 192 of H100 hour, never 8')
    expect(want.guidance).toContain('Give asked_in_words with every new want')
    expect(want.guidance).toContain('refuses a count alone')
    expect(want.guidance).toContain('such as 192 H100 hours (8 H100s for 24 hours)')
    // The reading line comes with what the want did for an agent with authority.
    expect(want.guidance).toContain('so it stops nothing by itself')
    expect(want.guidance).toContain('Pairing code: ZGNH-9X6V. Check the page shows the same code.')
    const {
      what,
      quantity,
      asked_in_words: words,
    } = (want.inputSchema as { properties: Record<string, { description: string }> }).properties
    expect(what?.description).toContain('never a bare model name such as H100')
    expect(quantity?.description).toContain('8 H100s for 24 hours is 192')
    expect(words?.description).toContain('Give it with every new want')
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

  it('refuses guidance for a schema that already has a description, rather than lose one', () => {
    const tool = {
      description: 'Does one thing.',
      guidance: 'How the model uses it.',
      inputSchema: { type: 'object', description: 'Its own words.' },
    }
    expect(() => listedTool(tool)).toThrow(/leave its input schema without a description/)
    const { guidance: _, ...unguided } = tool
    expect(listedTool(unguided).inputSchema).toEqual(tool.inputSchema)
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
    // An agent with no connection hears it too, wherever it's told to give the two.
    expect(BUSINESS_FROM_PERSON).toContain('never make one up or use a placeholder')
    expect(NOT_CONNECTED).toContain("their business's name and country")
    expect(NOT_CONNECTED).toContain(BUSINESS_FROM_PERSON)
  })
})

describe("a person's questions about what's already booked", () => {
  it('are named by commitments, in the words people ask them with', () => {
    const { description, guidance = '' } = tool('commitments')
    for (const said of ['committed you to', "what's due", 'cancel free', 'held and left', 'why']) {
      expect(description, said).toContain(said)
    }
    for (const asked of [
      'what have my agents committed me to',
      "what's due tomorrow",
      'what can I still cancel free and until when',
      'how much of my budget is left',
      'why did you choose this seller',
    ]) {
      expect(guidance, asked).toContain(asked)
    }
    expect(guidance).toContain('It covers this agent alone')
    expect(guidance).toContain("Never give a reason for a seller the answer doesn't hold")
  })

  it("sends what's left there and never to authority", () => {
    expect(tool('commitments').guidance).toContain("what's left")
    const { description, guidance = '' } = tool('authority')
    expect(description).not.toMatch(/\bleft\b|\bright now\b|\bbudget\b/)
    expect(guidance).toContain("asks what's left, what's held or how much of a budget remains")
    expect(guidance).toContain('call commitments and never this')
  })

  it('are sent on to commitments by the tools a model could take for it', () => {
    for (const name of ['status', 'authority', 'orders']) {
      expect(modelText(tool(name)), name).toMatch(/\bcommitments\b/)
    }
  })
})

import { describe, expect, it } from 'vitest'
import { TRIAL_SENTENCE } from '../sandbox/trial.js'
import { MCP_TOOLS } from './mcp.js'
import { INSTRUCTIONS, NOT_CONNECTED } from './mcp-instructions.js'
import { setupAnswer } from './mcp-setup.js'
import { SETUP_INPUT_SHAPE } from './setup-input.js'
import {
  type GuidedTool,
  listedTool,
  sentencesIn,
  TOOL_DESCRIPTION_MAX,
  TOOL_DESCRIPTION_SENTENCES,
} from './tool-description.js'
import { TOOL_SET_OF } from './tool-sets.js'
import { BUSINESS_IF_SAID } from './want-first.js'
import { WANT_SETUP_PROPERTIES } from './want-setup.js'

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

/** Every text a schema carries, its fields' descriptions at any depth. */
function schemaTexts(schema: unknown): string[] {
  if (typeof schema !== 'object' || schema === null) return []
  return Object.entries(schema).flatMap(([key, value]) =>
    key === 'description' && typeof value === 'string' ? [value] : schemaTexts(value),
  )
}

/** The tools a model may meet before its person's first booking, and what the server says first. */
const FIRST_RUN = [
  'want',
  'set_up_avow',
  'setup_status',
  'cancel_setup',
  'connect',
  'status',
  'test_sellers',
  'enable_tools',
]
const firstRunTexts = (): [string, string][] => [
  ['instructions', INSTRUCTIONS],
  ['not connected', NOT_CONNECTED],
  ['no setup', setupAnswer({ at: 'none' }).text],
  ...FIRST_RUN.flatMap((name) =>
    [modelText(tool(name)), ...schemaTexts(tool(name).inputSchema)].map(
      (text): [string, string] => [name, text],
    ),
  ),
]

/** Whoever a text calls the person the agent works for. */
const PERSON = '(?:(?:your|the) (?:person|user|human|developer|customer)|the user|them)\\b'
/**
 * Ways a text sends a model to its person for something: asking them, getting it from them, or
 * having them say it. Each is matched whatever the sentence around it says, so a question put in
 * other words is still caught. Being told never to is no question.
 */
const ASKS = new RegExp(
  [
    `(?:ask|asking|prompt|question|query|consult|poll) ${PERSON}`,
    `(?:check|confirm|clarify|verify|agree)(?: \\w+){0,4}? with ${PERSON}`,
    `(?:get|take|collect|obtain|request|gather|need|learn|find out|hear|fetch|elicit)\\b[^.,;:]{0,60}? from ${PERSON}`,
    `(?:have|let|wait for|get|tell|invite) ${PERSON} (?:to )?(?:say|tell|give|choose|pick|confirm|name|type|provide|answer|decide)`,
    `(?:ask|asking) (?:for|which|what|whether|when|where|how|if)\\b`,
  ]
    .map((way) => `(?<!never )(?<!don't )(?<!without )\\b${way}`)
    .join('|'),
  'gi',
)
const asksIn = (text: string): string[] =>
  sentencesIn(text).flatMap((sentence) =>
    [...sentence.matchAll(ASKS)].map((m) => sentence.slice(m.index)),
  )

describe('the check for a question to the person', () => {
  it.each([
    'Get it from your person.',
    "Get the business's country from your person first.",
    'Ask the user for a country.',
    'Check with your person before you send it.',
    'Confirm the zone with them.',
    'Have your person tell you the zone.',
    'Find out the zone from your person.',
    'Ask which time zone they are in.',
    'Prompt them for a name.',
  ])('catches %s', (text) => {
    expect(asksIn(text)).toHaveLength(1)
  })

  it.each([
    'Never ask your person for a country.',
    "Don't ask them for it.",
    'It books without asking your person.',
    'Send the sentences to your person as they are.',
    'Only when your person told you it.',
  ])('leaves %s', (text) => {
    expect(asksIn(text)).toEqual([])
  })
})

describe('the texts a model reads on a first run', () => {
  it('send it to its person with a question only where the first sentence leaves one', () => {
    const asks = firstRunTexts().flatMap(([from, text]) =>
      asksIn(text).map((asked) => `${from}: ${asked}`),
    )
    // "8 H100s for 24 hours by Friday, no more than $400" leaves none of these open. A new line
    // here is a new question a model may stop a first run for, so add one only when it has to.
    const toPerson = [
      'want: ask your person only for a field their sentence leaves out.',
      "want: ask your person how long or how many when you can't tell.",
      'want: ask your person for exactly the fields it names and call want again with them.',
      'want: ask your person which, then give the business ID they chose here and in asked_in_words.',
      "set_up_avow: ask your person for the ones they haven't told you.",
      'set_up_avow: take every limit from your person or the task, never a guess.',
      'connect: ask your person for the ones they left out.',
      'test_sellers: ask your person with request_change to name it.',
    ]
    // These ask Avow, or say what the person may ask the agent, so none is a question to them.
    const toOthers = [
      'want: ask for every one at once, so your person approves them with one passkey touch.',
      `set_up_avow: asking for ${TRIAL_SENTENCE}.`,
      `connect: asking for ${TRIAL_SENTENCE}.`,
      "enable_tools: ask for a tender, an auction or a bid, gpu_demo to book Avow's demo GPU supplier with book, and advanced to search Avow's directory, withdraw an order or read a lock's events.",
      "enable_tools: asking for a seller's mandate or one sale's approval.",
    ]
    // Said only of asking for the same thing twice, once it was bought, so a first run never hears it.
    const onceBought = [
      'want: Asking for the same thing again within the hour finds the purchase already made, and want answers with when it was made and its receipt, whichever session or agent made it.',
      'want: ask your person whether they want another, ask them and wait.',
      'want: ask them and wait.',
    ]
    const others = [...toOthers, ...onceBought]
    expect(asks.filter((a) => !others.includes(a))).toEqual(toPerson)
    expect(asks).toEqual(expect.arrayContaining(others))
  })

  it("never ask for the business's name or country up front, and never fill either in", () => {
    const { business_name: name, country } = WANT_SETUP_PROPERTIES
    const setUp = SETUP_INPUT_SHAPE.properties
    for (const text of [
      name.description,
      country.description,
      setUp.businessName.description,
      setUp.country.description,
    ]) {
      expect(text).toContain('Only when your person told you it')
      expect(text).toContain('never ask for it first')
      expect(text).toMatch(/never (?:make one up|guess it)/)
    }
    for (const text of [tool('want').guidance, tool('set_up_avow').guidance, NOT_CONNECTED]) {
      expect(text).toContain(BUSINESS_IF_SAID)
    }
    expect(BUSINESS_IF_SAID).toContain('only when your person told you it')
    expect(BUSINESS_IF_SAID).toContain('never make one up')
    // Only a setup with a booking has a name offered on its page, and these are read before either.
    for (const text of [name.description, setUp.businessName.description, BUSINESS_IF_SAID]) {
      expect(text).toContain('on the setup page')
      expect(text).not.toMatch(/page offers|offers a name/)
    }
    // Neither is required, so a client that enforces the schema asks for neither.
    for (const name of ['want', 'set_up_avow']) {
      expect((tool(name).inputSchema as { required?: string[] }).required ?? []).toEqual([])
    }
  })

  it('settle what a first sentence leaves unsaid without a question', () => {
    const want = tool('want')
    expect(want.guidance).toContain('Never ask whether your person has a business')
    const { deliver_by: by, name } = (
      want.inputSchema as { properties: Record<string, { description: string }> }
    ).properties
    expect(by?.description).toContain('means the end of that day')
    // It promises this computer's zone only where the server reads it, and asks for the offset first.
    expect(by?.description).toContain("where that's known to be your person's")
    expect(by?.description).toContain('or else the one they told you or your client says')
    expect(by?.description).toContain('Never ask for a time of day or a time zone first')
    expect(name?.description).toContain('never ask for it')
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

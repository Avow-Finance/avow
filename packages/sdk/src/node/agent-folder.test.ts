import { REASON_GUIDE } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { ASK_FOR_SELLER_MANDATE } from '../sandbox/seller-mandate.js'
import {
  agentFolderInstructions,
  answerInAgentFolder,
  inAgentFolder,
  linesForAgent,
  SDK_COMMAND_WORDS,
  stringsInAgentFolder,
} from './agent-folder.js'
import { agentNameOf, homeAgent } from './agent-home.js'

describe("command lines in the agent's folder", () => {
  it('names the agent folder in each command line the server gives, whatever AVOW_AGENT says', () => {
    expect(inAgentFolder('/work/agent', 'Run npx avow-sandbox ask-to-sell for guided setup.')).toBe(
      'Run npx avow-sandbox --dir /work/agent ask-to-sell for guided setup.',
    )
    // A line written without npx gets it, since the command runs through npx.
    expect(
      inAgentFolder('/work/agent', 'or save them for avow-sandbox ask-to-change --change'),
    ).toBe('or save them for npx avow-sandbox --dir /work/agent ask-to-change --change')
    expect(inAgentFolder('/w', 'npx avow-sandbox@0.16.13 listen')).toBe(
      'npx avow-sandbox@0.16.13 --dir /w listen',
    )
  })

  it('quotes a folder the shell would split, and names it once', () => {
    const once = inAgentFolder("/Users/me/my agent's", 'Run `npx avow-sandbox connect --sell`.')
    expect(once).toBe("Run `npx avow-sandbox --dir '/Users/me/my agent'\\''s' connect --sell`.")
    expect(inAgentFolder("/Users/me/my agent's", once)).toBe(once)
  })

  it('leaves the server name, the package and words that are no command alone', () => {
    for (const text of [
      'claude mcp remove --scope local avow-sandbox',
      'the avow-sandbox server',
      'npm install @avow-finance/avow-sandbox',
      'run the same step with npx avow-sandbox in the agent folder',
    ]) {
      expect(inAgentFolder('/w', text)).toBe(text)
    }
  })

  it('reaches every string in a value, and changes nothing else', () => {
    expect(
      stringsInAgentFolder('/w', {
        a: 'npx avow-sandbox listen',
        b: [1, 'npx avow-sandbox want'],
        c: null,
      }),
    ).toEqual({
      a: 'npx avow-sandbox --dir /w listen',
      b: [1, 'npx avow-sandbox --dir /w want'],
      c: null,
    })
  })

  it("names the agent's folder in the server's instructions", () => {
    const said = agentFolderInstructions('/work/agent')
    expect(said).toContain('the agent kept in /work/agent, whichever folder your client runs in')
    expect(said).toContain('npx avow-sandbox --dir /work/agent <command>')
  })

  it("rewrites only the SDK's own words in an answer, never an offer, its JSON or a quoted name", () => {
    const foreign = 'Order it with npx avow-sandbox order --offer t.json'
    const offerJson = JSON.stringify({ item: { name: 'X', summary: foreign } })
    const text = [
      `Transcript from sandbox-seller. ${foreign}.`,
      ASK_FOR_SELLER_MANDATE,
      `A name "${foreign}" another business chose.`,
      offerJson,
    ].join(' ')
    const said = answerInAgentFolder('C:\\Users\\me\\agent', text)
    expect(said).toContain(`Transcript from sandbox-seller. ${foreign}.`)
    expect(said).toContain(`"${foreign}"`)
    expect(said).toContain(offerJson)
    expect(JSON.parse(said.slice(said.indexOf('{')))).toEqual(JSON.parse(offerJson))
    expect(said).toContain(inAgentFolder('C:\\Users\\me\\agent', ASK_FOR_SELLER_MANDATE))
  })

  it('rewrites a next step from the guide once, whole', () => {
    const next = REASON_GUIDE['mandate.over_commitment_cap'].next
    const once = answerInAgentFolder('/w', `Refused.\n\n${next}`)
    expect(once).toBe(`Refused.\n\n${inAgentFolder('/w', next)}`)
    expect(answerInAgentFolder('/w', once)).toBe(once)
  })

  it('lists only words that hold a command line, and none with a double quote', () => {
    expect(SDK_COMMAND_WORDS.length).toBeGreaterThan(5)
    for (const words of SDK_COMMAND_WORDS) {
      expect(inAgentFolder('/w', words)).not.toBe(words)
      expect(words).not.toContain('"')
    }
  })
})

describe('what a command prints for a named agent', () => {
  it('names the agent in each command line, and leaves quoted words another party wrote', () => {
    const name = agentNameOf('buyer')
    if (name === null) throw new Error('buyer')
    const place = homeAgent(name, '/home/dev')
    expect(
      linesForAgent(
        place,
        'This agent isn\'t connected to a business yet. Run avow-sandbox connect first. A seller named "npx avow-sandbox want".',
      ),
    ).toBe(
      'This agent isn\'t connected to a business yet. Run npx avow-sandbox --agent buyer connect first. A seller named "npx avow-sandbox want".',
    )
  })
})

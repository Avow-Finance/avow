import { describe, expect, it } from 'vitest'
import { agentFolderInstructions, inAgentFolder, stringsInAgentFolder } from './agent-folder.js'

describe("command lines in the agent's folder", () => {
  it('starts each command line the server gives with a cd to the agent folder', () => {
    expect(inAgentFolder('/work/agent', 'Run npx avow-sandbox ask-to-sell for guided setup.')).toBe(
      'Run cd /work/agent && npx avow-sandbox ask-to-sell for guided setup.',
    )
    // A line written without npx gets it, since the command runs through npx.
    expect(
      inAgentFolder('/work/agent', 'or save them for avow-sandbox ask-to-change --change'),
    ).toBe('or save them for cd /work/agent && npx avow-sandbox ask-to-change --change')
    expect(inAgentFolder('/w', 'npx avow-sandbox@0.16.13 listen')).toBe(
      'cd /w && npx avow-sandbox@0.16.13 listen',
    )
  })

  it('quotes a folder the shell would split, and adds no second cd', () => {
    const once = inAgentFolder("/Users/me/my agent's", 'Run `npx avow-sandbox connect --sell`.')
    expect(once).toBe("Run `cd '/Users/me/my agent'\\''s' && npx avow-sandbox connect --sell`.")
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
      a: 'cd /w && npx avow-sandbox listen',
      b: [1, 'cd /w && npx avow-sandbox want'],
      c: null,
    })
  })

  it("names the agent's folder in the server's instructions", () => {
    const said = agentFolderInstructions('/work/agent')
    expect(said).toContain('the agent kept in /work/agent, whichever folder your client runs in')
    expect(said).toContain('cd /work/agent && npx avow-sandbox <command>')
  })
})

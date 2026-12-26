import { describe, expect, it } from 'vitest'
import { knownClient, UNNAMED_AGENT, unnamedAgentIn } from './agent-name.js'

describe('the name of an agent nobody named', () => {
  it('is the name a person knows its MCP client by', () => {
    expect(unnamedAgentIn('claude-ai')).toBe('Claude Desktop')
    expect(unnamedAgentIn('claude-code')).toBe('Claude Code')
    expect(unnamedAgentIn('Visual Studio Code')).toBe('VS Code')
    expect(unnamedAgentIn('cursor-vscode')).toBe('Cursor')
    expect(unnamedAgentIn('local-agent-mode-avow-sandbox')).toBe('Claude Desktop')
  })

  it('is "your agent" for a client it does not know, a terminal, or a name off the table', () => {
    expect(UNNAMED_AGENT).toBe('your agent')
    expect(unnamedAgentIn(null)).toBe('your agent')
    expect(unnamedAgentIn('batch-runner')).toBe('your agent')
    expect(unnamedAgentIn('__proto__')).toBe('your agent')
    expect(knownClient('toString')).toBeNull()
    expect(knownClient('local-agent-mode-')).toBeNull()
    expect(knownClient('my-local-agent-mode-x')).toBeNull()
  })
})

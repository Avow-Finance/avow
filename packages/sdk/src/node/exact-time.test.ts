import { describe, expect, it } from 'vitest'
import { exactTime } from './booking-input.js'
import { MCP_TOOLS } from './mcp.js'
import { readWantInput } from './want.js'

describe('how a model is told to write an exact time', () => {
  it('has no tool that shows a date, since one in an example passes and then misleads', () => {
    expect(JSON.stringify(MCP_TOOLS)).not.toMatch(/\b20\d\d-\d\d-\d\d/)
    const now = BigInt(Math.floor(Date.now() / 1000))
    const want = { what: 'H100 hour', quantity: 1, deliver_by: 'by Friday', max_total: 5 }
    const refused = readWantInput(want, now)
    expect('error' in refused && refused.error).toContain('written YYYY-MM-DDThh:mm:ss')
    expect('error' in refused && refused.error).not.toMatch(/20\d\d-/)
    expect(() => exactTime('Friday', 'startAt', now)).toThrow('written YYYY-MM-DDThh:mm:ss')
  })
})

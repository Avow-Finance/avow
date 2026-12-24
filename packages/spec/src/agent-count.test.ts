import { describe, expect, it } from 'vitest'
import { type AgentCount, parseAgentCount, parseAgentCountRead } from './agent-count.js'
import { toWire } from './wire.js'

const HASH = `0x${'ab'.repeat(32)}` as const
const bad = { ok: false, reason: 'message.invalid' }
const count: AgentCount = {
  mandateHash: HASH,
  committedInPeriod: 12_000_000n,
  approvedWithin: [
    { period: 86_400n, units: 60_000_000n },
    { period: 0n, units: 0n },
  ],
}
const wire = (c: unknown) => JSON.parse(JSON.stringify(toWire(c as never)))

describe("Avow's count toward an agent's limits", () => {
  it('reads back what Avow writes, with a limit over a period or none', () => {
    expect(parseAgentCount(wire(count))).toEqual({ ok: true, value: count })
    const none = { ...count, committedInPeriod: 'not_counted' as const, approvedWithin: [] }
    expect(parseAgentCount(wire(none))).toEqual({ ok: true, value: none })
  })

  it('refuses a count that leaves a figure out, names a period twice or carries a field it has none for', () => {
    const w = wire(count)
    const { committedInPeriod: _, ...short } = w
    for (const json of [
      null,
      short,
      { ...w, more: 1 },
      { ...w, committedInPeriod: '-1' },
      { ...w, committedInPeriod: 12 },
      { ...w, mandateHash: '0xab' },
      { ...w, approvedWithin: [w.approvedWithin[0], w.approvedWithin[0]] },
      { ...w, approvedWithin: [{ period: '86400' }] },
    ]) {
      expect(parseAgentCount(json), JSON.stringify(json)).toEqual(bad)
    }
  })

  it('takes a read that names nothing or one commitment to leave out', () => {
    expect(parseAgentCountRead({})).toEqual({ ok: true, value: {} })
    expect(parseAgentCountRead({ excluding: HASH })).toEqual({
      ok: true,
      value: { excluding: HASH },
    })
    for (const json of [null, [], { excluding: '0x1' }, { agent: 'agt_1' }]) {
      expect(parseAgentCountRead(json)).toEqual(bad)
    }
  })
})

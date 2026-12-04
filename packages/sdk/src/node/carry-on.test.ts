import { describe, expect, it } from 'vitest'
import {
  CARRY_ON,
  readWait,
  STATUS_WAIT_MAX,
  WAIT_INPUT,
  waitFor,
  waitSentence,
} from './carry-on.js'
import { carryOnLine, readThen, THEN_COMMANDS } from './then.js'

describe('a status call that waits', () => {
  it('reads whole seconds up to the most, and nothing as no wait', () => {
    expect(readWait({})).toBe(0)
    expect(readWait({ wait_seconds: 0 })).toBe(0)
    expect(readWait({ wait_seconds: STATUS_WAIT_MAX })).toBe(STATUS_WAIT_MAX * 1000)
    for (const bad of [-1, 1.5, STATUS_WAIT_MAX + 1, '10', null]) {
      expect(() => readWait({ wait_seconds: bad })).toThrow('wait_seconds')
    }
    expect(WAIT_INPUT.properties.wait_seconds.maximum).toBe(STATUS_WAIT_MAX)
  })

  it('stops waiting the moment the request ends, failed or not, or when the time runs out', async () => {
    const started = Date.now()
    await waitFor(Promise.resolve(), 10_000)
    await waitFor(Promise.reject(new Error('lapsed')), 10_000)
    expect(Date.now() - started).toBeLessThan(1000)
    await waitFor(new Promise(() => {}), 50)
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
  })

  it('tells the model to wait in one call, then carry on only within what the person signed', () => {
    expect(waitSentence('status')).toContain(`call status with wait_seconds ${STATUS_WAIT_MAX}`)
    expect(CARRY_ON).toContain('carry on with the task they gave you')
    expect(CARRY_ON).toContain('only within the limits they signed')
    expect(CARRY_ON).toContain('request_change')
  })
})

describe('--then on connect and set-up', () => {
  it('splits off the command to carry on into, and leaves the rest to the command', () => {
    expect(readThen('connect', ['--business', 'b1'])).toEqual({
      own: ['--business', 'b1'],
      next: null,
    })
    expect(
      readThen('connect', ['--name', 'Research agent', '--then', 'try', 'first-deal']),
    ).toEqual({ own: ['--name', 'Research agent'], next: ['try', 'first-deal'] })
    expect(
      readThen('set-up', ['--proposal', 'p.json', '--then', 'loop', '--reserve', '12']),
    ).toEqual({ own: ['--proposal', 'p.json'], next: ['loop', '--reserve', '12'] })
  })

  it('carries on only into commands that act within the mandate', () => {
    expect(THEN_COMMANDS).toEqual(['try', 'loop', 'order', 'listen'])
    for (const next of ['connect', 'set-up', 'ask-to-sell', 'top-up', 'mcp', 'fresh']) {
      expect(readThen('connect', ['--then', next])).toHaveProperty('error')
    }
    expect(readThen('connect', ['--then'])).toHaveProperty('error')
  })

  it('takes no --then where set-up picks up no authority', () => {
    expect(readThen('set-up', ['status', '--then', 'loop'])).toHaveProperty('error')
    expect(readThen('set-up', ['cancel', '--then', 'loop'])).toHaveProperty('error')
  })

  it('says what it carries on into, or names the next step when nothing follows', () => {
    expect(carryOnLine(['try', 'first-deal'])).toContain('avow-sandbox try first-deal')
    expect(carryOnLine(null)).toContain('try first-deal')
  })
})

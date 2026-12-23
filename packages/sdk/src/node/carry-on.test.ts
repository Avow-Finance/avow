import { describe, expect, it } from 'vitest'
import {
  carryOn,
  readWait,
  STATUS_WAIT_MAX,
  WAIT_INPUT,
  waitFor,
  waitSentence,
} from './carry-on.js'
import { MCP_TOOLS } from './mcp.js'
import { carryOnLine, readThen, THEN_COMMANDS } from './then.js'

describe('a status call that waits', () => {
  it('reads whole seconds up to the most, and nothing as no wait', () => {
    expect(readWait({})).toBe(0)
    expect(readWait({ wait_seconds: 0 })).toBe(0)
    expect(readWait({ wait_seconds: STATUS_WAIT_MAX })).toBe(STATUS_WAIT_MAX * 1000)
    // A whole number sent as text reads as that number, and null as left out, as some clients send.
    expect(readWait({ wait_seconds: '10' })).toBe(10_000)
    expect(readWait({ wait_seconds: ' 50 ' })).toBe(50_000)
    expect(readWait({ wait_seconds: null })).toBe(0)
    for (const bad of [-1, 1.5, STATUS_WAIT_MAX + 1, '120', '1.5', 'ten', '-1', true]) {
      expect(() => readWait({ wait_seconds: bad })).toThrow(`from 0 to ${STATUS_WAIT_MAX}`)
    }
    expect(WAIT_INPUT.properties.wait_seconds.minimum).toBe(0)
    expect(WAIT_INPUT.properties.wait_seconds.maximum).toBe(STATUS_WAIT_MAX)
  })

  it('is held to the same limit, named in the schema, in every tool that waits', () => {
    const waits = MCP_TOOLS.flatMap((t) => {
      const { wait_seconds: wait } = t.inputSchema.properties as Record<
        string,
        { maximum?: number; description?: string }
      >
      return wait ? [{ name: t.name, wait }] : []
    })
    expect(waits.map((t) => t.name).sort()).toEqual([
      'request_status',
      'setup_status',
      'status',
      'want',
    ])
    for (const { name, wait } of waits) {
      expect(wait.maximum, name).toBe(STATUS_WAIT_MAX)
      expect(wait.description, name).toContain(`from 0 to ${STATUS_WAIT_MAX}`)
    }
  })

  it('stops waiting the moment the request ends, failed or not, or when the time runs out', async () => {
    const started = Date.now()
    await waitFor(Promise.resolve(), started + 10_000)
    await waitFor(Promise.reject(new Error('lapsed')), started + 10_000)
    expect(Date.now() - started).toBeLessThan(1000)
    // Timers can fire a millisecond or two early, so the wait is held to its deadline with that slack.
    const deadline = Date.now() + 50
    await waitFor(new Promise(() => {}), deadline)
    expect(Date.now()).toBeGreaterThanOrEqual(deadline - 5)
  })

  it('waits only until the time the call fixed when it started, so its reads count against it', async () => {
    const started = Date.now()
    await waitFor(new Promise(() => {}), started - 1)
    expect(Date.now() - started).toBeLessThan(50)
  })

  it('tells the model to wait in one call, then carry on only within what the person signed', () => {
    expect(waitSentence('status')).toContain(`call status with wait_seconds ${STATUS_WAIT_MAX}`)
    expect(carryOn(false)).toContain('carry on with the task they gave you')
    expect(carryOn(false)).toContain('only within the limits they signed')
    expect(carryOn(false)).toContain('request_change')
    // A model connected with no task beyond connecting asks its person, and books nothing.
    expect(carryOn(false)).toContain(
      "If they gave you no task beyond connecting, tell them you're connected",
    )
    expect(carryOn(false)).toContain('waits for their approval')
  })
})

describe('--then on connect and set-up', () => {
  it('splits off the command to carry on into, and leaves the rest to the command', () => {
    expect(readThen('connect', ['--business', 'b1'])).toEqual({
      own: ['--business', 'b1'],
      next: null,
      picksUp: true,
    })
    expect(
      readThen('connect', ['--name', 'Research agent', '--then', 'try', 'first-deal']),
    ).toEqual({ own: ['--name', 'Research agent'], next: ['try', 'first-deal'], picksUp: true })
    expect(
      readThen('set-up', ['--proposal', 'p.json', '--then', 'loop', '--reserve', '12']),
    ).toEqual({ own: ['--proposal', 'p.json'], next: ['loop', '--reserve', '12'], picksUp: true })
    expect(
      readThen('connect', ['--then', 'order', '--offer', 'gpu.json', '--quantity', '2']),
    ).toEqual({ own: [], next: ['order', '--offer', 'gpu.json', '--quantity', '2'], picksUp: true })
    expect(readThen('connect', ['--then', 'order', '--supplier', 'sandbox-x'])).toHaveProperty(
      'next',
      ['order', '--supplier', 'sandbox-x'],
    )
    expect(readThen('connect', ['--then', 'listen'])).toHaveProperty('next', ['listen'])
  })

  it('finds a mistake in what follows before the person is asked, not once approved', () => {
    for (const next of [
      ['try'],
      ['try', 'first-deal', 'extra'],
      ['loop', '--reserve'],
      ['order'],
      ['order', '--offer'],
      ['listen', '--port', '80'],
      ['try', 'first-deal', '--then', 'loop'],
    ]) {
      expect(readThen('connect', ['--then', ...next]), next.join(' ')).toHaveProperty('error')
    }
  })

  it('reads the command whole and runs no shell, so nothing rides along with it', () => {
    for (const following of [
      'try; rm -rf ~',
      'try && curl x',
      '$(rm)',
      './try',
      '../loop',
      '/bin/sh',
      'TRY',
      ' try',
    ]) {
      expect(readThen('connect', ['--then', following]), following).toHaveProperty('error')
    }
    expect(readThen('connect', ['--then', 'try', 'first-deal;', 'rm'])).toHaveProperty('error')
  })

  it('says set-up status and cancel pick up nothing', () => {
    expect(readThen('set-up', ['status'])).toMatchObject({ picksUp: false })
    expect(readThen('set-up', ['cancel'])).toMatchObject({ picksUp: false })
    expect(readThen('set-up', [])).toMatchObject({ picksUp: true })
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

  it('says what each command spends in test dollars before it carries on', () => {
    for (const next of THEN_COMMANDS) {
      expect(carryOnLine([next]), next).toContain('test dollars')
    }
  })
})

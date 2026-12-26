import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandZone, exactTimeIn, mcpZone } from './local-time.js'
import { NO_BROWSER_ENV } from './open-approval.js'

const MAC = { platform: 'darwin' as const, env: {} }
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone

describe("the time zone of the person's computer", () => {
  it('is read where the agent runs on a desktop, whatever it may open there', () => {
    expect(commandZone(MAC)).toBe(HERE)
    expect(mcpZone({ ...MAC, client: 'claude-code' })).toBe(HERE)
    expect(mcpZone({ ...MAC, env: { [NO_BROWSER_ENV]: '1' }, client: 'cursor' })).toBe(HERE)
  })

  it("is null wherever the computer may not be the person's", () => {
    const away = [
      { ...MAC, env: { SSH_CONNECTION: '1 2 3 4' } },
      { ...MAC, env: { SSH_TTY: '/dev/pts/0' } },
      { ...MAC, env: { CI: 'true' } },
      { platform: 'linux' as const, env: {} },
      { platform: 'linux' as const, env: { DISPLAY: ':0', CODESPACES: 'true' } },
      { platform: 'linux' as const, env: { DISPLAY: ':0', REMOTE_CONTAINERS: 'true' } },
    ]
    for (const place of away) {
      expect(commandZone(place)).toBeNull()
      expect(mcpZone({ ...place, client: 'claude-code' })).toBeNull()
    }
    expect(mcpZone({ ...MAC, client: null })).toBeNull()
    expect(mcpZone({ ...MAC, client: 'batch-runner' })).toBeNull()
  })

  it('is read for a chat Claude Desktop passes on only while someone is using this computer', () => {
    const passed = { ...MAC, client: 'local-agent-mode-avow-sandbox' }
    expect(mcpZone({ ...passed, atComputer: () => true })).toBe(HERE)
    expect(mcpZone({ ...passed, atComputer: () => false })).toBeNull()
    expect(
      mcpZone({ ...passed, env: { SSH_TTY: '/dev/pts/0' }, atComputer: () => true }),
    ).toBeNull()
  })
})

describe('a clock that belongs to no person', () => {
  const DESKTOP = { platform: 'linux' as const, env: { DISPLAY: ':0' } }
  const none = () => false
  afterEach(() => vi.unstubAllEnvs())

  it('reads a Linux desktop, which nothing marks as a container', () => {
    expect(commandZone(DESKTOP, none)).toBe(HERE)
    expect(mcpZone({ ...DESKTOP, client: 'claude-code' }, none)).toBe(HERE)
  })

  it.each(['/.dockerenv', '/run/.containerenv', '/run/systemd/container'])(
    'reads no zone where %s marks a container, whatever display it was given',
    (mark) => {
      const exists = (path: string) => path === mark
      expect(commandZone(DESKTOP, exists)).toBeNull()
      expect(mcpZone({ ...DESKTOP, client: 'claude-code' }, exists)).toBeNull()
    },
  )

  it.each(['container', 'KUBERNETES_SERVICE_HOST'])('reads no zone where %s is set', (name) => {
    const place = { ...DESKTOP, env: { ...DESKTOP.env, [name]: 'podman' } }
    expect(commandZone(place, none)).toBeNull()
  })

  it('takes a zone the computer never set for none', () => {
    vi.stubEnv('TZ', '')
    // Node names the zone of an empty TZ, and no calendar can read that name.
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Etc/Unknown')
    expect(commandZone(MAC)).toBeNull()
    expect(mcpZone({ ...MAC, client: 'claude-code' })).toBeNull()
  })
})

describe('a day or a time read in a time zone', () => {
  it('ends a day alone at its last second there', () => {
    expect(exactTimeIn('2026-12-11', 'Asia/Tokyo')).toBe('2026-12-11T23:59:59+09:00')
    expect(exactTimeIn('2026-12-11', 'UTC')).toBe('2026-12-11T23:59:59+00:00')
    expect(exactTimeIn('2026-12-11', 'Asia/Kolkata')).toBe('2026-12-11T23:59:59+05:30')
  })

  it('takes the offset in force then, not the one in force now', () => {
    expect(exactTimeIn('2026-12-11T17:00', 'America/New_York')).toBe('2026-12-11T17:00:00-05:00')
    expect(exactTimeIn('2026-07-10T17:00:30', 'America/New_York')).toBe('2026-07-10T17:00:30-04:00')
    // The clocks go back at 2 am on 1 Nov 2026, so 1:30 comes twice and the earlier one is taken.
    expect(exactTimeIn('2026-11-01T01:30', 'America/New_York')).toBe('2026-11-01T01:30:00-04:00')
    expect(exactTimeIn('2026-11-01', 'America/New_York')).toBe('2026-11-01T23:59:59-05:00')
  })

  it('reads nothing else', () => {
    for (const bad of ['2026-02-30', '2026-12-11T25:00', 'Friday', '2026-12-11T17:00:00Z', '']) {
      expect(exactTimeIn(bad, 'UTC')).toBeNull()
    }
  })
})

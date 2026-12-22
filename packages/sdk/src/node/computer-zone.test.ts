import { describe, expect, it } from 'vitest'
import { computerZone } from './computer-zone.js'

const MAC = { platform: 'darwin' as const, env: {}, client: 'claude-code' }

describe("the time zone of the person's computer", () => {
  it('is read only where the approval page may open in front of the person', () => {
    expect(computerZone(MAC)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it('is null over SSH, in CI, off a desktop and for a client nobody is known to work in', () => {
    for (const place of [
      { ...MAC, env: { SSH_CONNECTION: '1 2 3 4' } },
      { ...MAC, env: { SSH_TTY: '/dev/pts/0' } },
      { ...MAC, env: { CI: 'true' } },
      { ...MAC, platform: 'linux' as const },
      { ...MAC, client: 'batch-runner' },
      { ...MAC, client: null },
    ]) {
      expect(computerZone(place)).toBeNull()
    }
  })
})

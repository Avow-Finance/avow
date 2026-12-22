import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

// Every write to the disk takes a while, as one on a busy machine does.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      await new Promise((done) => setTimeout(done, 300))
      return real.writeFile(...args)
    },
  }
})
const { serve } = await import('./mcp.js')
const { fileStore } = await import('./platform.js')

describe('the MCP server as it exits', () => {
  it('leaves once a write its background work began is in place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-exit-writes-'))
    const file = join(dir, 'state', 'want.json')
    const input = new PassThrough()
    const inPlace = new Promise<boolean>((resolve) => {
      serve(dir, { input, output: new PassThrough(), exit: () => resolve(existsSync(file)) })
    })
    void fileStore(join(dir, 'state')).write('want', 'kept')
    input.end()
    expect(await inPlace).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('kept')
  })
})

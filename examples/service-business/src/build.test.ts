import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HELP } from './commands.js'

const MAIN = join(import.meta.dirname, '../dist/main.js')

/** Runs the built command offline, as a developer runs it, with no `.avow` and no network needed. */
const run = (...args: string[]) =>
  spawnSync(process.execPath, [MAIN, ...args], { encoding: 'utf8', timeout: 30_000 })

describe('the built command', () => {
  it('builds', () => {
    expect(existsSync(MAIN), 'Run pnpm build first').toBe(true)
  })

  it('prints its help', () => {
    const out = run('help')
    expect(out.status).toBe(0)
    expect(out.stdout.trim()).toBe(HELP)
  })

  it('refuses a command it does not take, and an order with no offer file', () => {
    const unknown = run('negotiate')
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toMatch(/There's no command negotiate/)
    const order = run('order')
    expect(order.status).toBe(1)
    expect(order.stderr).toMatch(/order takes the offer file/)
  }, 60_000)

  it('refuses words a command does not read, before it reads any folder', () => {
    const extra = run('serve', '--now')
    expect(extra.status).toBe(1)
    expect(extra.stderr).toMatch(/serve takes nothing more/)
  }, 30_000)
})

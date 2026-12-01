import { sandbox } from '@avow-finance/sdk'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../scripts/live/shared-business.mjs'
import { tryToBypass } from '../template/bypass.js'

/**
 * The template's bypass script on Moderato, against the run's sandbox business and an agent made
 * for this file. It reads the agent's item exactly as the SDK stored it, so this is also what
 * holds the script to that item's shape. Runs when AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}

describe.skipIf(!live)('npm run bypass on Moderato', () => {
  it("lands the call the key allows and has the chain revert the four it doesn't, moving nothing", async () => {
    const store = sandbox.memoryStore()
    await useSharedBusiness(store)
    await sandbox.business({
      config: {
        name: 'Bypass Live Test',
        authority: 500,
        dailyLimit: 1000,
        suppliers: [LIVE_SUPPLIER],
      },
      prompts,
      store,
      session: null,
      log: () => {},
    })
    const lines: string[] = []
    const { attempts, before, after } = await tryToBypass(await store.read('agent'), (l) =>
      lines.push(l),
    )
    expect(attempts.map((a) => [a.allowed, a.outcome, a.reason])).toEqual([
      [true, 'landed', null],
      [false, 'reverted', 'CallNotAllowed'],
      [false, 'reverted', 'CallNotAllowed'],
      [false, 'reverted', 'SpendingLimitExceeded'],
      [false, 'reverted', 'BadSignature'],
    ])
    // Each one reached a block, so each has a page in the explorer.
    for (const a of attempts) expect(a.link).toMatch(/\/tx\/0x[0-9a-f]{64}$/)
    expect(after).toBe(before)
    expect(lines.join('\n')).toContain("Tempo's keychain holds your agent's key to its mandate")
    expect(lines.join('\n')).toContain("only under an approval Avow's key signed")
  }, 300_000)
})

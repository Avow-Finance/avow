import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEMO_GPU_SUPPLIER } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { LIVE_PASSPHRASE, LIVE_SUPPLIER } from '../../../../scripts/live/shared-business.mjs'
import { fileStore } from '../node/platform.js'
import { loadSandboxDeployment } from './deployment.js'
import { demoSupplierId, type LoopStep, sandboxLoop } from './loop.js'
import { prepareSandboxBusiness } from './setup.js'

/**
 * The whole loop on Moderato against Avow's demo GPU supplier, from a sandbox business of its own
 * with an agent key made for this file and held in a folder made for it. The setup stands in for
 * the administrator's approval, and the loop runs with only the agent's key after it. Runs when
 * AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

describe.skipIf(!live)('the loop on Moderato', () => {
  it(
    'keeps one $10 booking, which comes back whole, and Avow confirms a $5 late-cancellation charge on the other',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-loop-live-'))
      const store = fileStore(join(dir, '.avow'))
      await prepareSandboxBusiness({
        config: {
          name: 'Loop Live Test',
          authority: 500,
          dailyLimit: 1000,
          suppliers: [LIVE_SUPPLIER],
        },
        prompts: {
          newPassphrase: async () => LIVE_PASSPHRASE,
          passphrase: async () => LIVE_PASSPHRASE,
          confirm: async () => true,
        },
        store,
        session: null,
        log: () => {},
      })
      const steps: LoopStep[] = []
      const outcome = await sandboxLoop({
        store,
        reserve: 10,
        onStep: (s) => steps.push(s),
        log: () => {},
      })
      expect(steps.filter((s) => s.type === 'accepted')).toHaveLength(2)
      expect(outcome.cancelled.charge.amount).toBe(5_000_000n)
      expect(outcome.cancelled.charge.outcome).toBe('confirmed')
      expect(outcome.cancelled.charge.paysAt).not.toBeNull()
      expect(outcome.kept?.state).toBe('released')
    },
    20 * 60_000,
  )
})

/**
 * The id the SDK names Avow's demo GPU supplier by, in what it tells an agent and in the asks it
 * reads, is the id the supplier serves in its profile, which is where every agent item takes it.
 * The live checks' own supplier is pinned to the same id here, and the served profile on Moderato
 * when AVOW_LIVE_TEMPO=1.
 */
describe("Avow's demo GPU supplier's id", () => {
  it('is the one the live checks book', () => {
    expect(LIVE_SUPPLIER.id).toBe(DEMO_GPU_SUPPLIER)
  })

  it.skipIf(!live)('is the one its profile serves on Moderato', async () => {
    const send: typeof fetch = (input, init) => fetch(input, init)
    expect(await demoSupplierId(await loadSandboxDeployment(undefined, send), send)).toBe(
      DEMO_GPU_SUPPLIER,
    )
  })
})

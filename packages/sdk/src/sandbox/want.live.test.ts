import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, TEST_BUSINESS_SUFFIX } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { fileStore } from '../node/platform.js'
import { sandboxServices } from './services.js'
import { prepareSandboxBusiness } from './setup.js'

/**
 * A want on Moderato, read against the test sellers testnet lists and Avow's directory, from the
 * run's sandbox business with an agent key made for this file. That agent's mandate names only
 * Avow's demo GPU supplier, so every service it finds needs approval, and the want books nothing,
 * asks nothing and moves no money. Runs when AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

describe.skipIf(!live)('a want on Moderato', () => {
  it(
    "finds a test seller's GPU hours, ranks them, and says what would have to change to book them",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-want-live-'))
      const store = fileStore(join(dir, '.avow'))
      await useSharedBusiness(store)
      await prepareSandboxBusiness({
        config: {
          name: 'Want Live Test',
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
      const services = await sandboxServices({ store })
      const now = BigInt(Math.floor(Date.now() / 1000))
      const choice = await services.findForWant({
        what: 'test GPU hour',
        quantity: 4,
        deliverBy: now + 24n * 3600n,
        maxTotal: dollars(20),
      })
      if (choice.kind !== 'needs_approval') throw new Error(`The want came to ${choice.kind}`)
      const { candidate, refusal, change } = choice.best
      expect(candidate.testBusiness).toBe(true)
      expect(candidate.supplier.name.endsWith(TEST_BUSINESS_SUFFIX)).toBe(true)
      expect(candidate.version.item.name).toBe('Test GPU hour')
      expect(candidate.quote.total).toBe(dollars(16))
      expect(['mandate.supplier_not_allowed', 'mandate.category_not_allowed']).toContain(
        refusal.code,
      )
      expect(change.kind === 'name_supplier' || change.kind === 'allow_category').toBe(true)

      // Eight GPUs for a day is 192 GPU hours, which no test offer takes in one booking.
      const day = await services.findForWant({
        what: 'GPU hour',
        quantity: 192,
        deliverBy: now + 4n * 24n * 3600n,
        maxTotal: dollars(400),
      })
      expect(day.kind).toBe('no_fit')
    },
    5 * 60_000,
  )
})

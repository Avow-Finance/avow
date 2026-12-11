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
import { cheapestOf, largestTestBooking, TINDERBROOK, testFitsFor } from '../test/want-live.js'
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
    "finds a test business's cheapest GPU hours, ranks them, and says what would have to change to book them",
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
      const want = {
        what: 'test GPU hour',
        quantity: 4,
        deliverBy: now + 24n * 3600n,
        maxTotal: dollars(20),
      }
      // Tinderbrook sells more than one item the words fit, so the want is held to the cheapest
      // fit on the day rather than to one item's name.
      const cheapest = cheapestOf(await testFitsFor(want, now))
      const choice = await services.findForWant(want)
      if (choice.kind !== 'needs_approval') throw new Error(`The want came to ${choice.kind}`)
      const { candidate, refusal, change } = choice.best
      expect(candidate.testBusiness).toBe(true)
      expect(candidate.supplier.name.endsWith(TEST_BUSINESS_SUFFIX)).toBe(true)
      expect(candidate.supplier.name.startsWith(TINDERBROOK)).toBe(true)
      const picked = cheapest.find((f) => f.version.item.name === candidate.version.item.name)
      expect(picked?.seller.startsWith(TINDERBROOK)).toBe(true)
      expect(candidate.quote.total).toBe(picked?.total)
      expect(candidate.quote.total).toBe(candidate.version.unitPrice * 4n)
      expect(['mandate.supplier_not_allowed', 'mandate.category_not_allowed']).toContain(
        refusal.code,
      )
      expect(change.kind === 'name_supplier' || change.kind === 'allow_category').toBe(true)

      // Eight GPUs for a day is 192 GPU hours, which only an offer taking 192 units in one booking
      // carries, and the want picks the cheapest of those. The budget sits over the H100 hour's
      // $422.40 listing, so the fit is booked at its listing, and the bargain under a $400 budget
      // is `want-bargain.live.test.ts`'s.
      const dayWant = {
        what: 'GPU hour',
        quantity: 192,
        deliverBy: now + 4n * 24n * 3600n,
        maxTotal: dollars(450),
      }
      const dayFits = cheapestOf(await testFitsFor(dayWant, now))
      const day = await services.findForWant(dayWant)
      if (day.kind !== 'needs_approval') throw new Error(`The 192-unit want came to ${day.kind}`)
      const dayPicked = day.best.candidate
      expect(dayPicked.testBusiness).toBe(true)
      expect(dayPicked.version.rules.maxPerBooking).toBeGreaterThanOrEqual(192)
      expect(dayFits.map((f) => f.version.item.name)).toContain(dayPicked.version.item.name)
      expect(dayPicked.quote.total).toBe(dayFits[0]?.total)

      // One unit more than any test offer takes in one booking fits nothing.
      const beyond = (await largestTestBooking()) + 1
      const none = await services.findForWant({
        what: 'GPU hour',
        quantity: beyond,
        deliverBy: now + 4n * 24n * 3600n,
        maxTotal: dollars(10_000),
      })
      expect(none.kind).toBe('no_fit')
    },
    5 * 60_000,
  )
})

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, TEST_BUSINESS_SUFFIX } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import {
  BUYER_BUSINESS,
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { fileStore } from '../node/platform.js'
import { letBuyFrom } from '../test/live-buyer.js'
import { TINDERBROOK } from '../test/want-live.js'
import { sandboxServices } from './services.js'
import { prepareSandboxBusiness } from './setup.js'
import { sandboxTestSellers } from './test-sellers.js'
import { bargainSentences, bargainSteps } from './want-bargain.js'
import { budgetUnitPrice, openingPrice } from './want-opening.js'

/**
 * The first buy on Moderato: "8 H100s for 24 hours, no more than $400" against Tinderbrook
 * Compute, a test business, whose H100 hour lists at $2.20, $422.40 for 192 units, and opens its
 * price to bargaining. A sandbox business, the run's buyer under the nightly runner and one of its
 * own otherwise, stands in for the person's, and its root
 * key, opened with the run's passphrase, stands in for the administrator who names Tinderbrook in the
 * agent's mandate. From there the agent acts with its own key alone: it opens at $337.92,
 * Tinderbrook's agent, running the SDK's own selling rule on testnet, counters at $384, and the
 * agent accepts, funds a $192 reserve and waits for Tinderbrook to accept on the lock. It spends
 * the business's test dollars. Runs when AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

describe.skipIf(!live)('the first buy on Moderato', () => {
  it(
    'bargains Tinderbrook’s $422.40 ask down to $384 within a $400 budget and books it',
    async () => {
      const listed = await sandboxTestSellers()
      if (!listed.listed) throw new Error("Testnet's sandbox lists no test sellers")
      const tinderbrook = listed.sellers.find((s) => s.name.startsWith(TINDERBROOK))
      if (!tinderbrook) throw new Error('Testnet lists no Tinderbrook')
      expect(tinderbrook.name.endsWith(TEST_BUSINESS_SUFFIX)).toBe(true)

      const store = fileStore(join(mkdtempSync(join(tmpdir(), 'avow-want-bargain-live-')), '.avow'))
      // The run's buyer when the nightly runner made one, and a business of its own otherwise.
      await useSharedBusiness(store, process.env, BUYER_BUSINESS)
      await prepareSandboxBusiness({
        config: {
          name: 'First Buy Live Test',
          authority: 250,
          dailyLimit: 500,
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
      // The $200 cap a setup proposes for this want, which no booking over $400 fits under.
      await letBuyFrom(store, tinderbrook.businessId, {
        cap: dollars(200),
        dailyLimit: dollars(500),
      })

      const services = await sandboxServices({ store })
      const now = BigInt(Math.floor(Date.now() / 1000))
      const want = {
        what: 'H100',
        quantity: 192,
        deliverBy: now + 4n * 24n * 3600n,
        maxTotal: dollars(400),
      }
      const outcome = await services.want(want, { pollEvery: 3_000 })
      if (outcome.kind !== 'bargained') throw new Error(`The want came to ${outcome.kind}`)
      const { choice } = outcome
      expect(choice.candidate.quote.total).toBe(422_400_000n)
      expect(choice.opening).toBe(openingPrice(choice.candidate.version, want))
      expect(budgetUnitPrice(choice.candidate.version, want)).toBe(2_080_000n)
      expect(outcome.outcome).toMatchObject({ ok: true })
      const steps = bargainSteps(outcome.outcome.order.thread)
      expect(steps.map((s) => [s.side, s.kind, s.total])).toEqual([
        ['buyer', 'propose', 337_920_000n],
        ['supplier', 'counter', dollars(384)],
        ['buyer', 'accept', dollars(384)],
      ])
      expect(
        bargainSentences({
          seller: tinderbrook.name,
          listedTotal: choice.candidate.quote.total,
          budget: want.maxTotal,
          steps,
        }),
      ).toEqual([
        `${tinderbrook.name} asked $422.40, over your $400 budget.`,
        'Your agent offered $337.92.',
        'Its agent came down to $384.',
        'Agreed at $384, within your $400 budget.',
      ])
    },
    20 * 60_000,
  )
})

import type { JobOfferDraft } from '@avow-finance/sdk'
import { DEMO_JOB_TIMING, dollars, JOB, JOB_OFFER_START_MIN } from '@avow-finance/spec'

/**
 * The one job this business sells, as a `job/1` offer. It runs on one H100 in the demo region,
 * which is what Avow's demo GPU supplier lists on testnet, so the compute the job relies on can be
 * booked there and fits the job. The kind of work says it's a test, since a person reads it on the
 * card they sign and a buyer reads it in the offer.
 */

/** The kind of work, which is the item the seller's mandate names. */
export const JOB_KIND = 'test fine-tuning'

/**
 * Work starts the least time after the order a job offer allows. Avow approves a buyer's reserve
 * for a sale only once the seller's acceptance deadline is 15 minutes away or less, and a job's
 * acceptance deadline is its start, so a later start would leave the buyer's first funding refused.
 */
export const START_AFTER = JOB_OFFER_START_MIN

/** The offer as the seller writes it, before Avow names its business in it. */
export const jobOffer = (): JobOfferDraft => ({
  template: JOB,
  work: {
    kind: JOB_KIND,
    summary:
      'Fine-tune a small model on a sample dataset. A test job on testnet that delivers nothing',
  },
  compute: { gpu: 'H100', count: 1, region: 'demo' },
  currency: 'USD',
  price: dollars(40),
  rules: {
    startAfter: START_AFTER,
    turnaround: 10n * 60n,
    gracePeriod: 2n * 60n,
    dailyCapacity: 4,
    lateCancellationBps: 2_500,
    noShowBps: 1_500,
  },
})

/**
 * How long the seller has to book the compute and quote before the order lapses, in seconds. The
 * buyer's order lapses `DEMO_JOB_TIMING.accept` before work starts, so the seller can still accept.
 */
export const QUOTE_WITHIN = START_AFTER - DEMO_JOB_TIMING.accept

/** The file `publish` writes the offer to, which the seller hands the buyer. */
export const OFFER_FILE = 'test-fine-tuning.offer.json'

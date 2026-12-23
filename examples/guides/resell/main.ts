import { writeFileSync } from 'node:fs'
import {
  moderatoTransactionUrl,
  sandboxAgent,
  sandboxMailbox,
  sandboxServices,
} from '@avow-finance/sdk'
import {
  DEMO_GPU_SUPPLIER,
  dollars,
  isJobOfferVersion,
  JOB,
  JOB_OFFER_START_MIN,
  toWire,
} from '@avow-finance/spec'

// A job that runs on one H100, which is what Avow's demo GPU supplier, a test business, lists.
const KIND = 'test fine-tuning'
const services = await sandboxServices()
const job = (await services.published()).find((v) => isJobOfferVersion(v) && v.work.kind === KIND)
if (!job) {
  const { version, id } = await services.publish({
    template: JOB,
    work: { kind: KIND, summary: 'Fine-tune a small model on a sample dataset. A test job' },
    compute: { gpu: 'H100', count: 1, region: 'demo' },
    currency: 'USD',
    price: dollars(40),
    rules: {
      startAfter: JOB_OFFER_START_MIN,
      turnaround: 10n * 60n,
      gracePeriod: 2n * 60n,
      dailyCapacity: 4,
      lateCancellationBps: 2_500,
      noShowBps: 1_500,
    },
  })
  writeFileSync('test-fine-tuning.offer.json', `${JSON.stringify(toWire(version), null, 2)}\n`)
  console.log(`Published job ${id}, and wrote test-fine-tuning.offer.json for the buyer.`)
}

// The job is sold under the seller's mandate, and its compute is bought under the buyer's mandate.
const standing = await services.sellerStanding()
console.log(standing.notice)
const agent = await sandboxAgent({ session: null })
if (standing.state !== 'in_force' || !agent.suppliers.some((s) => s.id === DEMO_GPU_SUPPLIER)) {
  console.log(
    `Selling needs a seller's mandate in force, from npx avow-sandbox ask-to-sell, and a mandate that names ${DEMO_GPU_SUPPLIER}.`,
  )
  process.exit(1)
}

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
console.log('Listening for job orders. Ctrl+C stops between orders.')
const tx = (hash: `0x${string}` | null) => (hash ? ` ${moderatoTransactionUrl(hash)}` : '')
const mailbox = await sandboxMailbox()
await mailbox.listen({
  signal: stop.signal,
  onStep: ({ orderId }, step) => {
    if (step.step === 'compute') {
      console.log(`Order ${orderId}: booked the compute in your own lock.${tx(step.reservedIn)}`)
    } else if (step.step === 'quoted') {
      // The check a buyer runs proves only that this booking was accepted when it was checked.
      console.log(
        `Order ${orderId}: quoted terms that name that booking as the one the job relies on.`,
      )
    } else if (step.step === 'accepted') {
      console.log(`Order ${orderId}: accepted on the buyer's lock.${tx(step.acceptedIn)}`)
    } else {
      console.log(`Order ${orderId}: declined, and the buyer hears ${step.decline.reason}.`)
    }
  },
  onError: ({ orderId }, error) =>
    console.log(`Order ${orderId}: ${error instanceof Error ? error.message : String(error)}`),
})

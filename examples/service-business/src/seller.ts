import { writeFileSync } from 'node:fs'
import {
  fileStore,
  moderatoTransactionUrl,
  type SandboxServices,
  sandboxAgent,
  sandboxMailbox,
  sandboxServices,
} from '@avow-finance/sdk'
import {
  DEMO_GPU_SUPPLIER,
  isJobOfferVersion,
  type JobOfferVersion,
  type MailboxOrder,
  toWire,
} from '@avow-finance/spec'
import { GUIDED_SETUP, JOB_KIND, jobOffer, OFFER_FILE } from './offer.js'
import {
  bookingNext,
  businessLine,
  DEPENDENCY_CLAIM,
  offerLines,
  SELLER_SPENDS,
  sellStepLine,
  whatBacksWhat,
} from './words.js'

/**
 * The selling side, run in the folder of an agent connected with `npx avow-sandbox connect --sell`.
 * It signs only with the agent's own keys in `.avow`, and approves nothing. The seller's mandate
 * comes from the SDK's guided setup, where a person answers its questions and the administrator
 * signs it with their passkey.
 */

type Log = (line: string) => void

const services = () => sandboxServices({ store: fileStore() })

/** The one job offer the folder publishes, or null when it publishes none. */
async function publishedJob(s: SandboxServices): Promise<JobOfferVersion | null> {
  const job = (await s.published()).find(
    (v): v is JobOfferVersion => isJobOfferVersion(v) && v.work.kind === JOB_KIND,
  )
  return job ?? null
}

/** Step 1. Publishes the job offer, keeps it in `.avow` and writes the file the buyer orders from. */
export async function publish(log: Log): Promise<void> {
  const s = await services()
  if (!s.sells) {
    throw new Error(
      'This agent holds no signing key, so it can sell nothing. Connect it with npx avow-sandbox connect --sell.',
    )
  }
  log(businessLine(s.businessId))
  const published = await s.publish(jobOffer())
  writeFileSync(OFFER_FILE, `${JSON.stringify(toWire(published.version), null, 2)}\n`)
  for (const line of offerLines(published.version)) log(line)
  log(`Published as ${published.id}, and written to ${OFFER_FILE}. Hand that file to the buyer.`)
  if (published.standing) log(published.standing.notice)
}

/**
 * Step 3, once guided setup has a seller's mandate in force. Sells each order for the job under the seller's mandate in force. It books the compute
 * the job runs on, quotes version 3 terms that name that booking, and accepts once the buyer funds.
 */
export async function serve(log: Log, signal: AbortSignal): Promise<boolean> {
  const s = await services()
  log(businessLine(s.businessId))
  const standing = await s.sellerStanding()
  log(standing.notice)
  if (standing.state !== 'in_force') {
    log(`Run ${GUIDED_SETUP} first, so a person sets the limits and your administrator signs them.`)
    return false
  }
  if (!(await publishedJob(s)))
    throw new Error("Publish the offer first, with this example's publish command.")
  // The compute is booked under the agent's buyer's mandate, which has to name the demo supplier.
  const agent = await sandboxAgent({ store: fileStore(), session: null, log })
  if (!agent.suppliers.some((supplier) => supplier.id === DEMO_GPU_SUPPLIER)) {
    log(
      `Your agent's mandate doesn't name ${DEMO_GPU_SUPPLIER}, Avow's demo GPU supplier, so it can't book a job's compute. Ask your administrator to name it.`,
    )
    return false
  }
  for (const line of SELLER_SPENDS) log(line)
  log(
    `Your agent can hold $${(await agent.left()).toFixed(2)} more in bookings now, as your lock counts it.`,
  )
  for (const line of whatBacksWhat('seller')) log(line)
  log('Listening for orders. Ctrl+C stops between orders.')
  const told = new Set<string>()
  const mailbox = await sandboxMailbox({ store: fileStore() })
  await mailbox.listen({
    signal,
    accept: (order: MailboxOrder) => {
      if (!told.has(order.orderId)) {
        told.add(order.orderId)
        log(bookingNext(order))
      }
      return true
    },
    onStep: (order, step) => {
      log(sellStepLine(order, step, moderatoTransactionUrl))
      if (step.step === 'quoted') log(DEPENDENCY_CLAIM)
    },
    onRead: (read) => {
      if (!read.ok) {
        const why = read.error instanceof Error ? read.error.message : String(read.error)
        log(`Reading the inbox failed (${why}), so the agent reads it again shortly.`)
      }
    },
    onError: (order, error) =>
      log(`Order ${order.orderId}: ${error instanceof Error ? error.message : String(error)}`),
  })
  return true
}

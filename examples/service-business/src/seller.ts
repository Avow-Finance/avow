import { writeFileSync } from 'node:fs'
import {
  fileStore,
  hasSettled,
  isUsable,
  moderatoTransactionUrl,
  type SandboxServices,
  SellAskWaiting,
  sandboxAgent,
  sandboxMailbox,
  sandboxServices,
} from '@avow-finance/sdk'
import {
  DEMO_GPU_SUPPLIER,
  formatUsd,
  isJobOfferVersion,
  JOB_CATEGORY,
  type JobOfferVersion,
  type MailboxOrder,
  toWire,
} from '@avow-finance/spec'
import { ANSWER_FLAGS, readAnswers } from './answers.js'
import { JOB_KIND, jobOffer, OFFER_FILE } from './offer.js'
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
 * It signs only with the agent's own keys in `.avow`, and approves nothing. A person answers the
 * seller's mandate's questions and the administrator signs it with their passkey.
 */

type Log = (line: string) => void

const now = () => BigInt(Math.floor(Date.now() / 1000))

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
 * Step 2. Asks the business's administrator for a seller's mandate with exactly the person's
 * answers, then waits for the decision. It only asks. The administrator signs with their passkey.
 */
export async function mandate(args: readonly string[], log: Log, signal: AbortSignal) {
  const s = await services()
  const standing = await s.sellerStanding()
  if (standing.state === 'in_force') {
    log("A seller's mandate is already in force for this agent, so nothing was asked.")
    return true
  }
  if (standing.state === 'off') {
    log(standing.notice)
    return false
  }
  const job = await publishedJob(s)
  if (!job) throw new Error('Publish the offer first, with node $APP publish.')
  const read = readAnswers(args, now(), job.work.kind)
  if (!read.ok) {
    if ('error' in read) throw new Error(read.error)
    log(
      'Every answer is yours, and none has a value of its own. Nothing was asked. Give each of these.',
    )
    for (const flag of read.missing) log(`  ${flag}: ${ANSWER_FLAGS[flag]}`)
    return false
  }
  const built = await s.termsToSell(read.answers, JOB_CATEGORY)
  if (!built.ok) {
    throw new Error(
      `Those answers build no seller's mandate this offer can sell under (${built.problem}${'reason' in built ? `, ${built.reason}` : ''}).`,
    )
  }
  const t = built.terms
  log("Your agent asks your administrator to sign a seller's mandate with these limits.")
  log(
    `  It sells ${read.answers.item === null ? 'any job' : `"${job.work.kind}" jobs`} at ${formatUsd(read.answers.minUnitPrice)} a job or more, up to ${formatUsd(t.maxOrderValue)} an order.`,
  )
  log(
    `  It has at most ${formatUsd(t.maxOutstanding)} promised and not yet delivered, due at most ${t.maxDeliveryHorizon / 3600n} hours ahead.`,
  )
  log(
    `  It sells to ${t.buyers.length === 0 ? 'any business' : t.buyers.join(', ')}, by itself inside these limits, until ${new Date(Number(t.expiry) * 1000).toISOString().slice(0, 10)}.`,
  )
  let asked: Awaited<ReturnType<SandboxServices['awaitSellRequest']>>
  try {
    const outcome = await s.askToSell(t)
    if (!outcome.ok) {
      log(outcome.notice)
      return false
    }
    asked = outcome.asked
  } catch (error) {
    if (!(error instanceof SellAskWaiting)) throw error
    log(error.message)
    asked = error.asked
  }
  log(`Send your administrator this link to decide with their passkey: ${asked.link}`)
  log(
    'The link grants nothing to whoever opens it. Waiting for the decision. Ctrl+C stops waiting, and the request keeps waiting.',
  )
  const settled = await s.awaitSellRequest(asked.request.id, { signal })
  const inForce = isUsable(settled.request) && (await s.sellerStanding()).state === 'in_force'
  if (inForce) log("Signed. The seller's mandate is in force.")
  else if (hasSettled(settled.request))
    log(`The request ended as ${settled.request.status.state}, so this agent sells nothing.`)
  return inForce
}

/**
 * Step 3. Sells each order for the job under the seller's mandate in force. It books the compute
 * the job runs on, quotes version 3 terms that name that booking, and accepts once the buyer funds.
 */
export async function serve(log: Log, signal: AbortSignal): Promise<boolean> {
  const s = await services()
  log(businessLine(s.businessId))
  const standing = await s.sellerStanding()
  log(standing.notice)
  if (standing.state !== 'in_force') {
    log(
      'Run node $APP mandate first, so a person sets the limits and your administrator signs them.',
    )
    return false
  }
  if (!(await publishedJob(s))) throw new Error('Publish the offer first, with node $APP publish.')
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
    onError: (order, error) =>
      log(`Order ${order.orderId}: ${error instanceof Error ? error.message : String(error)}`),
  })
  return true
}

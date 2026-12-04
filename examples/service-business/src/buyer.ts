import { readFileSync } from 'node:fs'
import {
  fileStore,
  lockReadersFor,
  MODERATO_FACTORIES,
  moderatoClient,
  moderatoTransactionUrl,
  sandboxMailbox,
  verifyUrl,
} from '@avow-finance/sdk'
import {
  type ChainedJobTerms,
  type CommitmentReference,
  isChainedTerms,
  type JobOfferVersion,
  jobVerificationOf,
  type MailboxOrder,
  parseJobOfferVersion,
} from '@avow-finance/spec'
import { verifyJobVerification } from '@avow-finance/verifier'
import {
  businessLine,
  buyerSpends,
  buyStepLine,
  DEPENDENCY_CLAIM,
  jobCheckLines,
  offerLines,
  stoppedLine,
  whatBacksWhat,
} from './words.js'

/**
 * The buying side, run in the folder of a second agent, connected to a second business whose
 * mandate names the seller's business for jobs. Its agent orders one job from the offer file,
 * checks the quote and the compute booking it names, funds its reserve within its mandate, and
 * reads the job back from the chain once the seller accepts.
 */

type Log = (line: string) => void

/** Reads the offer file the seller handed over, refusing anything that isn't a sound job offer. */
export function readOfferFile(text: string): JobOfferVersion {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error("The offer file isn't JSON.")
  }
  const parsed = parseJobOfferVersion(json)
  if (!parsed.ok)
    throw new Error(`The offer file holds no job offer the spec reads (${parsed.reason}).`)
  return parsed.value
}

/** Reads an accepted job back from the chain, through the factories the SDK trusts. */
async function readBack(order: Extract<MailboxOrder, { status: 'accepted' }>, log: Log) {
  const terms = order.quote.terms
  if (!isChainedTerms(terms)) return
  const reference: CommitmentReference = {
    kind: 'commitment',
    chainId: order.buyer.chainId,
    lock: order.buyer.lock,
    commitmentId: order.commitmentId,
    side: 'buyer',
    termsHash: order.quote.agreement.termsHash,
  }
  log(`Anyone can check the job's commitment at ${verifyUrl(reference)}`)
  const client = moderatoClient()
  const factories = MODERATO_FACTORIES.map((f) => f.address)
  const check = await verifyJobVerification(
    {
      verification: jobVerificationOf(terms as ChainedJobTerms, order.quote.salt, reference),
      now: BigInt(Math.floor(Date.now() / 1000)),
    },
    { readers: lockReadersFor(client, reference.chainId, factories) },
  )
  for (const line of jobCheckLines(check)) log(line)
}

/** Orders one job from the offer file and sees it through to the seller's acceptance. */
export async function order(file: string, log: Log, signal: AbortSignal): Promise<boolean> {
  const offer = readOfferFile(readFileSync(file, 'utf8'))
  const mailbox = await sandboxMailbox({ store: fileStore() })
  log(businessLine(mailbox.businessId))
  for (const line of offerLines(offer)) log(line)
  log(buyerSpends(offer))
  const left = (await mailbox.unfinished()).find((r) => r.supplierBusinessId === offer.supplier)
  if (left) log(`Picking up order ${left.orderId}, sent before this agent stopped.`)
  const outcome = await mailbox.buy({
    supplier: offer.supplier,
    offer,
    ...(left ? { resume: left.orderId } : {}),
    signal,
    onStep: (step) => {
      log(buyStepLine(step, moderatoTransactionUrl))
      if (step.step === 'quoted') log(DEPENDENCY_CLAIM)
    },
  })
  if (!outcome.ok) {
    log(stoppedLine(outcome.order.orderId, outcome.reason))
    return false
  }
  if (outcome.order.status === 'accepted') await readBack(outcome.order, log)
  for (const line of whatBacksWhat('buyer')) log(line)
  return true
}

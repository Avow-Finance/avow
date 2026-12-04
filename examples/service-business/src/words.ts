import type { BuyStep, SellStep } from '@avow-finance/sdk'
import {
  formatUsd,
  type JobOfferVersion,
  jobOfferQuote,
  type MailboxOrder,
  type ReasonCode,
} from '@avow-finance/spec'
import type { JobVerificationCheck } from '@avow-finance/verifier'

/**
 * What the app says, in one place, so the tests can hold every sentence to the rules: a test
 * business is called one, test dollars are named before anything is booked, and nothing says
 * more than a check proves.
 */

const minutes = (seconds: bigint) => `${seconds / 60n} minutes`

/** Says which business this is, and that it's a test business on testnet. */
export const businessLine = (businessId: string) =>
  `Your business ${businessId} is a sandbox business on Tempo's Moderato testnet, a test business no check has verified, and it deals only in test dollars.`

/** Names another business, which is a sandbox business too. */
export const otherBusiness = (businessId: string) =>
  `${businessId}, a sandbox business no check has verified`

/** The offer in sentences, as the seller publishes it and the buyer reads it. */
export function offerLines(v: JobOfferVersion): string[] {
  const q = jobOfferQuote(v)
  const r = v.rules
  return [
    `A job of ${v.work.kind} from ${otherBusiness(v.supplier)}. ${v.work.summary}.`,
    `${formatUsd(v.price)} a job, run on ${v.compute.count} ${v.compute.gpu} in the ${v.compute.region} region.`,
    `Work starts ${minutes(r.startAfter)} after the order and is due ${minutes(r.turnaround)} after that, and the seller takes up to ${r.dailyCapacity} a day.`,
    `The buyer's reserve is ${formatUsd(q.reserve)}, the larger of a ${formatUsd(q.lateCancellation)} late-cancellation charge and a ${formatUsd(q.noShow)} no-show charge.`,
  ]
}

/** What selling spends, said once before the agent starts listening and so before any booking. */
export const SELLER_SPENDS = [
  "Each order this agent quotes first books the compute its job runs on, one H100 from Avow's demo GPU supplier, a test business.",
  "That booking reserves test dollars from your business's lock, the reserve the demo supplier's offer names, and your agent's own mandate holds it to its limits. The reserve comes back at the booking's release date unless the supplier reports a charge.",
  'No real money moves. The usage price per GPU-hour is paid outside the lock, and this example pays none of it.',
]

/** Said for each new order before the agent books compute for it. */
export const bookingNext = (order: MailboxOrder) =>
  `Order ${order.orderId} from ${otherBusiness(order.buyer.businessId)}. If your seller's mandate allows the sale, its compute is booked next, which reserves test dollars from your lock.`

/** What the job's terms prove about the compute, and what they don't. */
export const DEPENDENCY_CLAIM =
  "A check of that booking proves a matching booking was accepted when it was checked, and nothing after that. Nothing stops a business cancelling its compute later, and nothing checks that the same compute wasn't sold twice."

/** What backs what, so nobody reads more into a job than its reserves hold, from either side. */
export function whatBacksWhat(side: 'seller' | 'buyer'): string[] {
  const promise = side === 'seller' ? "Your business's promise" : "The seller's promise"
  const owner = side === 'seller' ? 'your business' : 'the seller'
  return [
    "The buyer's reserve backs only the job's two charges against the buyer. The job's price is paid by a separate transfer on delivery, and this example delivers nothing and pays nothing.",
    `${promise} to deliver the job rests on its word alone. No reserve backs it, and the compute booking backs only what ${owner} owes the GPU supplier.`,
  ]
}

const tx = (hash: `0x${string}` | null, url: (hash: `0x${string}`) => string) =>
  hash ? ` ${url(hash)}` : ''

/** One line for each step of a sale. */
export function sellStepLine(
  order: MailboxOrder,
  step: SellStep,
  url: (hash: `0x${string}`) => string,
): string {
  const id = order.orderId
  switch (step.step) {
    case 'compute':
      return `Order ${id}: the demo GPU supplier accepted the compute booking.${tx(step.reservedIn, url)}`
    case 'quoted':
      return `Order ${id}: quoted version 3 terms that name the compute booking as the one the job relies on, under your seller's mandate.`
    case 'accepted':
      return `Order ${id}: accepted the buyer's commitment on the buyer's lock.${tx(step.acceptedIn, url)}`
    case 'declined':
      return `Order ${id}: declined, and the buyer hears ${step.decline.reason}.${step.refusal ? ` Your agent's own reason is ${step.refusal}.` : ''}`
  }
}

/** One line for each step of a purchase. */
export function buyStepLine(step: BuyStep, url: (hash: `0x${string}`) => string): string {
  switch (step.step) {
    case 'ordered':
      return `Ordered ${step.order.orderId}. Nothing is reserved yet.`
    case 'quoted':
      return 'Quoted. Checking the terms, your mandate and the compute booking they name, before anything is reserved.'
    case 'reserved':
      return `Reserved in your lock. Waiting for the seller to accept.${tx(step.fundedIn, url)}`
    case 'accepted':
      return `The seller accepted.${tx(step.acceptedIn, url)}`
  }
}

/** What the buyer is told before it orders, with the test dollars it reserves. */
export function buyerSpends(v: JobOfferVersion): string {
  const { reserve } = jobOfferQuote(v)
  return `Once the seller quotes, this order reserves ${formatUsd(reserve)} of test dollars from your business's lock, after your agent checks the compute booking the quote names. No real money moves.`
}

/** What a purchase ended with when it didn't end accepted. */
export const stoppedLine = (orderId: string, reason: ReasonCode | string) =>
  `Order ${orderId} ended with ${reason}. Nothing more is reserved for it.`

/** What reading the job back from the chain showed, after it was accepted. */
export function jobCheckLines(check: JobVerificationCheck): string[] {
  if (check.outcome === 'refused') {
    return [`Reading the job back from the chain refused it with ${check.reason}.`]
  }
  const lines = [
    `Read back from the chain at block ${check.job.block.number}, the job ${check.outcome === 'stands' ? 'stands, accepted with no charge reported' : `is ${check.outcome.replace('_', ' ')}`}.`,
  ]
  for (const booking of check.bookings) {
    lines.push(
      booking.standing
        ? `The compute booking it names stood in the seller's lock at that block. This read doesn't test fit, which your agent checked before it reserved.`
        : `The compute booking it names didn't stand at that block, with ${booking.reason}. A booking that fell away changes nothing in the job's own terms.`,
    )
  }
  return lines
}

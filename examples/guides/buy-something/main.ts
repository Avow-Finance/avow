import { sandboxServices, stopLink, verifyUrl, wantReceipt } from '@avow-finance/sdk'
import { dollars, formatUsd } from '@avow-finance/spec'

// "I want 24 H100 hours delivered within two days, no more than $60." Each field is the person's.
const services = await sandboxServices()
const outcome = await services.want({
  what: 'H100 hour',
  quantity: 24,
  deliverBy: BigInt(Math.floor(Date.now() / 1000) + 2 * 24 * 3600),
  maxTotal: dollars(60),
})

if (outcome.kind === 'booked') {
  const { order } = outcome.outcome
  const receipt = wantReceipt(order)
  if (receipt && (order.status === 'reserved' || order.status === 'accepted')) {
    const seller = outcome.choice.candidate
    const stands = order.status === 'accepted' ? 'booked' : 'awaiting supplier acceptance'
    console.log(`${formatUsd(receipt.reserve)} reserved with ${seller.supplier.name}, ${stands}.`)
    console.log(
      `${receipt.quantity} of ${receipt.item} for ${formatUsd(receipt.price)}, paid outside the lock.`,
    )
    const reference = {
      kind: 'commitment' as const,
      chainId: order.buyer.chainId,
      lock: order.buyer.lock,
      commitmentId: order.commitmentId,
      side: 'buyer' as const,
      termsHash: order.quote.agreement.termsHash,
    }
    console.log(`Anyone can check it against the chain at ${verifyUrl(reference)}`)
    console.log(`Your person stops new commitments at ${stopLink(outcome.choice.agentKey)}`)
  } else {
    console.log(`Order ${order.orderId} ended ${order.status}, and nothing is reserved.`)
    process.exitCode = 1
  }
} else if (outcome.kind === 'bargained') {
  // The best fit listed over the budget and opened its price. negotiate-a-deal prints every move.
  console.log(`The agent bargained, and the thread stands ${outcome.outcome.order.status}.`)
  if (!outcome.outcome.ok) process.exitCode = 1
} else if (outcome.kind === 'unapproved') {
  // The mandate hands this booking to your person, who declined it or left it to lapse.
  console.log('Your person didn\'t approve this booking, so nothing was ordered.')
  process.exitCode = 1
} else {
  // Nothing was sent. The mandate refused every fit, or no offer fits the four fields.
  const refused =
    outcome.kind === 'no_fit'
      ? ''
      : ` The check refused the best fit with ${outcome.best.refusal.code}.`
  console.log(`Nothing was booked (${outcome.kind}).${refused}`)
  process.exitCode = 1
}

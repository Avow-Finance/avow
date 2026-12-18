import { bargainSteps, sandboxServices, stopLink } from '@avow-finance/sdk'
import { dollars, formatUsd } from '@avow-finance/spec'

// 192 H100 hours for no more than $400. The listing comes to more, and the offer opens its price,
// so want bargains within the budget and reserves only once both agents agree.
const services = await sandboxServices()
const outcome = await services.want({
  what: 'H100 hour',
  quantity: 192,
  deliverBy: BigInt(Math.floor(Date.now() / 1000) + 2 * 24 * 3600),
  maxTotal: dollars(400),
})

if (outcome.kind === 'bargained') {
  const { order } = outcome.outcome
  const seller = outcome.choice.candidate
  console.log(`${seller.supplier.name} asked ${formatUsd(seller.quote.total)}.`)
  // Every move in the thread, which is for the buyer and its person alone.
  const did = {
    propose: 'proposed',
    counter: 'countered with',
    accept: 'accepted',
    decline: 'declined',
  }
  for (const step of bargainSteps(order.thread)) {
    const price = step.total === null ? 'with no price' : `${formatUsd(step.total)} in all`
    console.log(`The ${step.side} ${did[step.kind]} ${price}.`)
  }
  if (outcome.outcome.ok) {
    console.log('The seller accepted on your lock, so the commitment stands.')
    console.log(`Your person stops new commitments at ${stopLink(outcome.choice.agentKey)}`)
  } else {
    const why = outcome.outcome.turn === null ? outcome.outcome.reason : 'the next move is yours'
    console.log(`The thread stands ${order.status} with nothing committed (${why}).`)
    process.exitCode = 1
  }
} else {
  // The best fit didn't need bargaining, or nothing fit, or the mandate refused every fit.
  console.log(`No bargain was made (${outcome.kind}).`)
  process.exitCode = 1
}

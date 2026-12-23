import { fileStore, salesReport, sandboxServices } from '@avow-finance/sdk'
import { dollars, formatUsd, isJobOfferVersion } from '@avow-finance/spec'

const HOUR = 3600n
const services = await sandboxServices()
if (!services.sells) {
  throw new Error(
    'This agent holds no signing key. Connect it with npx avow-sandbox connect --sell.',
  )
}

// The guide's offer, published once: an hour of audio transcribed for $50, its price open to bargaining.
const ITEM = 'Transcript'
const has = (await services.published()).some((v) => !isJobOfferVersion(v) && v.item.name === ITEM)
if (!has) {
  const { id } = await services.publish({
    item: { name: ITEM, summary: 'One hour of audio transcribed into English text' },
    currency: 'USD',
    unitPrice: dollars(50),
    rules: {
      evidence: 'The transcript is delivered as a text file',
      leadTime: 24n * HOUR,
      maxPerBooking: 1,
      dailyCapacity: 10,
      freeCancelWindow: 0n,
      lateCancellationBps: 2_000,
      noShowBps: 5_000,
      payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
    },
    negotiation: { open: ['unitPrice'], leadTime: null },
  })
  console.log(`Published offer ${id}, ${ITEM} at ${formatUsd(dollars(50))} a unit.`)
}

// Only an administrator signs a seller's mandate, and where Avow holds them the agent sells nothing without one.
const standing = await services.sellerStanding()
console.log(standing.notice)
if (standing.state === 'missing') {
  console.log('Run npx avow-sandbox ask-to-sell for guided setup, then run this again.')
  process.exit(1)
}

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
console.log('Listening for orders and for buyers who bargain. Ctrl+C stops.')
const failed = (id: string) => (error: unknown) =>
  console.log(`Order ${id}: ${error instanceof Error ? error.message : String(error)}`)
await Promise.all([
  services.listen({
    signal: stop.signal,
    onStep: (order, step) => console.log(`Order ${order.orderId}: ${step.step}.`),
    onError: (order, error) => failed(order.orderId)(error),
  }),
  services.listenThreads({
    signal: stop.signal,
    onStep: (order, step) => console.log(`Thread order ${order.orderId}: ${step.step}.`),
    onError: (order, error) => failed(order.orderId)(error),
  }),
])

// What sold, read from the folder alone, as npx avow-sandbox sales prints it.
const report = await salesReport(fileStore(), BigInt(Math.floor(Date.now() / 1000)))
for (const sale of report.sales) {
  console.log(`Sold ${sale.units} of ${sale.item} for ${formatUsd(sale.price)}, ${sale.state}.`)
}
console.log(
  `${report.due.length} accepted commitment${report.due.length === 1 ? '' : 's'} to deliver.`,
)

import { sandboxAuctions, sandboxServices } from '@avow-finance/sdk'
import { formatUsd, isJobOfferVersion, offerVersionId } from '@avow-finance/spec'

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const now = () => BigInt(Math.floor(Date.now() / 1000))

// The first service this folder publishes, three units of it, at a floor of its listed price.
const services = await sandboxServices()
const offer = (await services.published()).find((v) => !isJobOfferVersion(v))
if (!offer || isJobOfferVersion(offer)) {
  throw new Error('This folder publishes no service. Publish one with npx avow-sandbox sell setup.')
}

const auctions = await sandboxAuctions()
// Posting holds the offer at the floor to the seller's mandate in force before anything is signed.
const posted = await auctions.postAuction({
  offer: offerVersionId(offer),
  units: 3,
  floor: offer.unitPrice,
  openFor: 600n,
})
const { closesAt } = posted.notice.notice.message
console.log(
  `Posted auction ${posted.noticeHash} of 3 ${offer.item.name}, floor ${formatUsd(offer.unitPrice)}.`,
)
console.log(
  `Hand the digest to each buyer, whose agent bids with: bid ${posted.noticeHash} --price <dollars>`,
)
console.log(`Bidding closes at ${new Date(Number(closesAt) * 1000).toISOString()}.`)

// The first read after the close makes Avow's award. No call here picks a bid.
while (now() <= closesAt) await pause(5_000)
// Avow's clock says when bidding has closed, and it can run behind this machine's, so the outcome
// is read until Avow has awarded or ended the auction, for two minutes past the close at most.
const waitUntil = closesAt + 120n
let outcome = await auctions.outcome(posted.noticeHash)
while ((outcome.state === 'bidding' || outcome.state === 'awarding') && now() < waitUntil) {
  await pause(5_000)
  outcome = await auctions.outcome(posted.noticeHash)
}
if (outcome.state === 'bidding' || outcome.state === 'awarding') {
  console.log(
    `Avow still read the auction as ${outcome.state} two minutes after its close, so no award was read. Read it again with npx avow-sandbox auction ${posted.noticeHash}`,
  )
  process.exit(1)
}

if (outcome.state === 'awarded' && outcome.award && outcome.winner) {
  const { buyer, quantity, unitPrice } = outcome.award.message
  console.log(
    `The award went to ${buyer}, a sandbox business no check has verified, for ${quantity} units at ${formatUsd(unitPrice)} each, ${formatUsd(outcome.winner.total)} in all.`,
  )
  console.log(
    'The winner has ten minutes to order. Keep npx avow-sandbox listen running to accept it.',
  )
} else {
  console.log(`The auction ended ${outcome.state} with no award.`)
  process.exitCode = 1
}

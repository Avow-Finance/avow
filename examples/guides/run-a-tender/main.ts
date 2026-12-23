import { sandboxAuctions, sandboxTestSellers, stopLink } from '@avow-finance/sdk'
import { formatUsd } from '@avow-finance/spec'

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const now = () => BigInt(Math.floor(Date.now() / 1000))

// The test sellers bid only on this item, so the tender names it exactly.
const ITEM = 'Test H100 tender hour'
const sellers = await sandboxTestSellers()
const invited = sellers.listed ? sellers.sellers.map((s) => s.businessId) : []
if (invited.length === 0) throw new Error('This sandbox lists no test sellers to invite.')
// Each seller by the name the sandbox lists, which says it's a test business.
const names = new Map(sellers.listed ? sellers.sellers.map((s) => [s.businessId, s.name]) : [])
const named = (id: string) => names.get(id) ?? `${id}, a sandbox business no check has verified`

const auctions = await sandboxAuctions()
const posted = await auctions.postTender({
  item: ITEM,
  quantity: 192,
  deliverBy: now() + 24n * 3600n,
  suppliers: invited,
  openFor: 300n,
})
console.log(`Posted tender ${posted.noticeHash}, inviting ${invited.map(named).join(' and ')}.`)

// Bidding takes five minutes. The first read after the close makes Avow's award.
const { closesAt } = posted.notice.notice.message
console.log(`Bidding closes at ${new Date(Number(closesAt) * 1000).toISOString()}.`)
while (now() <= closesAt) await pause(5_000)
// Avow's clock says when bidding has closed, and it can run behind this machine's, so the outcome
// is read until Avow has awarded or ended the tender, for two minutes past the close at most.
const waitUntil = closesAt + 120n
let outcome = await auctions.outcome(posted.noticeHash)
while ((outcome.state === 'bidding' || outcome.state === 'awarding') && now() < waitUntil) {
  await pause(5_000)
  outcome = await auctions.outcome(posted.noticeHash)
}
if (outcome.state === 'bidding' || outcome.state === 'awarding') {
  console.log(
    `Avow still read the tender as ${outcome.state} two minutes after its close, so no award was read and nothing was ordered. Read it again with npx avow-sandbox tender ${posted.noticeHash}`,
  )
  process.exit(1)
}

if (outcome.state === 'awarded' && outcome.award && outcome.winner) {
  const { supplier, quantity } = outcome.award.message
  console.log(
    `The award went to ${named(supplier)}, ${quantity} units for ${formatUsd(outcome.winner.total)}.`,
  )
  // The award approves nothing. The order is held to the agent's own mandate before it's signed.
  const ordered = await auctions.orderAward(posted.noticeHash)
  console.log(
    `Ordered under the award as ${ordered.orderId}, which stands ${ordered.order.status}.`,
  )
  console.log(`Your person stops new commitments at ${stopLink(ordered.agentKey)}`)
  if (ordered.order.status !== 'accepted') process.exitCode = 1
} else {
  console.log(`The tender ended ${outcome.state} with no award to order under.`)
  process.exitCode = 1
}

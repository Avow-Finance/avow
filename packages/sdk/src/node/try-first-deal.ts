import {
  formatUsd,
  newPurchaseId,
  quotedText,
  type ServiceOfferVersion,
  serviceOfferQuote,
  shownText,
  type TestSeller,
} from '@avow-finance/spec'
import type { SandboxAgent } from '../sandbox/agent.js'
import type { SandboxServices, ServiceBuyStep } from '../sandbox/services.js'
import type { SandboxTestSellers } from '../sandbox/test-sellers.js'
import { askedLine } from './person-words.js'
import { orderedAgainSentence, orderSentence, outcomeSentence, unfinishedFor } from './services.js'
import { type TryEnd, untilPasses, type WaitDeps } from './try-ask.js'

/**
 * `avow-sandbox try first-deal`. The agent finds one of Avow's test sellers, labelled test
 * businesses the sandbox lists, orders one unit of its first offer, funds the reserve in its
 * business's lock and waits for the seller to accept, then hands over the link anyone can check the
 * commitment at. When its mandate doesn't name the seller, it asks its administrator to, and waits.
 */

export interface FirstDealDeps {
  sellers: () => Promise<SandboxTestSellers>
  agent: Pick<SandboxAgent, 'checkOrder' | 'askToRaise' | 'askToNameSupplier' | 'commitments'>
  services: Pick<SandboxServices, 'buy' | 'unfinished'>
  wait: WaitDeps
}

/** What the scenario orders and what it says before it orders or asks for anything. */
export function firstDealIntro(seller: TestSeller, offer: ServiceOfferVersion): string[] {
  const quote = serviceOfferQuote(offer, 1)
  return [
    `Your agent orders one unit of the item ${quotedText(offer.item.name)} from ${shownText(seller.name)}, ${seller.businessId}. It's a test business Avow runs in the sandbox, no check has verified it, and nothing it sells is delivered or billed.`,
    `The order's price is ${formatUsd(quote.total)}, which a test seller never bills. It reserves ${formatUsd(quote.reserve)} of test dollars in your business's own lock, which backs only the charges the offer names and comes back by the release date unless the seller reports one.`,
    `If your agent's mandate doesn't name ${seller.businessId}, your agent asks your administrator to name it, and you approve or decline in the console with your passkey. This scenario approves nothing. It runs on Tempo's Moderato testnet, and nothing moves real money.`,
  ]
}

/** The line a step of the order prints. */
export function buyStepLine(step: ServiceBuyStep): string {
  switch (step.step) {
    case 'ordered':
      return orderSentence(step.order)
    case 'ordered_again':
      return orderedAgainSentence(step)
    case 'quoted':
      return 'The seller quoted. Your agent checks the quote carries exactly the terms the offer builds before it funds anything.'
    case 'asked':
      return askedLine(step.asked)
    case 'reserved':
      return "Funded in your business's lock. Waiting for the seller to accept."
    case 'accepted':
      return 'The seller accepted on the lock.'
  }
}

/** Runs the scenario, as the module's comment sets out, saying each step through `log`. */
export async function runFirstDeal(d: FirstDealDeps): Promise<TryEnd> {
  const { log } = d.wait
  const found = await d.sellers()
  const seller = found.listed ? found.sellers.find((s) => s.offers.length > 0) : undefined
  const offer = seller?.offers[0]
  if (!seller || !offer) {
    return {
      ok: false,
      why: 'The sandbox lists no test sellers with an offer right now, so there is nothing to order. Try again later, or run npx avow-sandbox try deal-goes-wrong, which books with the demo GPU supplier.',
      reason: null,
    }
  }
  for (const line of firstDealIntro(seller, offer)) log(line)

  const passing = await untilPasses({
    check: () => d.agent.checkOrder({ offer, quantity: 1 }),
    agent: d.agent,
    supplier: seller.businessId,
    wait: d.wait,
  })
  if (!passing.passes) return { ok: false, why: passing.why, reason: passing.reason }

  // An order this folder sent for the same unit and didn't see through is picked up, so a run
  // stopped partway never leaves two orders of one purchase open.
  const left = await unfinishedFor(d.services, offer, 1)
  log(
    left
      ? `The order passes your agent's check. Picking up order ${left.orderId}, sent before this agent stopped.`
      : `The order passes your agent's check. Ordering from ${shownText(seller.name)}.`,
  )
  const outcome = await d.services.buy({
    ...(left ? { resume: left.orderId } : { offer, quantity: 1, newPurchase: newPurchaseId() }),
    onStep: (step) => log(buyStepLine(step)),
  })
  if (!outcome.ok) return { ok: false, why: outcomeSentence(outcome), reason: null }
  const made = (await d.agent.commitments()).find(
    (c) => c.reference.commitmentId.toLowerCase() === outcome.order.commitmentId.toLowerCase(),
  )
  log(outcomeSentence(outcome))
  if (made) {
    log('Anyone can check it against the chain, without asking Avow, at')
    log(`  ${made.link}`)
    log(`npx avow-sandbox verify '${made.link}' runs the same check from a terminal.`)
  } else {
    log(
      `It's commitment ${outcome.order.commitmentId}, and the commitments tool lists it with its link.`,
    )
  }
  return { ok: true }
}

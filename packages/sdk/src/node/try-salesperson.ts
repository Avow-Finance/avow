import { offerItemKey, SERVICE_CATEGORY, type ServiceOfferVersion } from '@avow-finance/spec'
import { SellerMandateRefusal, type SellerStanding } from '../sandbox/seller-mandate.js'
import type { Published, SandboxServices, ServiceOfferDraft } from '../sandbox/services.js'
import { type GuidedDeps, guidedUntilSigned } from './guided-setup.js'
import { offerSentences, readOfferInput } from './services.js'
import type { TryEnd } from './try-ask.js'

/**
 * `avow-sandbox try salesperson`. The agent publishes a one-dollar sample offer from this folder,
 * runs guided setup for a seller's mandate, where the developer answers each question and the
 * business's administrator signs in the console, then listens and quotes and accepts each order
 * within the mandate. Nothing here orders from it. It says how to order from a second agent, and
 * an order only comes when someone sends one.
 */

/** The sample offer, a test item like the test sellers' ping that delivers nothing. */
export const SAMPLE_OFFER = (() => {
  const draft = readOfferInput({
    name: 'Try-out ping',
    summary:
      'A one-dollar test order from a test business. Nothing is delivered and nothing is billed.',
    evidence: 'None. This is a test item and nothing is delivered.',
    price: 1,
    late_cancellation_percent: 0,
    no_show_percent: 100,
    lead_hours: 0.25,
    free_cancel_hours: 0.25,
    per_day: 20,
  })
  if ('error' in draft) throw new Error(draft.error)
  return draft
})()

export interface SalespersonDeps {
  services: Pick<SandboxServices, 'businessId' | 'sells' | 'awaitSellRequest'> &
    GuidedDeps['services'] & {
      /** Publishing a service, which is all the scenario publishes. */
      publish: (draft: ServiceOfferDraft) => Promise<Published<ServiceOfferVersion>>
    }
  /** Writes the offer to the file a buyer's agent orders from, and answers with where it went. */
  writeOffer: (version: ServiceOfferVersion) => string
  /** Asks one of guided setup's questions on a terminal, or null where nobody can type. */
  ask: GuidedDeps['ask']
  log: (line: string) => void
  now: () => bigint
  /** Runs the listener until it's stopped. */
  listen: () => Promise<void>
}

/** What the scenario does and what it says before it publishes or asks for anything. */
export function salespersonIntro(
  businessId: string,
  draft: ServiceOfferDraft,
  standing: SellerStanding['state'],
): string[] {
  const person =
    'If the mandate says a person decides each sale, every sale also comes to your administrator, one at a time, to approve in the console, and this scenario approves none of them.'
  const setup: Record<SellerStanding['state'], string[]> = {
    missing: [
      "Then guided setup asks you its limits, among them who decides each sale, and your agent asks your administrator to sign a seller's mandate with exactly those. You approve or decline it in the console with your passkey, and this scenario approves nothing.",
      person,
    ],
    in_force: [
      "A seller's mandate is in force for your agent already, so guided setup asks nothing, and the offer has to fit that mandate to be published. This scenario approves nothing.",
      person,
    ],
    off: [
      "This deployment holds no seller's mandates, so guided setup asks nothing and nobody is asked to approve anything. Your agent's signing key is its only limit, and only your own agent holds it to the offer.",
    ],
  }
  const listens =
    standing === 'off'
      ? 'Your agent then listens and quotes and accepts each order for the offer'
      : 'Once the mandate is in force, your agent listens and quotes and accepts each order within it'
  return [
    `Your agent publishes a sample offer from ${businessId}, a sandbox business that sells for test dollars and that no check has verified. It sells one item.`,
    ...offerSentences({ ...draft, supplier: businessId }).map((line) => `  ${line}`),
    ...setup[standing],
    `Selling reserves none of your business's test dollars, since each buyer's reserve sits in the buyer's own lock. ${listens}, until you stop it with Ctrl+C. It runs on Tempo's Moderato testnet, and nothing moves real money.`,
  ]
}

/** How to send this agent an order from a second agent, since nothing here orders by itself. */
export function orderFromAnotherLines(businessId: string, file: string): string[] {
  return [
    'Nothing orders from your agent by itself. To see it take an order, order from a second agent in another folder, connected to a second business that the link lets you set up:',
    '  npx avow-sandbox connect --name "Buyer agent"',
    `  npx avow-sandbox order --offer ${file} --quantity 1`,
    `The second agent's mandate has to name ${businessId} as a supplier. From an MCP client, hand the offer in that file to the second agent's order tool, and it asks for that with request_change when its check refuses.`,
  ]
}

/** Runs the scenario, as the module's comment sets out, saying each step through `log`. */
export async function runSalesperson(d: SalespersonDeps): Promise<TryEnd> {
  const { services, log } = d
  if (!services.sells) {
    return {
      ok: false,
      why: 'The agent in this folder holds no signing key, so it can quote and accept nothing. Connect it to sell with npx avow-sandbox connect --sell, then run this again.',
      reason: null,
    }
  }
  // Guided setup builds a seller's mandate around the one offer a folder publishes, so a folder
  // that publishes another and holds no mandate yet would publish the sample and then stop.
  const sample = offerItemKey({ ...SAMPLE_OFFER, supplier: services.businessId })
  const [others, standing] = await Promise.all([
    services.published().then((all) => all.filter((v) => offerItemKey(v) !== sample)),
    services.sellerStanding(),
  ])
  if (others.length > 0 && standing.state === 'missing') {
    return {
      ok: false,
      why: `This folder already publishes ${others.length === 1 ? 'an offer' : `${others.length} offers`} and holds no seller's mandate, and guided setup builds one around a single offer. Nothing was published. Run this in a new folder connected with npx avow-sandbox connect --sell, or ask for a mandate for what this folder sells with npx avow-sandbox ask-to-sell.`,
      reason: null,
    }
  }
  for (const line of salespersonIntro(services.businessId, SAMPLE_OFFER, standing.state)) {
    log(line)
  }
  let published: Awaited<ReturnType<typeof services.publish>>
  try {
    published = await services.publish(SAMPLE_OFFER)
  } catch (error) {
    if (!(error instanceof SellerMandateRefusal)) throw error
    return {
      ok: false,
      why: `Not published. ${error.message} Ask for other limits with npx avow-sandbox ask-to-sell, or publish an offer that fits with npx avow-sandbox sell setup.`,
      reason: null,
    }
  }
  const file = d.writeOffer(published.version)
  log(`Published offer ${published.id}, kept in this folder and written to ${file}.`)

  const signed = await guidedUntilSigned({
    services,
    category: SERVICE_CATEGORY,
    input: {},
    ask: d.ask,
    log,
    now: d.now,
    byName: true,
  })
  if (!signed) {
    return {
      ok: false,
      why: "No seller's mandate is in force for your agent, so it sells nothing yet. Run this again once your administrator has signed one.",
      reason: null,
    }
  }
  for (const line of orderFromAnotherLines(services.businessId, file)) log(line)
  await d.listen()
  return { ok: true }
}

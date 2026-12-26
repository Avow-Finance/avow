import {
  formatUsd,
  isJobOfferVersion,
  type OfferVersion,
  quotedText,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
import { floorOf } from '../sandbox/seller-bargain.js'
import type { SandboxServices } from '../sandbox/services.js'
import { amount, MOST } from './services.js'

/**
 * Setting the price a selling agent accepts in a bargain, which guided setup and `listen` both take.
 * It's optional. Left out, the agent picks a price of its own between the lowest and the listed one.
 */

/** What the setting does, wherever a person is asked for it. */
export const ACCEPT_AT_DOES =
  "The price a unit your agent accepts when a buyer bargains, above your lowest and at most your listed one. It takes that much or more and never goes under it. This is optional. Left out, a price you set before stays, and with none your agent picks its own between the two. No buyer is told it's your limit, though one that bargains to the end meets it as your agent's last counter-offer"

/** The word that goes back to the agent's own pick. */
export const NO_ACCEPT_AT = 'none'

/** An accept-at price as typed: micros, null for `none`, or why it doesn't read. */
export function readAcceptAt(v: unknown): { value: bigint | null } | { error: string } {
  const typed = typeof v === 'string' ? v.trim() : v
  if (typed === NO_ACCEPT_AT) return { value: null }
  const n = amount(
    typeof typed === 'string' && /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : typed,
    MOST.dollars,
    0.000001,
    null,
  )
  return n === null || n === 0
    ? { error: 'Give the accept-at price in dollars a unit, such as 1.80, or none.' }
    : { value: BigInt(Math.round(n * 1_000_000)) }
}

/** Why a price is outside the lowest and the listed one, or null when it's between them. */
export function acceptAtProblem(
  price: bigint,
  floor: bigint | null,
  listed: bigint,
): string | null {
  if (price > listed) {
    return `The accept-at price can't be over your listed ${formatUsd(listed)}.`
  }
  // At the lowest price itself, the agent's last counter-offer would show a buyer the lowest price.
  return floor !== null && price <= floor
    ? 'The accept-at price has to be above the lowest price you gave your agent, since a buyer that bargains to the end sees it.'
    : null
}

/**
 * What a person hears once it's set, or once the agent goes back to its own pick. It never repeats
 * the price, since a listener's output often goes to a log.
 */
export const acceptAtSaid = (item: string, set: boolean): string =>
  set
    ? `The accept-at price for ${quotedText(item)} is set. It stays in this agent's own folder and goes to no buyer.`
    : `Your agent picks its own accept-at price for ${quotedText(item)}, between your lowest and your listed one.`

/** What setting it adds before a mandate that lets the agent bargain is in force. */
const ONCE_SIGNED =
  "It counts once your administrator signs a seller's mandate that lets the agent bargain over the price, and only while it's above that mandate's lowest price."

export const opensPrice = (v: OfferVersion): v is ServiceOfferVersion =>
  !isJobOfferVersion(v) && v.negotiation?.open.includes('unitPrice') === true

/**
 * Sets the accept-at price of the one offer this folder opens the price of, or says why nothing was
 * set. It has to be above the lowest price in the seller's mandate in force and at most the listed
 * one. `asking` says the agent is also asking to bargain over the price, so a mandate that keeps it
 * fixed now doesn't refuse it.
 */
export async function setAcceptAt(
  services: Pick<SandboxServices, 'published' | 'sellerStanding' | 'setAcceptAt'>,
  given: unknown,
  o: { asking?: boolean } = {},
): Promise<{ said: string } | { stop: string }> {
  const read = readAcceptAt(given)
  if ('error' in read) return { stop: read.error }
  const [offer, ...others] = (await services.published()).filter(opensPrice)
  if (!offer) {
    return {
      stop: 'No offer this folder publishes opens its price to bargaining, so there is no accept-at price to set.',
    }
  }
  if (others.length > 0) {
    return {
      stop: 'This folder publishes more than one offer that opens its price, and an accept-at price is for one. Set each from code, with setAcceptAt on sandboxServices.',
    }
  }
  const said = acceptAtSaid(offer.item.name, read.value !== null)
  if (read.value === null) {
    await services.setAcceptAt(offer.item.name, null)
    return { said }
  }
  const standing = await services.sellerStanding()
  if (standing.state === 'off') {
    return {
      stop: "This deployment holds no seller's mandates, so your agent sells only at the listed price and no accept-at price was set.",
    }
  }
  const mandate = standing.state === 'in_force' ? standing.chain.current.signed.message : null
  const moves = mandate?.negotiable.includes('unitPrice') === true
  if (mandate && !moves && !o.asking) {
    return { stop: "Your seller's mandate keeps the price fixed, so no accept-at price was set." }
  }
  const floor = mandate
    ? floorOf(offer, { ...mandate, negotiable: [...mandate.negotiable, 'unitPrice'] })
    : null
  const problem = acceptAtProblem(read.value, floor, offer.unitPrice)
  if (problem) return { stop: `${problem} Nothing was set.` }
  await services.setAcceptAt(offer.item.name, read.value)
  return { said: moves ? said : `${said} ${ONCE_SIGNED}` }
}

/**
 * What a seller's person has to hear of the prices they set that their agent isn't using as set:
 * one a newer mandate's lowest price reached, one over a lowered listing, and one for an item no
 * offer opens any more. Null when there's nothing to say. It never repeats a price.
 */
export async function acceptAtNotice(
  services: Pick<SandboxServices, 'published' | 'sellerStanding' | 'keptAcceptAts'>,
): Promise<string | null> {
  const kept = await services.keptAcceptAts()
  if (kept.length === 0) return null
  const offers = (await services.published()).filter(opensPrice)
  const standing = await services.sellerStanding()
  const mandate = standing.state === 'in_force' ? standing.chain.current.signed.message : null
  const said = kept.flatMap(({ item, acceptAt }) => {
    const name = quotedText(item)
    const offer = offers.find((v) => v.item.name === item)
    if (!offer) {
      return [
        `The accept-at price you set for ${name} isn't used, since no offer published here under that name opens its price. Set it again for the offer you sell now.`,
      ]
    }
    if (!mandate?.negotiable.includes('unitPrice')) return []
    if (acceptAt <= floorOf(offer, mandate)) {
      return [
        `The accept-at price you set for ${name} isn't used, since your seller's mandate's lowest price is no longer under it. Your agent picks its own above that, so no buyer sees your lowest price. Set it again to choose it.`,
      ]
    }
    return acceptAt > offer.unitPrice
      ? [
          `The accept-at price you set for ${name} is over what the offer lists now, so your agent sells at the listed price alone. Set it again to let it bargain.`,
        ]
      : []
  })
  return said.length === 0 ? null : said.join(' ')
}

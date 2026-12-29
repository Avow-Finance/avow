import { isJobOfferVersion, OFFER_QUERY_MAX, toWire } from '@avow-finance/spec'
import type { OfferSearchInput, OfferSearchOutcome } from '../sandbox/offer-search.js'
import { JOB_FOUND, MOST_BUDGET } from './offer-search.js'

/**
 * How `check`, `order` and `negotiate` take an offer by the id `search_offers` prints, for a client
 * that shows its model an answer's text alone. The id is the digest of the whole version, its
 * seller included, so it stands for exactly one offer. The server reads that offer from Avow again
 * and hands the tool the version whole, so the model retypes no terms and the tool runs every check
 * it runs on an offer handed over whole.
 */

/** The tools that take an offer by its id. */
export const OFFER_ID_TOOLS = ['check', 'order', 'negotiate'] as const

/** The input that names an offer by its id, as each of those tools lists it. */
export const OFFER_ID_PROPERTY = {
  offer_id: {
    type: 'string',
    description:
      "The offer's id, copied exactly as search_offers gave it, instead of offer. This server reads the offer from Avow again and refuses one Avow no longer lists",
  },
} as const

/** What a search's answer says of the ids it prints, naming the tools this server has for them. */
export function howToUseIds(has: (tool: string) => boolean): string | null {
  const tools = OFFER_ID_TOOLS.filter(has)
  if (tools.length === 0) return null
  const named =
    tools.length === 1 ? tools[0] : `${tools.slice(0, -1).join(', ')} or ${tools.at(-1)}`
  return `Each offer here has its id, the value beginning 0x. To act on a service, give ${named} that id as offer_id, and never retype the offer's terms.`
}

/** What a search's structured amounts count, since a move's `unit_price` is in dollars. */
export const AMOUNTS_IN = 'micros, each a millionth of a dollar, so 2000000 is $2'

const NOT_AN_ID =
  "offer_id is an offer's id as search_offers gave it, 0x and 64 characters from 0 to 9 and a to f. Nothing was sent."

const NOT_LISTED =
  "Avow lists no offer under that id for your business now. The seller may have replaced or withdrawn it, or the id was miscopied. Call search_offers again and use an id from its answer. An offer a seller's agent gave you goes in whole, as offer. Nothing was sent."

const TOO_MANY =
  "That offer isn't among the first ones Avow answered with, and it lists more. Call search_offers with words from the offer's name, then give the id again. Nothing was sent."

/**
 * A tool's inputs with the offer its `offer_id` names in place as `offer`, or as they came when they
 * name none. An `order` id carries on what was already sent, so nothing is looked up beside one.
 * The search parses Avow's answer with the spec, which refuses an offer whose id isn't the digest of
 * the version beside it, so what's found is the seller and terms the id stands for. It lists the
 * offers the mandate refuses too, so the tool's own check says why.
 *
 * `nameOf` gives the item's name where this server has shown the offer, which narrows the search.
 */
export async function withOfferById(
  args: Record<string, unknown>,
  search: (input: OfferSearchInput) => Promise<OfferSearchOutcome>,
  nameOf: (id: string) => string | undefined,
): Promise<Record<string, unknown>> {
  const { offer_id: given, ...rest } = args
  if (given === undefined) return args
  if (typeof rest.order === 'string' && rest.order.trim() !== '') return rest
  if (rest.offer !== undefined) {
    throw new RangeError('Give offer_id or offer, and not both. Nothing was sent.')
  }
  const id = typeof given === 'string' ? given.trim().toLowerCase() : ''
  if (!/^0x[0-9a-f]{64}$/.test(id)) throw new RangeError(NOT_AN_ID)
  const name = nameOf(id)
  const outcome = await search({
    query: name !== undefined && name.length <= OFFER_QUERY_MAX ? name : null,
    budget: MOST_BUDGET,
    needingApproval: true,
  })
  if (!outcome.ok) throw new RangeError(`${outcome.notice} Nothing was sent.`)
  const { eligible, needingApproval } = outcome.result
  const found = [...eligible.offers, ...needingApproval.offers].find((m) => m.id === id)
  if (!found) throw new RangeError(eligible.more || needingApproval.more ? TOO_MANY : NOT_LISTED)
  if (isJobOfferVersion(found.version)) throw new RangeError(`${JOB_FOUND} Nothing was sent.`)
  return { ...rest, offer: toWire(found.version) }
}

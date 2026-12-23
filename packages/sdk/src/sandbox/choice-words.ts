import { formatUsd } from '@avow-finance/spec'
import { testBusinessAloud } from './test-business-name.js'
import type { Want, WantCandidate, WantChoice } from './want.js'
import { pickedSentence } from './want-pick.js'

/**
 * The words that say why the agent chose a seller, written from the choice it made at the moment
 * it orders and said to the person, so an answer weeks later repeats what was true then.
 */

/** Words written for the agent about its person, said to that person. */
export const toPerson = (words: string): string => words.replaceAll('your person', 'you')

/** A seller by a name Avow gives, since the words are kept and said long after the offer is gone. */
const sellerSaid = (c: WantCandidate) =>
  c.testBusiness ? testBusinessAloud(c.supplier.name) : `sandbox business ${c.version.supplier}`

/** Why a want with authority chose the seller it orders from or bargains with. */
export function wantChosenWords(
  choice: Extract<WantChoice, { kind: 'book' | 'bargain' }>,
  want: Pick<Want, 'maxTotal'>,
): string {
  const { picked, passedOver } = choice
  const refused = passedOver.length
  return [
    picked
      ? toPerson(
          pickedSentence(
            picked.pick,
            picked.by,
            picked.behind.map((c) => `${sellerSaid(c)} at ${formatUsd(c.quote.total)} listed`),
          ),
        )
      : 'This agent took the best offer its limits allowed, by lowest total price and then earliest delivery.',
    ...(refused === 0
      ? []
      : [
          `Its limits refused ${refused === 1 ? '1 offer' : `${refused} offers`} ranked above this one.`,
        ]),
    ...(choice.kind === 'bargain'
      ? [
          `The listed price was over your ${formatUsd(want.maxTotal)} budget and open to bargaining, so it bargained within the budget.`,
        ]
      : []),
  ].join(' ')
}

/** Why a setup's booking has the seller it has, from what the folder kept when it proposed it. */
export function setupChosenWords(offered: number, passedOver: string | undefined): string {
  if (offered > 1) {
    return `It was picked on the setup page from the ${offered} bookings this agent offered there.`
  }
  return [
    ...(passedOver === undefined ? [] : [toPerson(passedOver)]),
    'The setup page approved this one booking.',
  ].join(' ')
}

/** Why an order under an award has the seller it has, as the tender's buyer or a winning bidder. */
export const awardChosenWords = (won: 'tender' | 'auction'): string =>
  won === 'tender'
    ? "Avow awarded this seller the tender this agent posted, by price among the bids both sides' limits allowed."
    : "This agent's bid won this seller's auction, by price among the bids both sides' limits allowed."

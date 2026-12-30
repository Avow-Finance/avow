import type { HeldMoney, NothingHeld } from '../sandbox/held-money.js'

/**
 * How answers say what a commitment holds. Each takes what `moneyReader` found, so none can say it
 * on another's word, and `held-words.test.ts` fails on a sentence written anywhere else.
 */

/** One sentence on the money of a commitment that ended, or that somebody turned down. */
export function heldSentence(h: HeldMoney): string {
  switch (h.at) {
    case 'nothing':
      return 'Nothing was reserved.'
    case 'may_land':
      return "Nothing is on your lock yet, and a reserve for it may still land there. Ask again in three minutes, and don't say whether money is held until then."
    case 'unread':
      return "Your lock couldn't be read, so whether money is reserved isn't known. Ask again in a minute."
    case 'on_lock':
      return h.state === 'released'
        ? 'Your lock held a reserve for it and has given it back.'
        : 'Your lock holds a reserve for it all the same, so money is held. Call commitments to hear where it stands.'
  }
}

/**
 * How something ended, with what its commitment holds: `The order lapsed, and nothing was reserved.`
 * where the reader found nothing, and otherwise the ending and then where the money is.
 */
export const endedWords = (
  ending: string,
  money: HeldMoney,
  join: ', and ' | ', so ' = ', and ',
): string =>
  money.at === 'nothing'
    ? `${ending}${join}${nothingReserved(money)}.`
    : `${ending}. ${heldSentence(money)}`

const nothingReserved = (_: NothingHeld): string => 'nothing was reserved'

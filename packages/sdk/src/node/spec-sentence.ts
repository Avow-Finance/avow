import { type OfferSpec, offerSpecFields, quotedText } from '@avow-finance/spec'

/**
 * An offer's spec in a sentence, keys in order and each value in quotes after its key by the
 * spec's `quotedText`, since the values are what the supplier wrote. An offer's own card and a
 * search's line both say it this way, so a buyer reads the spec it would be matched on.
 */
export function specSentence(spec: OfferSpec): string {
  const entries = Object.entries(offerSpecFields(spec)).map(([k, v]) => `${k} ${quotedText(v)}`)
  return `Its spec is ${entries.join(', ')}, matched exactly, key by key.`
}

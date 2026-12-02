import { formatPeriod, formatUsd, quotedText, type SetupTerms } from '@avow-finance/spec'
import type { ChangeRow } from './requests.js'
import { sellerMandateWords } from './seller-mandate-words.js'

/** When a mandate ends, or the bare second for a time no calendar reads. */
function endWords(expiry: bigint): string {
  const at = new Date(Number(expiry) * 1000)
  return Number.isNaN(at.getTime()) ? `Second ${expiry}` : at.toISOString()
}

/**
 * What a setup proposes, in words any card or page can show. The business's name and the reasons
 * are the agent's own words, so each shows in quotes under a label of the card's, and a reason
 * sits on its own row after the limit it's for, so no reason reads as a limit. The limits are the
 * ones the agent proposed, and the ones that land are the ones the person approves.
 */
export function setupWords(t: SetupTerms): ChangeRow[] {
  const rows: ChangeRow[] = [
    { label: "Business's name", value: quotedText(t.business.legalName) },
    { label: 'Country', value: t.business.country },
    { label: "Agent's name", value: quotedText(t.label) },
  ]
  const why = (reason: string | undefined): ChangeRow[] =>
    reason === undefined ? [] : [{ label: "The agent's reason", value: quotedText(reason) }]
  const b = t.buyer
  const r = t.reasons.buyer
  if (b && r) {
    rows.push(
      { label: 'Suppliers it may buy from', value: b.suppliers.join(', ') },
      ...why(r.suppliers),
      { label: 'Most per commitment', value: formatUsd(b.capPerCommitment) },
      ...why(r.capPerCommitment),
      { label: 'Most reserved at once', value: formatUsd(b.capOpenReserves) },
      ...why(r.capOpenReserves),
    )
    if (b.pricePeriodLimit) {
      rows.push(
        {
          label: 'Most committed in any period',
          value: `${formatUsd(b.pricePeriodLimit.amount)} in any ${formatPeriod(b.pricePeriodLimit.period)}, held by the SDK and Avow`,
        },
        ...why(r.pricePeriodLimit),
      )
    }
    rows.push({ label: "Buyer's mandate ends", value: endWords(b.expiry) }, ...why(r.expiry))
  }
  const s = t.seller
  if (s) {
    rows.push(...sellerMandateWords(s), ...why(t.reasons.seller?.terms))
  }
  return rows
}

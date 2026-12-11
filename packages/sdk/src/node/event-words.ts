import {
  type BlockEvent,
  type ChargeKind,
  formatUsd,
  type LockParty,
  type ReleaseCause,
  type SentAmount,
} from '@avow-finance/spec'

/**
 * What one event the lock logged says, in a sentence a person reads: who did what, how much, and
 * what happens next unless someone acts. Amounts are the lock's base units, which for the lock's
 * test dollars are micros. Every word comes from a fixed list, since an event carries no text a
 * party wrote. A contest is how a business disagrees with a charge, and nothing here says more.
 */

const KIND: { readonly [K in ChargeKind]: string } = {
  lateCancellation: 'late-cancellation',
  noShow: 'no-show',
}

const RELEASED_BY: { readonly [C in ReleaseCause]: string } = {
  returned_by_avow: ', since Avow returned it',
  cancelled_in_time: ', since your business cancelled before free cancellation ended',
  supplier_consent: ", with the seller's consent",
  not_accepted: ', since the seller never accepted',
  reached_release_date: ' at its release date, with nothing charged',
}

const PARTY: { readonly [P in LockParty]: string } = {
  business: 'your business',
  supplier: 'the seller',
}

const sentWords = (s: SentAmount) =>
  s.state === 'paid' ? `sent ${formatUsd(s.amount)}` : `recorded ${formatUsd(s.amount)} as owed`
const backWords = (s: SentAmount | null) =>
  s ? `, and the lock ${sentWords(s)} back to your business` : ''
const iso = (unix: bigint) => new Date(Number(unix) * 1000).toISOString()

/** The sentence for one event the lock logged. */
export function eventSentence(e: BlockEvent): string {
  switch (e.code) {
    case 'reserve.locked':
      return `The lock took a ${formatUsd(e.reserve)} reserve from your business's account.`
    case 'reserve.accepted':
      return 'The seller accepted on the lock, so the commitment exists.'
    case 'charge.reported':
      return `The seller reported a ${e.kind ? KIND[e.kind] : 'kind of'} charge of ${formatUsd(e.amount)}. Nothing has moved. ${
        e.contested
          ? "Your business's earlier contest stands, so it waits for a ruling from the start."
          : `Avow answers by ${iso(e.answerBy)}, and your business can contest it before then.`
      }`
    case 'charge.withdrawn':
      return 'The seller withdrew its report before Avow answered it.'
    case 'charge.confirmed':
      return `Avow confirmed the ${formatUsd(e.amount)} charge${backWords(e.returned)}. It pays the seller when the contest window closes unless your business contests it first, and a charge your business already contested waits for a ruling instead.`
    case 'charge.referred':
      return `Avow sent the report to a ruling${backWords(e.returned)}. Nothing pays the seller until someone rules.`
    case 'charge.unanswered':
      return `Avow didn't answer the report by its deadline, so it waits for a ruling${backWords(e.returned)}.`
    case 'charge.paused':
      return 'Avow paused the confirmed charge, so it waits for a ruling.'
    case 'charge.contested':
      return `Your business contested the charge, so it waits for a ruling${backWords(e.returned)}. If nobody rules within 90 days, the lock settles it by the terms' day-90 default.`
    case 'charge.evidence_filed':
      return `${e.filer === 'business' ? 'Your business' : 'The seller'} filed evidence number ${e.number} for the ruling.`
    case 'charge.ruled':
      return `A ruling gives the seller ${formatUsd(e.toSupplier)}. Nothing has moved yet, and the lock pays it once the ruling's delay has passed.`
    case 'charge.charged':
      return `The contest window closed with no contest, so the lock ${sentWords(e.amount)} to the seller for the charge.`
    case 'charge.resolved':
      return `The lock settled the paused charge ${e.byRuling ? 'by its ruling' : 'by the day-90 default'}${e.toSupplier ? `, and ${sentWords(e.toSupplier)} to the seller` : ''}${backWords(e.toBusiness)}.`
    case 'reserve.released':
      return `The lock ${sentWords(e.returned)} back to your business${RELEASED_BY[e.cause]}.`
    case 'reserve.owed_paid':
      return `The lock paid ${formatUsd(e.amount)} it had recorded as owed to ${PARTY[e.party]}.`
    default:
      return `The lock logged ${(e as { code: string }).code}.`
  }
}

import { formatUsd, quotedText, type ThreadOrder } from '@avow-finance/spec'
import { threadAgreement } from '../sandbox/thread-agreement.js'
import { momentWords } from '../sandbox/time-words.js'
import type { Want, WantChoice, WantReceipt } from '../sandbox/want.js'
import { termsReceipt } from '../sandbox/want.js'
import { bargainSentences, bargainSteps, type WantBargainOutcome } from '../sandbox/want-bargain.js'
import { type Acceptance, type BookedHead, bookedHeadLines } from './booked-report.js'
import { STRANGERS_WORDS } from './offer-search.js'
import { threadReceipt } from './services.js'
import { HISTORY_STAYS, stands, threadOutcomeSentence } from './thread-tools.js'
import { bookedFacts, cancelAndDisputeWords, fundedHead, sellerWords } from './want.js'

/**
 * What a want says when its best fit listed over the budget and the agent bargained for it: the
 * moves in plain words, read from the thread's signed moves, then the reserve once it landed. A test
 * seller is named by the name the sandbox lists, with its test business label, and any other seller
 * as `sellerWords` names it.
 */

type Bargain = Extract<WantChoice, { kind: 'bargain' }>

const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`

/** The seller as the moves name it. */
const sellerAloud = (choice: Bargain) =>
  choice.candidate.testBusiness ? choice.candidate.supplier.name : sellerWords(choice.candidate)

/** What the agent says before it bargains, with the seller's ask and where it opens. */
export function bargainStartWords(choice: Bargain, want: Want): string {
  const { candidate, opening } = choice
  return `${sellerAloud(choice)} asks ${formatUsd(candidate.quote.total)} for ${units(want.quantity)} of ${quotedText(candidate.version.item.name)}, over your ${formatUsd(want.maxTotal)} budget, and opens its price to bargaining. Your agent bargains within the budget, opening at ${formatUsd(opening * BigInt(want.quantity))}, and reserves nothing until both sides agree and the agreed terms pass your mandate again.`
}

/** The thread's moves so far in plain words, starting from the seller's ask. */
export function bargainMoveWords(choice: Bargain, order: ThreadOrder, want: Want): string[] {
  return bargainSentences({
    seller: sellerAloud(choice),
    listedTotal: choice.candidate.quote.total,
    budget: want.maxTotal,
    steps: bargainSteps(order.thread),
  })
}

/** The receipt for a bargain whose agreed terms are funded, or null while they aren't. */
export function bargainReceipt(order: ThreadOrder, now: bigint): WantReceipt | null {
  if (order.status !== 'reserved' && order.status !== 'accepted') return null
  const agreed = threadAgreement(order.thread, now)
  return agreed ? termsReceipt(agreed.quote.terms) : null
}

/**
 * The opening of a bargained want's report once the agreed terms are funded, or null before then,
 * the same lines a fixed-price booking opens with. Its receipt is `threadReceipt`, which carries
 * the agreed subject alone, so the thread, the price and the terms' salt stay out of it.
 */
export function bargainBookedHead(
  choice: Bargain,
  order: ThreadOrder,
  now: bigint,
  offsetMinutes?: number,
): BookedHead | null {
  const r = bargainReceipt(order, now)
  const receipt = threadReceipt(order)
  if (!r || !receipt) return null
  const acceptance = bargainAcceptance(order, now)
  return fundedHead(choice, { reserved: r.reserve, receipt, acceptance }, offsetMinutes)
}

/**
 * Where the seller stands on a funded bargain at `now`. Past the reserve's acceptance deadline with
 * no acceptance on the lock, the seller missed it and the reserve goes back, as `awaitAccepted`
 * judges it.
 */
function bargainAcceptance(order: ThreadOrder, now: bigint): Acceptance {
  if (order.status === 'accepted') return 'accepted'
  return order.status === 'reserved' && now > order.reserve.acceptBy ? 'missed' : 'awaited'
}

/**
 * What a bargained want came to, as the MCP server and the command say it. Once the agreed terms
 * are funded it opens as a fixed-price booking does, with where it stands, the receipt, the way to
 * stop and the mandate's limits, then the moves, which stay with the agent's own person. Before
 * then it says the moves and how the thread ended.
 */
export function bargainedLines(
  choice: Bargain,
  outcome: WantBargainOutcome,
  want: Want,
  now: bigint,
): string[] {
  const { order } = outcome
  const moves = bargainMoveWords(choice, order, want)
  const r = bargainReceipt(order, now)
  const head = bargainBookedHead(choice, order, now, want.offsetMinutes)
  if (!r || !head) return [...moves, threadOutcomeSentence(outcome), STRANGERS_WORDS]
  const at = (unix: bigint) => momentWords(unix, want.offsetMinutes)
  return [
    ...bookedHeadLines(head),
    ...moves,
    HISTORY_STAYS,
    `The seller is ${sellerWords(choice.candidate)}. Bought ${units(r.quantity)} of ${quotedText(r.item)} for ${formatUsd(r.price)}, ${formatUsd(r.unitPrice)} a unit, the price both agents agreed. The price is paid outside the lock, by the route the offer names, and the reserve backs only the charges below.`,
    head.acceptance === 'accepted'
      ? 'The seller accepted on the lock, so the commitment stands.'
      : head.acceptance === 'missed'
        ? `The seller had until ${at(r.acceptBy)} to accept on the lock and didn't, so the reserve goes back to your business.`
        : `The seller has until ${at(r.acceptBy)} to accept on the lock, and the reserve comes back if it doesn't.`,
    ...cancelAndDisputeWords(r, want.offsetMinutes),
    STRANGERS_WORDS,
  ]
}

/** Where a bargain stands while it runs, the moves first. */
export function bargainingLines(choice: Bargain, order: ThreadOrder, want: Want): string[] {
  return [...bargainMoveWords(choice, order, want), stands(order)]
}

/** The facts a bargained want's answer carries as JSON, the same as its text says. */
export function bargainFacts(
  choice: Bargain,
  order: ThreadOrder | null,
  want: Want,
  now: bigint,
): Record<string, unknown> {
  const dollars = (micros: bigint) => Number(micros) / 1_000_000
  const r = order ? bargainReceipt(order, now) : null
  const steps = order ? bargainSteps(order.thread) : []
  return {
    status: r ? 'booked' : order ? 'bargaining' : 'bargain',
    chosen: {
      offer: choice.candidate.id,
      item: choice.candidate.version.item.name,
      supplier: choice.candidate.version.supplier,
      supplierName: choice.candidate.supplier.name,
      testBusiness: choice.candidate.testBusiness,
      asked: dollars(choice.candidate.quote.total),
      budget: dollars(want.maxTotal),
    },
    moves: steps.map((s) => ({
      side: s.side,
      kind: s.kind,
      total: s.total === null ? null : dollars(s.total),
    })),
    order: order?.orderId ?? null,
    orderStatus: order?.status ?? null,
    price: r && dollars(r.price),
    ...bookedFacts(order && bargainBookedHead(choice, order, now)),
    reserved: r && dollars(r.reserve),
  }
}

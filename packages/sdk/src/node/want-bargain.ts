import { formatUsd, quotedText, shownText, type ThreadOrder } from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import { threadAgreement } from '../sandbox/thread-agreement.js'
import type { Want, WantChoice, WantReceipt } from '../sandbox/want.js'
import { termsReceipt } from '../sandbox/want.js'
import { bargainSentences, bargainSteps, type WantBargainOutcome } from '../sandbox/want-bargain.js'
import { bookedChat } from './booked-chat.js'
import { acceptanceAt, type BookedHead, bookedHeadLines } from './booked-report.js'
import { STRANGERS_WORDS } from './offer-search.js'
import type { Telling } from './person-words.js'
import { threadReceipt } from './services.js'
import { HISTORY_STAYS, stands, threadOutcomeSentence } from './thread-tools.js'
import {
  bookedFacts,
  bookedTermsLines,
  fundedHead,
  passedOverWords,
  rankedFacts,
  rankedWords,
  refusedFirst,
  sellerWords,
  theirsToAllow,
} from './want.js'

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
  choice.candidate.testBusiness
    ? shownText(choice.candidate.supplier.name)
    : sellerWords(choice.candidate)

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

/** What follows the moves when the seller holds its last price for a person to decide. */
export const HELD_FOR_PERSON =
  'The seller holds that price while your administrator decides, so your agent ended the thread. Nothing is agreed or reserved.'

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
): BookedHead | null {
  const r = bargainReceipt(order, now)
  const receipt = threadReceipt(order)
  if (!r || !receipt) return null
  const acceptance = acceptanceAt(order, now)
  return fundedHead(choice, { reserved: r.reserve, receipt, acceptance })
}

/**
 * What a bargained want came to, as the MCP server and the command say it. Once the agreed terms
 * are funded it opens as a fixed-price booking does, with where it stands, the receipt, the way to
 * stop, then the moves, which stay with the agent's own person, then what was booked. Before then it
 * says the moves and how the thread ended.
 */
export function bargainedLines(
  choice: Bargain,
  outcome: WantBargainOutcome,
  want: Want,
  now: bigint,
  told?: Telling,
): string[] {
  const { order } = outcome
  const moves = bargainMoveWords(choice, order, want)
  const r = bargainReceipt(order, now)
  const head = bargainBookedHead(choice, order, now)
  if (!r || !head) {
    return [
      ...moves,
      threadOutcomeSentence(outcome, undefined, told),
      ...passedOverWords(choice.passedOver),
      ...rankedWords(choice.picked),
      STRANGERS_WORDS,
    ]
  }
  return [
    ...bookedHeadLines(head),
    ...moves,
    HISTORY_STAYS,
    ...bookedTermsLines(r, head.acceptance, want.offsetMinutes),
    ...passedOverWords(choice.passedOver),
    ...rankedWords(choice.picked),
    STRANGERS_WORDS,
  ]
}

/** A bargained want's booking for a chat, as `bookedChat` words it, or null before it's funded. */
export function bargainedChat(
  choice: Bargain,
  { order }: Pick<WantBargainOutcome, 'order'>,
  want: Want,
  now: bigint,
  /** What the model hears after everything else, such as how to read on. */
  more: readonly string[] = [],
): string | null {
  const receipt = bargainReceipt(order, now)
  const head = bargainBookedHead(choice, order, now)
  if (!receipt || !head) return null
  return bookedChat({
    head,
    receipt,
    testBusiness: choice.candidate.testBusiness,
    want,
    listed: choice.candidate.quote.total,
    now,
    offsetMinutes: want.offsetMinutes,
    picked: [...rankedWords(choice.picked), ...theirsToAllow(choice.passedOver)],
    rest: [
      ...refusedFirst(choice.passedOver),
      ...bargainMoveWords(choice, order, want),
      HISTORY_STAYS,
      ...more,
    ],
  })
}

/** Where a bargain stands while it runs, the moves first. */
export function bargainingLines(choice: Bargain, order: ThreadOrder, want: Want): string[] {
  return [...bargainMoveWords(choice, order, want), stands(order), ...rankedWords(choice.picked)]
}

/**
 * The facts a bargained want's answer carries as JSON, the same as its text says. As with
 * `wantFacts`, `status` is `booked` once the reserve landed and `acceptance` says where the seller
 * stands at `now`, so only `accepted` means the commitment stands.
 */
export function bargainFacts(
  choice: Bargain,
  order: ThreadOrder | null,
  want: Want,
  now: bigint,
): JsonFacts {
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
    picked: rankedFacts(choice.picked),
    moves: steps.map((s) => ({
      side: s.side,
      kind: s.kind,
      total: s.total === null ? null : dollars(s.total),
    })),
    order: order?.orderId ?? null,
    orderStatus: order?.status ?? null,
    price: r && dollars(r.price),
    ...bookedFacts(
      order && bargainBookedHead(choice, order, now),
      r,
      choice.candidate.testBusiness,
    ),
    reserved: r && dollars(r.reserve),
  }
}

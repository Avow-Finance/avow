import {
  type NegotiationMove,
  negotiationRules,
  type OpenTerm,
  proposalLimit,
  type ServiceOfferVersion,
  THREAD_SECONDS,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import { iso } from './offer-search.js'

/**
 * A thread order as facts, for a client that shows its model an answer's structured part alone. They
 * carry what a move needs, in the units a move's inputs take: dollars, whole units and hours.
 */

const dollars = (micros: bigint) => Number(micros) / 1_000_000
const hours = (seconds: bigint) => Number(seconds) / 3600

/** The terms a move asks for or accepts, under the names `counter_offer` takes them by. */
const termsOf = (m: NegotiationMove) => ({
  by: m.side,
  quantity: m.quantity,
  unit_price: dollars(m.unitPrice),
  total: dollars(m.unitPrice * BigInt(m.quantity)),
  lead_hours: hours(m.leadTime),
})

/** Each term an offer can open, under the input a move changes it by, with the bounds it stays in. */
const MAY_CHANGE: { [T in OpenTerm]: (v: ServiceOfferVersion) => [string, JsonFacts] } = {
  unitPrice: (v) => ['unit_price', { most: dollars(v.unitPrice) }],
  quantity: (v) => ['quantity', { least: 1, most: v.rules.maxPerBooking }],
  leadTime: (v) => {
    const band = negotiationRules(v).leadTime
    return ['lead_hours', band ? { least: hours(band.min), most: hours(band.max) } : {}]
  },
}

/** What each answer about a thread waiting on this agent's move says beside its facts. */
export const MOVE_AS_AGREED = 'Make only the move your person agreed to.'

/**
 * Where a thread stands for the business asking, the terms of its newest proposal, and while one is
 * open whose turn it is, until when, how many proposals are left and what the offer lets a move
 * change. It trusts the moves, so a thread that doesn't replay has no facts to give.
 */
export function threadFacts(order: ThreadOrder, businessId: string): JsonFacts {
  const { base, moves } = order.thread
  const proposals = moves
    .map((m) => m.move)
    .filter((m) => m.kind === 'propose' || m.kind === 'counter')
  const head = proposals.at(-1)
  const you = order.buyer.businessId === businessId ? 'buyer' : 'supplier'
  const facts = {
    you,
    supplier: base.supplier,
    currency: base.currency,
    terms: head ? termsOf(head) : null,
  }
  // From the reserve on, the lock's deadlines govern, and no move is left to make.
  if (order.status === 'reserved' || order.status === 'accepted') {
    return { ...facts, state: order.status, turn: null }
  }
  const state = threadStateAt(order.thread, BigInt(Math.floor(Date.now() / 1000)))
  if (state.status !== 'open') return { ...facts, state: state.status, turn: null }
  const rules = negotiationRules(base)
  const ends = (moves[0]?.move.builtAt ?? 0n) + THREAD_SECONDS
  return {
    ...facts,
    state: 'open',
    turn: state.turn,
    answerBy: iso(state.head.expiry < ends ? state.head.expiry : ends),
    proposalsLeft: proposalLimit(rules) - state.proposals,
    mayChange: Object.fromEntries(rules.open.map((t) => MAY_CHANGE[t](base))),
    ...(state.turn === you ? { note: MOVE_AS_AGREED } : {}),
  }
}

/** Every move of a thread, oldest first, a decline with its reason and the rest with their terms. */
export const threadMoves = (order: ThreadOrder): readonly JsonFacts[] =>
  order.thread.moves.map(({ move }) =>
    move.kind === 'decline'
      ? { kind: move.kind, by: move.side, reason: move.reason }
      : { kind: move.kind, ...termsOf(move) },
  )

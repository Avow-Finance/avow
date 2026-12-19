import { AUCTION_OPEN_MIN, bookingRequestMismatch } from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { AuctionOutcome } from './auction-reading.js'
import type { AwardOrdered, TenderDraft } from './auctions.js'
import { isRecord, readJson, type SandboxStore, write } from './store.js'
import type { ThreadBuyStep } from './thread-buying.js'
import { isUtcOffset } from './time-words.js'
import {
  discoverForWant,
  WANT_CHECKS_MAX,
  type Want,
  type WantCandidate,
  type WantDeps,
  wantRequest,
} from './want.js'

/**
 * A want carried out by a sealed tender among the sellers that fit it, for an agent that already
 * holds a buyer's mandate. The person asks for it by name, with `tender`, and `want` never picks
 * a tender by itself. It joins pieces that exist: the fits `discoverForWant` finds, the mandate
 * check `check` runs, a tender posted with `postTender`, the outcome Avow serves and the one order
 * an award lets through, placed with `orderAward`. It adds no message and no route.
 *
 * Only fits the mandate check passes at their listed terms are invited, and only fits that sell
 * one item by exactly one name, since a winning bid names the tender's item exactly. The tender's
 * ceiling is the person's `maxTotal`, so a bid over it is refused when it arrives, and it takes
 * bids for `WANT_TENDER_OPEN`, the shortest time the spec allows. Avow ranks the bids at the
 * close, checks both sides' mandates as they stand then and awards the best bid neither refuses.
 * The award approves nothing. The order under it is held to the agent's mandate before it's
 * signed, and it's a commitment only once the seller accepts on the business's lock.
 */

/** The most sellers a want invites to its tender, each the best fit it sells. */
export const WANT_TENDER_INVITES_MAX = 5

/** How long a want's tender takes bids, the shortest the spec allows. */
export const WANT_TENDER_OPEN = AUCTION_OPEN_MIN

/** The sellers a want's tender invites, and the item every bid has to name. */
export interface WantTenderPlan {
  /** The item's name, exactly as each invited seller's offer names it. */
  item: string
  /**
   * One fit for each seller invited, best first, each passed by the mandate check at its listed
   * terms. A seller bids a version it publishes, which can differ from the one checked here, and
   * Avow checks the buyer's mandate on each bid again at the close.
   */
  invited: WantCandidate[]
}

/**
 * The tender a want would run, or null when fewer than two sellers of one item pass the mandate
 * check, since a tender with one seller finds nothing booking that seller's fit wouldn't. It reads
 * the fits `discoverForWant` finds, which holds the quantity to the person's words first and
 * throws `WantWordsRefused` before anything is checked or sent. It checks at most
 * `WANT_CHECKS_MAX` of them from the best down, leaves out a fit it would bargain for, since its
 * listed total is over the budget a tender's ceiling holds every bid to, and sends nothing.
 */
export async function planWantTender(deps: WantDeps, want: Want): Promise<WantTenderPlan | null> {
  const found = await discoverForWant(deps, want, deps.clock())
  const request = wantRequest(want)
  const passed: WantCandidate[] = []
  for (const candidate of found.candidates.slice(0, WANT_CHECKS_MAX)) {
    if (candidate.bargain) continue
    const checked = await deps.check({
      offer: candidate.version,
      quantity: want.quantity,
      builtAt: deps.clock(),
    })
    if (checked.passes && checked.terms && !bookingRequestMismatch(request, checked.terms)) {
      passed.push(candidate)
    }
  }
  // Fits of one item, by the best fit of each, so the tender asks for the item ranked first among
  // those two or more sellers sell.
  const byItem = new Map<string, WantCandidate[]>()
  for (const c of passed) {
    const name = c.version.item.name
    const group = byItem.get(name) ?? []
    if (!group.some((g) => g.version.supplier === c.version.supplier)) group.push(c)
    byItem.set(name, group)
  }
  for (const [item, group] of byItem) {
    if (group.length >= 2) return { item, invited: group.slice(0, WANT_TENDER_INVITES_MAX) }
  }
  return null
}

/** The tender a plan posts: the want's units and delivery, its budget as the ceiling. */
export const wantTenderDraft = (plan: WantTenderPlan, want: Want): TenderDraft => ({
  item: plan.item,
  quantity: want.quantity,
  deliverBy: want.deliverBy,
  suppliers: plan.invited.map((c) => c.version.supplier),
  ceiling: want.maxTotal,
  openFor: WANT_TENDER_OPEN,
})

/** A seller a want's tender invited, as every answer names it. */
export interface TenderInvitee {
  businessId: string
  name: string
  testBusiness: boolean
}

/** The tender a folder posted for a want, kept so the next call carries it on. */
export interface KeptWantTender {
  want: Want
  noticeHash: Hex
  item: string
  closesAt: bigint
  invited: TenderInvitee[]
}

export const inviteeOf = (c: WantCandidate): TenderInvitee => ({
  businessId: c.version.supplier,
  name: c.supplier.name,
  testBusiness: c.testBusiness,
})

/** Keeps the tender a want posted, or forgets it with null. */
export const saveWantTender = (store: SandboxStore, kept: KeptWantTender | null) =>
  write(store, 'want-tender', kept ? { ...kept } : { tender: null })

const DIGITS = /^[0-9]+$/

/** The tender this folder posted for a want and hasn't seen end, or null when it keeps none. */
export async function loadWantTender(store: SandboxStore): Promise<KeptWantTender | null> {
  const text = await store.read('want-tender')
  if (text === null) return null
  const json = readJson(text, 'want-tender')
  const w = json.want
  if (!isRecord(w)) return null
  const { what, quantity, deliverBy, maxTotal, offsetMinutes, words } = w
  const invited = Array.isArray(json.invited) ? json.invited : null
  if (
    typeof what !== 'string' ||
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    typeof deliverBy !== 'string' ||
    !DIGITS.test(deliverBy) ||
    typeof maxTotal !== 'string' ||
    !DIGITS.test(maxTotal) ||
    typeof json.noticeHash !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(json.noticeHash) ||
    typeof json.item !== 'string' ||
    typeof json.closesAt !== 'string' ||
    !DIGITS.test(json.closesAt) ||
    !invited ||
    !invited.every(
      (i) =>
        isRecord(i) &&
        typeof i.businessId === 'string' &&
        typeof i.name === 'string' &&
        typeof i.testBusiness === 'boolean',
    )
  ) {
    throw new Error(
      "The sandbox's want-tender file isn't readable. Move the .avow folder aside to start over.",
    )
  }
  return {
    want: {
      what,
      quantity,
      deliverBy: BigInt(deliverBy),
      maxTotal: BigInt(maxTotal),
      ...(isUtcOffset(offsetMinutes) ? { offsetMinutes } : {}),
      ...(typeof words === 'string' ? { words } : {}),
    },
    noticeHash: json.noticeHash as Hex,
    item: json.item,
    closesAt: BigInt(json.closesAt),
    invited: (invited as TenderInvitee[]).map(({ businessId, name, testBusiness }) => ({
      businessId,
      name,
      testBusiness,
    })),
  }
}

/**
 * What a want's tender asks of the agent next, read from the outcome as `outcome` checked it.
 *
 * - `bidding`: bidding hasn't closed, so nothing is shown yet.
 * - `awarding`: an award is due, and the next read makes it.
 * - `order`: an award stands for this agent's key, or its order went ahead, so `orderAward` places
 *   or carries on the one order it lets through.
 * - `unawarded`: no bid could be awarded, since none came, every one was over the ceiling or each
 *   side's mandate refused them all.
 * - `lapsed`: every award ended with no order and no fallback follows.
 */
export type TenderStep = 'bidding' | 'awarding' | 'order' | 'unawarded' | 'lapsed'

export function tenderStep(seen: AuctionOutcome): TenderStep {
  switch (seen.state) {
    case 'bidding':
      return 'bidding'
    case 'unserved':
      throw new Error(
        "Bidding has closed, and this Avow sandbox doesn't serve an auction's outcome yet.",
      )
    case 'awarding':
      return 'awarding'
    case 'unawarded':
      return 'unawarded'
    case 'lapsed':
      return 'lapsed'
    case 'went_ahead':
      return 'order'
    case 'awarded':
      // A tender's award always names its buyer's key, so an award that asks nothing of this agent
      // isn't one it can act on.
      if (!seen.forYou) {
        throw new Error("The tender's award doesn't name this agent's key, so it orders nothing.")
      }
      return 'order'
  }
}

/** How a want's tender ended, for the SDK's `want`. */
export type WantTenderEnd =
  /** The one order the award lets through, funded or ended as `orderAward` saw it through. */
  { kind: 'ordered'; ordered: AwardOrdered } | { kind: 'unawarded' } | { kind: 'lapsed' }

/** What running a want's tender to its end reaches, which `sandboxServices` wires and a test replaces. */
export interface WantTenderCalls {
  outcome(noticeHash: Hex): Promise<AuctionOutcome>
  orderAward(
    noticeHash: Hex,
    p: { onStep?: (step: ThreadBuyStep) => void; pollEvery?: number; signal?: AbortSignal },
  ): Promise<AwardOrdered>
  now(): bigint
  /** Waits this many milliseconds, or throws once `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

/**
 * Waits for a posted tender to close, reads its outcome until the award is made, and orders under
 * the award when one stands for this agent, seeing the order through as `orderAward` does. It
 * forgets the kept tender once it ended, and keeps it while an order under the award didn't fund,
 * since the award then lapses and Avow falls back to the next bid, which a later call orders under.
 */
export async function runWantTender(
  calls: WantTenderCalls,
  store: SandboxStore,
  kept: KeptWantTender,
  p: { onStep?: (step: ThreadBuyStep) => void; pollEvery?: number; signal?: AbortSignal } = {},
): Promise<WantTenderEnd> {
  const every = p.pollEvery ?? 5_000
  const untilClose = Number(kept.closesAt - calls.now()) * 1000
  if (untilClose > 0) await calls.sleep(untilClose, p.signal)
  for (;;) {
    const step = tenderStep(await calls.outcome(kept.noticeHash))
    if (step === 'unawarded' || step === 'lapsed') {
      await saveWantTender(store, null)
      return { kind: step }
    }
    if (step === 'order') {
      const ordered = await calls.orderAward(kept.noticeHash, {
        ...(p.onStep ? { onStep: p.onStep } : {}),
        pollEvery: every,
        ...(p.signal ? { signal: p.signal } : {}),
      })
      if (ordered.order.status === 'reserved' || ordered.order.status === 'accepted') {
        await saveWantTender(store, null)
      }
      return { kind: 'ordered', ordered }
    }
    await calls.sleep(every, p.signal)
  }
}

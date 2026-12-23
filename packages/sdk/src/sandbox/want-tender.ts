import {
  AUCTION_OPEN_MIN,
  bookingRequestMismatch,
  clearingVersion,
  offerFits,
  offerMatch,
  rankOffers,
  type SignedNotice,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { AuctionOutcome } from './auction-reading.js'
import type { AwardOrdered, TenderDraft } from './auctions.js'
import { isRecord, readJson, type SandboxStore, write } from './store.js'
import type { SandboxTestSellers } from './test-sellers.js'
import type { ThreadBuyStep } from './thread-buying.js'
import { isUtcOffset } from './time-words.js'
import {
  discoverForWant,
  WANT_CHECKS_MAX,
  type Want,
  type WantCandidate,
  type WantDeps,
  wantRequest,
  wantSearch,
} from './want.js'
import { timeUnitOf } from './want-numbers.js'

/**
 * A want carried out by a sealed tender among the sellers that bid on one, for an agent that
 * already holds a buyer's mandate. The person asks for it by name, with `tender`, and `want` never
 * picks a tender by itself. It joins pieces that exist: the standing fits `discoverForWant` finds,
 * the tender offers the sandbox lists beside each test seller's standing offers, the mandate check
 * `check` runs, a tender posted with `postTender`, the outcome Avow serves and the one order an
 * award lets through, placed with `orderAward`. It adds no message and no route.
 *
 * A bid on a tender is a whole fixed-price version of exactly the tender's item, so a seller that
 * bargains over its standing item bids with another version, its tender offer, which the sandbox
 * lists under its own key beside the test sellers, naming that standing item in `tendersFor`. A want for the standing item maps to the tender item that way. Only
 * tender offers the mandate check passes are invited, and only those of one item by exactly one
 * name. Each is checked at
 * `ceilingUnitPrice`, the top unit price a bid within the ceiling can name, since a seller may bid
 * any price up to it, and a mandate that passes that price passes every lower one. The tender's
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

/**
 * The top unit price a bid on a want's tender can name, in micros: the ceiling, `maxTotal`, over
 * the units, rounded down, so the units at it total no more than the ceiling.
 */
export const ceilingUnitPrice = (want: Pick<Want, 'maxTotal' | 'quantity'>): bigint =>
  want.maxTotal / BigInt(want.quantity)

/** The sellers a want's tender invites, and the item every bid has to name. */
export interface WantTenderPlan {
  /** The item's name, exactly as each invited seller's offer names it. */
  item: string
  /**
   * One fit for each seller invited, best first, each passed by the mandate check at
   * `ceilingUnitPrice` with its other terms as listed. A seller bids a version it
   * publishes, which can differ from the one checked here, and Avow checks the buyer's mandate on
   * each bid again at the close.
   */
  invited: WantCandidate[]
}

/**
 * The tender offers that answer a want: the fixed-price versions the test sellers bid with on
 * tenders, listed apart from their standing offers, whose `tendersFor` names the item of one of
 * the want's standing fits, sold by the same
 * unit of time, and that fit the want's units, delivery and budget, ranked by `rankOffers`. A
 * plain want never reads them.
 */
export function tenderFitsFor(
  want: Want,
  standing: readonly WantCandidate[],
  sellers: SandboxTestSellers,
  now: bigint,
): WantCandidate[] {
  if (!sellers.listed) return []
  const read = sellers.tenderOffers ?? { ok: true, value: [] }
  if (!read.ok) {
    throw new Error(
      "The SDK can't read the sandbox's list of test sellers' tender offers, so no tender was posted.",
    )
  }
  const names = new Map(sellers.sellers.map((s) => [s.businessId, s.name] as const))
  const named = new Set(standing.map((c) => c.version.item.name))
  // The tender offer's own name stands in for the want's words, which named the standing item.
  const search = { ...wantSearch(want), query: null }
  const fits: WantCandidate[] = []
  for (const t of read.value) {
    const v = t.offer
    const seller = names.get(t.businessId)
    if (seller === undefined || !named.has(t.tendersFor)) continue
    if (timeUnitOf(v.item.name) !== timeUnitOf(t.tendersFor)) continue
    if (!offerFits(search, v, now)) continue
    try {
      fits.push({ ...offerMatch(search, v, seller, now), version: v, testBusiness: true })
    } catch {
      // A version that doesn't price for the want is left out, as a standing one is.
    }
  }
  return rankOffers(fits)
}

/**
 * The tender a want would run, or null when fewer than two sellers of one tender item pass the
 * mandate check, since a tender with one seller finds nothing booking that seller's fit wouldn't.
 * It reads the want's standing fits with `discoverForWant`, which holds the quantity to the
 * person's words first and throws `WantWordsRefused` before anything is checked or sent, maps their
 * items to the tender offers `tenderFitsFor` finds, checks at most `WANT_CHECKS_MAX` of those from
 * the best down, each at `ceilingUnitPrice`, and sends nothing. The tender names the tender
 * offers' item exactly and the want's units.
 */
export async function planWantTender(deps: WantDeps, want: Want): Promise<WantTenderPlan | null> {
  const now = deps.clock()
  const found = await discoverForWant(deps, want, now)
  const fits = tenderFitsFor(want, found.candidates, found.sellers, now)
  const request = wantRequest(want)
  const passed: WantCandidate[] = []
  for (const candidate of fits.slice(0, WANT_CHECKS_MAX)) {
    const checked = await deps.check({
      offer: clearingVersion(candidate.version, ceilingUnitPrice(want)),
      quantity: want.quantity,
      builtAt: deps.clock(),
    })
    if (checked.passes && checked.terms && !bookingRequestMismatch(request, checked.terms)) {
      passed.push(candidate)
    }
  }
  // Tender offers of one item, by the best of each seller, so the tender asks for the item ranked
  // first among those two or more sellers bid with.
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

/**
 * A tender a want started to post: kept before anything is signed, so a run stopped between
 * posting and keeping what it posted finds the notice again by these fields and never posts a
 * second for the same want.
 */
export interface PostingWantTender {
  want: Want
  item: string
  invited: TenderInvitee[]
  /**
   * When this posting started, in unix seconds by the agent's clock, which the notice's `postedAt`
   * is read by too. Only a notice posted at or after it can be this posting's.
   */
  startedAt: bigint
}

/** The tender a folder posted for a want, kept so the next call carries it on. */
export interface KeptWantTender extends PostingWantTender {
  noticeHash: Hex
  closesAt: bigint
}

/** What the folder keeps for a want's tender: one posting, one posted, or none. */
export type WantTenderRecord = PostingWantTender | KeptWantTender

export const isPosted = (r: WantTenderRecord): r is KeptWantTender => 'noticeHash' in r

export const inviteeOf = (c: WantCandidate): TenderInvitee => ({
  businessId: c.version.supplier,
  name: c.supplier.name,
  testBusiness: c.testBusiness,
})

/** Keeps the tender a want is posting or posted, or forgets it with null. */
export const saveWantTender = (store: SandboxStore, kept: WantTenderRecord | null) =>
  write(store, 'want-tender', { tender: kept ? { ...kept } : null })

/**
 * What to tell a person when the kept tender can't be read or carried on. Moving the file aside
 * forgets the tender in this folder alone, and changes nothing Avow holds.
 */
export const STUCK_TENDER_WORDS =
  'If reading it keeps failing, move .avow/want-tender.json aside, which forgets the tender in this folder and changes nothing Avow holds, and the notice stays in .avow/auctions.json.'

const DIGITS = /^[0-9]+$/
const HASH = /^0x[0-9a-f]{64}$/

const unreadable = () =>
  new Error(`The sandbox's want-tender file isn't readable. ${STUCK_TENDER_WORDS}`)

/**
 * The tender this folder keeps for a want, posting or posted, or null when it keeps none. Anything
 * but a tender it can read or an explicit `{ tender: null }` throws, so a file that lost its shape
 * never reads as no tender and lets a second one post.
 */
export async function loadWantTenderRecord(store: SandboxStore): Promise<WantTenderRecord | null> {
  const text = await store.read('want-tender')
  if (text === null) return null
  let json: Record<string, unknown>
  try {
    json = readJson(text, 'want-tender')
  } catch {
    throw unreadable()
  }
  if (!('tender' in json)) throw unreadable()
  const t = json.tender
  if (t === null) return null
  if (!isRecord(t) || !isRecord(t.want)) throw unreadable()
  const { what, quantity, deliverBy, maxTotal, offsetMinutes, words } = t.want
  const invited = Array.isArray(t.invited) ? t.invited : null
  const posted = t.noticeHash !== undefined || t.closesAt !== undefined
  if (
    typeof what !== 'string' ||
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    typeof deliverBy !== 'string' ||
    !DIGITS.test(deliverBy) ||
    typeof maxTotal !== 'string' ||
    !DIGITS.test(maxTotal) ||
    typeof t.item !== 'string' ||
    typeof t.startedAt !== 'string' ||
    !DIGITS.test(t.startedAt) ||
    !invited ||
    !invited.every(
      (i) =>
        isRecord(i) &&
        typeof i.businessId === 'string' &&
        typeof i.name === 'string' &&
        typeof i.testBusiness === 'boolean',
    ) ||
    (posted &&
      (typeof t.noticeHash !== 'string' ||
        !HASH.test(t.noticeHash) ||
        typeof t.closesAt !== 'string' ||
        !DIGITS.test(t.closesAt)))
  ) {
    throw unreadable()
  }
  const posting: PostingWantTender = {
    want: {
      what,
      quantity,
      deliverBy: BigInt(deliverBy),
      maxTotal: BigInt(maxTotal),
      ...(isUtcOffset(offsetMinutes) ? { offsetMinutes } : {}),
      ...(typeof words === 'string' ? { words } : {}),
    },
    item: t.item,
    startedAt: BigInt(t.startedAt),
    invited: (invited as TenderInvitee[]).map(({ businessId, name, testBusiness }) => ({
      businessId,
      name,
      testBusiness,
    })),
  }
  return posted
    ? { ...posting, noticeHash: t.noticeHash as Hex, closesAt: BigInt(t.closesAt as string) }
    : posting
}

/** The tender this folder posted for a want, or null when it keeps none or one still posting. */
export async function loadWantTender(store: SandboxStore): Promise<KeptWantTender | null> {
  const record = await loadWantTenderRecord(store)
  return record && isPosted(record) ? record : null
}

/**
 * Whether a tender this folder posted is one `posting` started, read from the notice it keeps: a
 * tender posted at or after the posting started, with the same item, units, delivery, ceiling and
 * invited sellers. An identical tender posted before it was another want's.
 */
export function postedFor(posting: PostingWantTender, notice: SignedNotice): boolean {
  if (notice.kind !== 'tender') return false
  const n = notice.notice.message
  const invited = [...new Set(posting.invited.map((i) => i.businessId))].sort()
  return (
    n.postedAt >= posting.startedAt &&
    n.item === posting.item &&
    n.quantity === posting.want.quantity &&
    n.deliverBy === posting.want.deliverBy &&
    n.ceiling === posting.want.maxTotal &&
    n.suppliers.length === invited.length &&
    n.suppliers.every((s, i) => s === invited[i])
  )
}

/**
 * The notice `posting` posted, among those the folder keeps, or null when none is: the newest of
 * the tenders `postedFor` takes, so a run that stopped twice resumes the one it posted last.
 */
export function noticePostedFor<K extends { role: string; notice: SignedNotice }>(
  posting: PostingWantTender,
  kept: readonly K[],
): K | null {
  let newest: K | null = null
  for (const k of kept) {
    if (k.role !== 'poster' || !postedFor(posting, k.notice)) continue
    if (!newest || k.notice.notice.message.postedAt >= newest.notice.notice.message.postedAt) {
      newest = k
    }
  }
  return newest
}

/**
 * Whether an order under a want's award is funded, its reserve on the lock, which is when the want
 * forgets its tender. The SDK's run and the MCP server's both read it here.
 */
export const tenderOrderFunded = (status: unknown): boolean =>
  status === 'reserved' || status === 'accepted'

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
      if (tenderOrderFunded(ordered.order.status)) await saveWantTender(store, null)
      return { kind: 'ordered', ordered }
    }
    await calls.sleep(every, p.signal)
  }
}

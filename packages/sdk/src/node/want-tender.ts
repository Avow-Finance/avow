import { formatUsd, quotedText } from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import type { AuctionOutcome } from '../sandbox/auction-reading.js'
import { pause } from '../sandbox/connect.js'
import type { SandboxServices, WantTenderStarted } from '../sandbox/services.js'
import type { SandboxStore } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import type { Want } from '../sandbox/want.js'
import { sameWant } from '../sandbox/want-setup.js'
import {
  isPosted,
  type KeptWantTender,
  loadWantTenderRecord,
  STUCK_TENDER_WORDS,
  saveWantTender,
  type TenderInvitee,
  tenderOrderFunded,
  tenderStep,
  type WantTenderEnd,
} from '../sandbox/want-tender.js'
import {
  AWARD_APPROVES_NOTHING,
  AWARD_TOOLS,
  type AwardSteps,
  awardBookedHead,
  awardOrderedFacts,
  awardOrderedLines,
} from './auction-words.js'
import {
  type BusinessNamer,
  namerFrom,
  type TestBusinesses,
  testBusinessWords,
} from './business-words.js'
import { readWait } from './carry-on.js'
import { type NamedIntent, readIntentArgs } from './intent-input.js'
import { AUCTION_BUSINESSES, AUCTION_SEALED, AUCTION_WORDS } from './mcp-auctions.js'
import type { ToolAnswer } from './tool-answer.js'
import { readWantInput, sellerGiven, unreadWant, type WantInput } from './want.js'
import {
  readWantWords,
  restateFor,
  sellerUnanswered,
  type WantReadingFor,
  withReading,
} from './want-words.js'

/**
 * What a want says when its person asked for a tender: the tender it posted and whom it invited,
 * then how the tender ended. An order under the award reports as `order_award` does, opening with
 * booked-report's lines once its reserve landed. Every word here is the same for the MCP server's
 * `want` and `avow-sandbox want --tender`.
 */

/** A seller the tender invited, labelled a test business or as one no check has verified. */
export const inviteeWords = (i: TenderInvitee): string =>
  i.testBusiness
    ? testBusinessWords(i.businessId, i.name)
    : `sandbox business ${i.businessId}, which no check has verified`

/** The sellers as a list in words, "a, b and c". */
const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

/** What a want says once its tender is posted, or carried on from an earlier call. */
export function tenderPostedLines(started: WantTenderStarted): string[] {
  const t = started.tender
  const w = t.want
  return [
    `${started.carried ? 'This folder already posted a tender for this want' : 'Posted a sealed tender'}, ${t.noticeHash}, for ${w.quantity} of ${quotedText(t.item)} delivered by ${momentWords(w.deliverBy, w.offsetMinutes)}, inviting ${listed(t.invited.map(inviteeWords))}, the sellers whose offers passed your mandate check.`,
    `Bidding closes ${momentWords(t.closesAt, w.offsetMinutes)}, and a bid over your person's ${formatUsd(w.maxTotal)} in all is refused when it arrives.`,
    "At the close Avow awards the lowest bid both sides' mandates allow, and the award lets your agent place one order at that price, held to your mandate again before it's signed. Nothing is reserved yet.",
    AWARD_APPROVES_NOTHING,
    AUCTION_SEALED,
  ]
}

/** What a want says while its tender still takes bids, or its award is being made. */
export function tenderWaitingLines(t: KeptWantTender, how: string): string[] {
  return [
    `Tender ${t.noticeHash} for ${t.want.quantity} of ${quotedText(t.item)} takes bids until ${momentWords(t.closesAt, t.want.offsetMinutes)}, and nothing is shown or reserved before then.`,
    how,
    AWARD_APPROVES_NOTHING,
    AUCTION_SEALED,
  ]
}

/** What a want says once its tender ended, from the order under the award or the lack of one. */
export function tenderEndLines(
  t: KeptWantTender,
  end: WantTenderEnd,
  now: bigint,
  named: BusinessNamer,
  how: AwardSteps,
  again: string,
): string[] {
  if (end.kind === 'ordered') {
    return [...awardOrderedLines(end.ordered, now, named, how), AUCTION_SEALED]
  }
  const nothing = `Nothing was ordered or reserved. ${again}`
  if (end.kind === 'unawarded') {
    return [
      `Tender ${t.noticeHash} closed with no bid Avow could award. Either no invited seller bid, each bid was over your person's ${formatUsd(t.want.maxTotal)}, or a mandate refused it at the close.`,
      nothing,
      AWARD_APPROVES_NOTHING,
      AUCTION_SEALED,
    ]
  }
  return [
    `Each award on tender ${t.noticeHash} ended with no order, and Avow has no further bid to fall back to.`,
    nothing,
    AWARD_APPROVES_NOTHING,
    AUCTION_SEALED,
  ]
}

/** What a want's tender says as JSON, the same as its text. */
export function tenderFacts(
  t: KeptWantTender,
  step: 'tendering' | WantTenderEnd,
  now: bigint,
  named: BusinessNamer,
): JsonFacts {
  const tender = {
    notice: t.noticeHash,
    item: t.item,
    shownItem: quotedText(t.item),
    quantity: t.want.quantity,
    ceiling: Number(t.want.maxTotal) / 1_000_000,
    closesAt: Number(t.closesAt),
    invited: t.invited.map((i) => ({ ...i })),
  }
  if (step === 'tendering') return { status: 'tendering', tender }
  if (step.kind === 'ordered') {
    const facts = awardOrderedFacts(step.ordered, now, named)
    return { ...facts, tender, booked: awardBookedHead(step.ordered, now, named) !== null }
  }
  return { status: step.kind === 'unawarded' ? 'tender_unawarded' : 'tender_lapsed', tender }
}

/** The `want` tool's `tender` field, with the guidance the model reads in its schema. */
export const WANT_TENDER_PROPERTY = {
  tender: {
    type: 'boolean',
    description:
      'Only when your person asks for bids, such as "get me quotes" or "run a tender", and only with authority already approved: true runs a sealed tender among the test sellers whose tender offers for that item pass your mandate check, at most 5, for the tender item they name, with max_total as the most any bid may total, open 5 minutes, instead of booking the first fit. It posts and answers at once. Then call want with wait_seconds and no other arguments until it ends: after the close it orders under Avow\'s award, held to your mandate, and answers as a booking does. With fewer than two such sellers it books or bargains for the best fit as it would without a tender. Never set it with no business yet, and never on your own',
  },
} as const

/** Why a want can't run a tender for an agent with no business yet. */
export const TENDER_NEEDS_MANDATE =
  "A tender runs only for an agent that already holds a buyer's mandate. With no business yet, want sets one up from the want as it would without a tender, so call want again without tender. Nothing was posted."

/** What a want that asked for a tender hears when the folder's setup want went first. */
export const TENDER_AFTER_SETUP =
  'The want kept for the setup your person approved is carried on first, so this call ran no tender. Ask for the tender again after it, if your person still wants one.'

/** A want whose tender waits for the folder's setup want, which `wantSetup` answers. */
export interface TenderDeferred {
  deferred: typeof TENDER_AFTER_SETUP
}

/** An answer from `wantSetup`, led by the sentence saying the tender wasn't run. */
export const withTenderDeferred = (answer: ToolAnswer): ToolAnswer => ({
  ...answer,
  text: `${TENDER_AFTER_SETUP} ${answer.text}`,
  structured: { ...answer.structured, tender: 'deferred' },
})

/** What the model does once a tender is posted or still takes bids. */
const CARRY_ON_TOOL = `Call want with wait_seconds and no other arguments to wait for the close, then read Avow's award and order under it. Tell your person the tender is open first.`

/** What the model can do once a tender ended with nothing ordered. */
const AGAIN_TOOL =
  'Calling want again without tender books or bargains for the best fit as it would without a tender, if your person still wants it.'

/** What the `want` tool reaches for a tender, which the server hands in and a test replaces. */
export interface WantTenderToolDeps {
  store: SandboxStore
  clock: () => bigint
  /** The time zone of the person's computer, or null where this may not run on it. */
  zone?: () => string | null
  services: () => Promise<SandboxServices>
  /** Reads where a notice stands, as `auction_outcome` reads it. */
  outcome: (noticeHash: KeptWantTender['noticeHash']) => Promise<AuctionOutcome>
  /** Orders under the award and answers as the `order_award` tool does. */
  orderAward: (noticeHash: KeptWantTender['noticeHash']) => Promise<ToolAnswer>
  /** Whether the folder keeps a want a setup was started for, which `wantSetup` carries on. */
  pendingSetup: () => Promise<boolean>
  /** Books a want as it would without a tender. */
  book: (want: Want, reading?: WantReadingFor, intent?: NamedIntent) => Promise<ToolAnswer>
  testBusinesses: () => Promise<TestBusinesses>
  /** Milliseconds between reads while a want waits on its tender. */
  pollEvery?: number
}

/**
 * The `want` tool's tender, for an agent that already holds a buyer's mandate. `call` answers a
 * want that asks for a tender, or carries on the tender this folder keeps, and answers null for
 * every other want, which books as it always has. Nothing here starts a setup.
 */
export function wantTenderTool(deps: WantTenderToolDeps) {
  const fields = (args: Record<string, unknown>): WantInput => ({
    what: args.what,
    quantity: args.quantity,
    deliver_by: args.deliver_by,
    max_total: args.max_total,
    seller: sellerGiven(args.seller),
  })

  async function post(args: Record<string, unknown>): Promise<ToolAnswer> {
    const read = readWantInput(fields(args), deps.clock(), deps.zone?.() ?? null)
    if ('error' in read) return unreadWant(read)
    const unanswered = sellerUnanswered(args.seller)
    if (unanswered) return unanswered
    // The quantity is held to the person's words before anything is posted.
    const words = readWantWords(read, args.asked_in_words, true)
    if (!words.ok) return words.answer
    const intent = readIntentArgs(args)
    try {
      const started = await (await deps.services()).tenderForWant(words.want, intent)
      if (!started) {
        const told = await deps.book(words.want, words.reading, intent)
        return {
          ...told,
          text: `Fewer than two sellers' tender offers for this item passed your mandate check, so there was no one to tender among, and this want books or bargains for the best fit as it would without a tender. ${told.text}`,
          structured: { ...told.structured, tender: null },
        }
      }
      const named = await namerFrom(deps.testBusinesses)
      return withReading(
        {
          text: [
            ...tenderPostedLines(started),
            CARRY_ON_TOOL,
            AUCTION_BUSINESSES,
            AUCTION_WORDS,
            ...named.words(),
          ].join(' '),
          structured: tenderFacts(started.tender, 'tendering', deps.clock(), named.name),
          isError: false,
        },
        words.reading(started.tender.item),
      )
    } catch (error) {
      const refused = restateFor(error)
      if (refused) return refused
      throw error
    }
  }

  /** The kept tender's outcome, or an error that says how to clear a tender stuck on its read. */
  async function readOutcome(t: KeptWantTender): Promise<AuctionOutcome> {
    try {
      return await deps.outcome(t.noticeHash)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      throw new Error(
        `Tender ${t.noticeHash} couldn't be read. ${error.message} ${STUCK_TENDER_WORDS}`,
        {
          cause: error,
        },
      )
    }
  }

  /** Reads the kept tender, waiting up to `waitMs` while it takes bids, and acts on its outcome. */
  async function carryOn(t: KeptWantTender, waitMs: number): Promise<ToolAnswer> {
    const until = Date.now() + waitMs
    const every = deps.pollEvery ?? 2_000
    const { name, words } = await namerFrom(deps.testBusinesses)
    for (;;) {
      const step = tenderStep(await readOutcome(t))
      if (step === 'unawarded' || step === 'lapsed') {
        await saveWantTender(deps.store, null)
        const now = deps.clock()
        return {
          text: [
            ...tenderEndLines(t, { kind: step }, now, name, AWARD_TOOLS, AGAIN_TOOL),
            AUCTION_BUSINESSES,
            ...words(),
          ].join(' '),
          structured: tenderFacts(t, { kind: step }, now, name),
          isError: false,
        }
      }
      if (step === 'order') {
        const told = await deps.orderAward(t.noticeHash)
        if (tenderOrderFunded(told.structured.orderStatus)) await saveWantTender(deps.store, null)
        return {
          ...told,
          text: `${told.text} ${AUCTION_SEALED}`,
          structured: { ...told.structured, tender: t.noticeHash },
        }
      }
      const left = until - Date.now()
      if (left <= 0) {
        return {
          text: tenderWaitingLines(
            t,
            step === 'awarding'
              ? 'Bidding has closed and the award is due. Call want with wait_seconds and no other arguments to read it and order under it.'
              : CARRY_ON_TOOL,
          ).join(' '),
          structured: tenderFacts(t, 'tendering', deps.clock(), name),
          isError: false,
        }
      }
      const toClose = Number(t.closesAt - deps.clock()) * 1000
      await pause(Math.min(left, step === 'bidding' && toClose > every ? toClose : every))
    }
  }

  return {
    /**
     * A want that asks for a tender, or that carries on the tender this folder keeps, or null for
     * any other want. `connected` says whether the agent holds a buyer's mandate. While the folder
     * keeps a want for an approved setup, `wantSetup` answers, and a want that asked for a tender
     * hears `TENDER_AFTER_SETUP` through `withTenderDeferred`.
     */
    async call(
      args: Record<string, unknown>,
      connected: boolean,
    ): Promise<ToolAnswer | TenderDeferred | null> {
      const given = Object.values(fields(args)).some((v) => v !== undefined)
      if (args.tender !== undefined && typeof args.tender !== 'boolean') {
        throw new RangeError('tender is true or false')
      }
      if (args.tender === true && !connected) throw new RangeError(TENDER_NEEDS_MANDATE)
      if (!connected) return null
      // A want kept for a setup the person approved books that setup's own booking first.
      if (await deps.pendingSetup()) {
        return args.tender === true ? { deferred: TENDER_AFTER_SETUP } : null
      }
      const kept = await loadWantTenderRecord(deps.store)
      if (kept && !given) {
        if (isPosted(kept)) return carryOn(kept, readWait(args))
        throw new Error(
          `A tender for ${quotedText(kept.want.what)} was being posted when this agent last stopped. Call want again with the same fields and tender to finish posting it, which never posts a second. Nothing was posted now.`,
        )
      }
      if (kept) {
        const read = readWantInput(fields(args), deps.clock(), deps.zone?.() ?? null)
        if (!('error' in read) && sameWant(kept.want, read)) {
          return isPosted(kept) ? carryOn(kept, readWait(args)) : post(args)
        }
      }
      return args.tender === true ? post(args) : null
    },
  }
}

/** A tender's answer, saying `pick` and `keep_pick` weren't used when the call gave either. */
export function withTenderPick(told: ToolAnswer, args: Record<string, unknown>): ToolAnswer {
  const unused = ['pick', 'keep_pick'].filter((f) => args[f] !== undefined)
  if (unused.length === 0) return told
  return {
    ...told,
    text: `${told.text} A tender is awarded on price alone, so ${unused.join(' and ')} went unused and nothing was kept.`,
    structured: { ...told.structured, unused },
  }
}

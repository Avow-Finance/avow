import { describeReason, formatUsd, quotedText, retryWhen } from '@avow-finance/spec'
import type { KeptAuction } from '../sandbox/auction-kept.js'
import {
  AuctionCopyRefusal,
  type AuctionOutcome,
  type YourBid,
} from '../sandbox/auction-reading.js'
import {
  AuctionRefusal,
  type AwardDeclinedHere,
  type AwardOrdered,
  BidderCooldown,
} from '../sandbox/auctions.js'
import { stopLink } from '../sandbox/connect.js'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { AwardOrderRefusal, ThreadCopyRefusal } from '../sandbox/thread-buying.js'
import { ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import type { WantReceipt } from '../sandbox/want.js'
import { acceptanceAt, type BookedHead, bookedHeadFacts, bookedHeadLines } from './booked-report.js'
import { type BusinessNamer, sandboxBusiness } from './business-words.js'
import { threadReceipt } from './services.js'
import { type MoveNames, threadOutcomeSentence } from './thread-tools.js'
import { type AmountWriter, dollarsNumber } from './tool-answer.js'
import { bargainReceipt } from './want-bargain.js'

/**
 * What a person reads about an auction, in plain words and neutral ones. An award that ended with
 * no order, a lapse or a cooldown is said as what happened, and never as anyone's fault. A bid that
 * didn't win hears only that it was outbid and the winning price, since that's all Avow serves a
 * bidder of another bid. A bid whose own award ended hears that, and never that it was outbid.
 */

/** What every sentence about an award says it does and doesn't do. */
export const AWARD_APPROVES_NOTHING =
  'An award approves nothing, and its order is checked again by Avow, the lock and the keychain.'

/** What a person reads once a notice is posted or a bid placed. */
export function keptSentence(kept: KeptAuction, now: bigint): string {
  const n = kept.notice.notice.message
  const closes = `Bidding closes ${retryWhen(n.closesAt, now)}.`
  if (kept.role === 'poster') {
    const handOut =
      kept.notice.kind === 'tender'
        ? 'Each supplier invited finds it among the tenders that invite its business until bidding closes.'
        : 'Avow lists no auctions, so hand this digest to the buyers you want to bid.'
    return `Posted ${kept.notice.kind} ${kept.noticeHash}. ${closes} ${handOut}`
  }
  const m = kept.bid.submission.bid.message
  const sent = kept.bid.receipt
    ? 'Avow receipted it, and nobody else sees it before the close.'
    : "Avow's answer didn't come back, so run the same command to send the same bid again."
  return `Bid ${formatUsd(m.unitPrice)} a unit on ${kept.noticeHash}. ${sent} It holds until the notice's last award window ends and can't be taken back. ${closes}`
}

/**
 * What a person reads of where a notice stands. An item's name is the words of the business that
 * wrote it, so it shows in quotes as the spec's `quotedText` writes it.
 */
export function outcomeSentence(
  outcome: AuctionOutcome,
  now: bigint,
  named: BusinessNamer = sandboxBusiness,
  how: AwardSteps = AWARD_COMMANDS,
): string {
  if (outcome.state === 'bidding') {
    return outcome.bidding === 'open'
      ? 'The notice still takes bids, so no bid is shown to anyone yet.'
      : "The notice doesn't take bids yet."
  }
  if (outcome.state === 'unserved') {
    return "Bidding has closed, and this Avow sandbox doesn't serve an auction's outcome yet."
  }
  if (outcome.state === 'awarding') {
    return 'Bidding has closed and an award is due. Read the outcome again to see it.'
  }
  if (outcome.state === 'unawarded') {
    return "No award was made, since no bid could be awarded within the notice's time."
  }
  const lines: string[] = []
  const award = outcome.award
  if (award && outcome.winner) {
    const m = award.message
    const fallback = m.round > 0 ? ` This is fallback ${m.round}.` : ''
    lines.push(
      `Avow awarded ${m.quantity} units at ${formatUsd(m.unitPrice)} each, ${formatUsd(outcome.winner.total)} in all, from ${named(m.supplier)} to ${named(m.buyer)}.${fallback}`,
    )
  }
  if (outcome.you?.won === true) lines.push('Your bid won.')
  if (outcome.you?.won === false) {
    lines.push(`Your bid was outbid. The winning bid was ${formatUsd(outcome.you.total)} in all.`)
  }
  if (outcome.you?.won === 'ended') {
    const which = outcome.you.round > 0 ? `fallback ${outcome.you.round}` : 'the first award'
    lines.push(
      `Your bid won ${which}, which ended with no order, so Avow went on to the next bid. Your bid wasn't outbid.`,
    )
  }
  if (outcome.state === 'awarded') {
    if (outcome.forYou) {
      lines.push(
        `The award lets your agent order ${quotedText(outcome.forYou.version.item.name)} at those terms, and it lapses ${retryWhen(outcome.forYou.expiresAt, now)}. Nothing is ordered yet. ${how.order} places the one order it lets through and funds it once the supplier agrees, if your person wants it.`,
      )
      if (outcome.you?.won === true) {
        lines.push(`${how.decline} hands the award to the next bid instead.`)
      }
    } else if (outcome.you?.won === true) {
      lines.push(
        `The buyer's agent orders it at those terms while the award stands. ${how.decline} hands the award to the next bid instead, if your person doesn't want to go ahead.`,
      )
    }
  }
  if (outcome.state === 'went_ahead') lines.push("The award's reserve went ahead.")
  if (outcome.state === 'lapsed') {
    lines.push('The award ended with no order, and no further award follows it.')
  }
  lines.push(AWARD_APPROVES_NOTHING)
  return lines.join(' ')
}

/** How a person or a model takes the steps after an award: by command or by tool. */
export interface AwardSteps {
  order: string
  decline: string
  moves: MoveNames
}

/** The steps by command, which `tender`, `auction` and `bid` print. */
export const AWARD_COMMANDS: AwardSteps = {
  order: 'Running the same command with --order',
  decline: 'Running bid <notice> --decline',
  moves: { counter: 'counter', accept: 'accept', withdraw: 'withdraw' },
}

/** The steps by tool, which the MCP server's answers name. */
export const AWARD_TOOLS: AwardSteps = {
  order: 'Calling order_award with the notice',
  decline: 'Calling decline_award with the notice',
  moves: { counter: 'counter_offer', accept: 'accept_proposal', withdraw: 'withdraw_order' },
}

/**
 * The opening of an award order's report once its reserve landed, or null before then: the same
 * lines every booking that funds a commitment opens with, from booked-report, with where the
 * supplier stands, the receipt and the way to stop new commitments.
 */
export function awardBookedHead(
  r: AwardOrdered,
  now: bigint,
  named: BusinessNamer,
): BookedHead | null {
  const funded = bargainReceipt(r.order, now)
  const receipt = threadReceipt(r.order)
  if (!funded || !receipt) return null
  return {
    reserved: funded.reserve,
    seller: named(r.award.message.supplier),
    sellerId: r.award.message.supplier,
    acceptance: acceptanceAt(r.order, now),
    receipt,
    stop: stopLink(r.agentKey),
    authorized: r.authorized,
  }
}

/**
 * Why the lock holds less than the price, or null when it holds the price or more. The reserve
 * backs only the charges the terms allow, a late cancellation and a no-show, and the price is paid
 * apart from the lock, so a reserve below the price is what the terms set and nothing went missing.
 */
export function reserveBelowPriceSentence(r: WantReceipt): string | null {
  if (r.reserve >= r.price) return null
  const charges = [
    ...(r.lateCancellation > 0n
      ? [`a late cancellation of up to ${formatUsd(r.lateCancellation)}`]
      : []),
    ...(r.noShow > 0n ? [`a no-show of up to ${formatUsd(r.noShow)}`] : []),
  ]
  const backs = charges.length > 0 ? `, ${charges.join(' and ')}` : ''
  return `The lock holds ${formatUsd(r.reserve)} against the ${formatUsd(r.price)} price because the reserve backs only the charges the terms allow${backs}. The price is paid outside the lock, by the route the offer names.`
}

/** What a person reads of an order under an award, from the reserve on in booked-report's words. */
export function awardOrderedLines(
  r: AwardOrdered,
  now: bigint,
  named: BusinessNamer = sandboxBusiness,
  how: AwardSteps = AWARD_COMMANDS,
): string[] {
  const m = r.award.message
  const fallback = m.round > 0 ? `, fallback ${m.round}` : ''
  const what = `${m.quantity} of ${quotedText(r.version.item.name)} at ${formatUsd(m.unitPrice)} each, ${formatUsd(m.unitPrice * BigInt(m.quantity))} in all, from ${named(m.supplier)}`
  const head = awardBookedHead(r, now, named)
  const lines = head ? bookedHeadLines(head) : []
  lines.push(
    `Order ${r.orderId} is the one order the award on ${r.noticeHash}${fallback} lets through, for ${what}.`,
  )
  const funded = head ? bargainReceipt(r.order, now) : null
  const why = funded ? reserveBelowPriceSentence(funded) : null
  if (why) lines.push(why)
  if (r.outcome && !r.outcome.ok) {
    lines.push(threadOutcomeSentence(r.outcome, how.moves))
  } else if (!head) {
    lines.push(
      r.order.status === 'closed'
        ? 'The order ended with nothing reserved.'
        : `The order stands ${r.order.status}, and nothing is reserved yet. ${how.order} again carries it on.`,
    )
  } else if (r.order.status !== 'accepted') {
    lines.push(`${how.order} again reads whether the supplier accepted.`)
  }
  lines.push(AWARD_APPROVES_NOTHING)
  return lines
}

/** The same facts for a tool's structured answer, in dollars. */
export function awardOrderedFacts(
  r: AwardOrdered,
  now: bigint,
  named: BusinessNamer,
  dollars: AmountWriter = dollarsNumber,
) {
  const head = awardBookedHead(r, now, named)
  const m = r.award.message
  return {
    notice: r.noticeHash,
    award: {
      round: m.round,
      supplier: m.supplier,
      quantity: m.quantity,
      expiresAt: Number(m.expiresAt),
    },
    order: r.orderId,
    orderStatus: r.order.status,
    status: head ? 'booked' : r.order.status === 'closed' ? 'ended' : 'ordered',
    ended: r.outcome && !r.outcome.ok && r.outcome.turn === null ? r.outcome.reason : null,
    ...(head ? bookedHeadFacts(head, dollars) : {}),
  }
}

/** A notice as JSON, in dollars and unix seconds, with no bid but the agent's own. */
export function noticeFacts(kept: KeptAuction, toDollars: AmountWriter = dollarsNumber) {
  const n = kept.notice
  const times = {
    closesAt: Number(n.notice.message.closesAt),
    horizon: Number(n.notice.message.horizon),
  }
  const notice =
    n.kind === 'tender'
      ? {
          kind: 'tender' as const,
          buyer: n.notice.message.buyer,
          item: n.notice.message.item,
          shownItem: quotedText(n.notice.message.item),
          quantity: n.notice.message.quantity,
          deliverBy: Number(n.notice.message.deliverBy),
          suppliers: n.notice.message.suppliers,
          ceiling: n.notice.message.ceiling === null ? null : toDollars(n.notice.message.ceiling),
          ...times,
        }
      : {
          kind: 'auction' as const,
          seller: n.notice.message.seller,
          item: n.base.item.name,
          shownItem: quotedText(n.base.item.name),
          offer: n.notice.message.base,
          units: n.notice.message.units,
          floor: toDollars(n.notice.message.floor),
          ...times,
        }
  const own =
    kept.role === 'bidder'
      ? {
          unitPrice: toDollars(kept.bid.submission.bid.message.unitPrice),
          offer: kept.bid.submission.bid.message.offer,
          receipted: kept.bid.receipt !== null,
        }
      : null
  return { notice: kept.noticeHash, role: kept.role, ...notice, bid: own }
}

/** An outcome as JSON, with the newest award alone and no bid but the agent's own standing. */
export function outcomeFacts(outcome: AuctionOutcome, toDollars: AmountWriter = dollarsNumber) {
  if (outcome.state === 'bidding') return { state: outcome.state, bidding: outcome.bidding }
  if (outcome.state === 'unserved') return { state: outcome.state }
  const m = outcome.award?.message
  return {
    state: outcome.state,
    role: outcome.role,
    award:
      m && outcome.winner
        ? {
            round: m.round,
            supplier: m.supplier,
            buyer: m.buyer,
            quantity: m.quantity,
            unitPrice: toDollars(m.unitPrice),
            total: toDollars(outcome.winner.total),
            expiresAt: Number(m.expiresAt),
          }
        : null,
    you: yourBidAnswer(outcome.you, toDollars),
    forYou: outcome.forYou
      ? {
          item: outcome.forYou.version.item.name,
          shownItem: quotedText(outcome.forYou.version.item.name),
          quantity: outcome.forYou.quantity,
          unitPrice: toDollars(outcome.forYou.unitPrice),
          total: toDollars(outcome.forYou.total),
          expiresAt: Number(outcome.forYou.expiresAt),
        }
      : null,
  }
}

/** A bidder's own standing as the model reads it, or null for the poster and before any award. */
function yourBidAnswer(you: YourBid | null, toDollars: AmountWriter) {
  if (you === null) return null
  if (you.won === true) return { won: true }
  if (you.won === 'ended') return { won: false, ownAwardEnded: true, round: you.round }
  return {
    won: false,
    reason: you.reason,
    winningUnitPrice: toDollars(you.unitPrice),
    winningTotal: toDollars(you.total),
  }
}

/** What a person reads once the winning bidder declined its award. */
export function awardDeclinedSentence(d: AwardDeclinedHere): string {
  const which = d.award.message.round > 0 ? `fallback ${d.award.message.round}` : 'the first award'
  return `Declined ${which} on ${d.noticeHash}. Avow hands the auction to the next bid, if one is left, on the next read of the notice. The decline costs your business nothing and counts toward no cooldown.`
}

/** What a person reads when a call refused, or null for an error that isn't one of these. */
export function auctionRefusalSentence(error: unknown, now: bigint): string | null {
  if (error instanceof BidderCooldown) {
    return `Avow takes bids from this key again ${retryWhen(error.retryAt, now)}, since two first awards its bids won lapsed within a day of each other. Nothing was bid.`
  }
  if (error instanceof AuctionRefusal || error instanceof SellerMandateRefusal) {
    return `${error.message} ${describeReason(error.reason)}.`
  }
  if (
    error instanceof AwardOrderRefusal ||
    error instanceof ThreadMoveRefusal ||
    error instanceof ThreadCopyRefusal
  ) {
    return `${error.message} ${describeReason(error.reason)}.`
  }
  if (error instanceof AuctionCopyRefusal) return error.message
  return null
}

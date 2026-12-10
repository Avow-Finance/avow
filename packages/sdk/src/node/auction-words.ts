import { describeReason, formatUsd, quotedText, retryWhen } from '@avow-finance/spec'
import type { KeptAuction } from '../sandbox/auction-kept.js'
import { AuctionCopyRefusal, type AuctionOutcome } from '../sandbox/auction-reading.js'
import { AuctionRefusal, BidderCooldown } from '../sandbox/auctions.js'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'

/**
 * What a person reads about an auction, in plain words and neutral ones. An award that ended with
 * no order, a lapse or a cooldown is said as what happened, and never as anyone's fault. A bid that
 * didn't win hears only that it was outbid and the winning price, since that's all Avow serves a
 * bidder of another bid. A bid whose own award ended hears that, and never that it was outbid.
 */

/** Ordering and funding an award comes in a later release, which every sentence about one says. */
export const AWARD_ORDER_LATER =
  'Ordering and funding an award comes in a later release of the SDK, so nothing was ordered.'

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

/** How a business an award names is said, by its id, which Avow gives and no business writes. */
export type BusinessNamer = (businessId: string) => string

/** Every business in the sandbox is a sandbox business, which this says wherever one shows. */
export const sandboxBusiness: BusinessNamer = (id) => `sandbox business ${id}`

/**
 * What a person reads of where a notice stands. An item's name is the words of the business that
 * wrote it, so it shows in quotes as the spec's `quotedText` writes it.
 */
export function outcomeSentence(
  outcome: AuctionOutcome,
  now: bigint,
  named: BusinessNamer = sandboxBusiness,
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
        `The award lets your agent order ${quotedText(outcome.forYou.version.item.name)} at those terms, and it lapses ${retryWhen(outcome.forYou.expiresAt, now)}. ${AWARD_ORDER_LATER}`,
      )
    } else if (outcome.you?.won === true) {
      lines.push(`The buyer's agent orders it at those terms while the award stands.`)
    }
  }
  if (outcome.state === 'went_ahead') lines.push("The award's reserve went ahead.")
  if (outcome.state === 'lapsed') {
    lines.push('The award ended with no order, and no further award follows it.')
  }
  lines.push(
    'An award approves nothing, and its order is checked again by Avow, the lock and the keychain.',
  )
  return lines.join(' ')
}

/** What a person reads when a call refused, or null for an error that isn't one of these. */
export function auctionRefusalSentence(error: unknown, now: bigint): string | null {
  if (error instanceof BidderCooldown) {
    return `Avow takes bids from this key again ${retryWhen(error.retryAt, now)}, since two first awards its bids won lapsed within a day of each other. Nothing was bid.`
  }
  if (error instanceof AuctionRefusal || error instanceof SellerMandateRefusal) {
    return `${error.message} ${describeReason(error.reason)}.`
  }
  if (error instanceof AuctionCopyRefusal) return error.message
  return null
}

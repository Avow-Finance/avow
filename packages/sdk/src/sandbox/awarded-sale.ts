import {
  type AuctionRead,
  clearingVersion,
  offerVersionId,
  publishedOffer,
  type ServiceOfferVersion,
  signedByPoster,
  type ThreadOrder,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { keptAuctions } from './auction-kept.js'
import { readOutcome } from './auction-reading.js'
import type { SandboxStore } from './store.js'

/**
 * The seller's side of the order an award of its own auction lets through. A winning bidder orders
 * the auction's base at the winning price, as the spec's `clearingVersion` builds it, which is a
 * version the seller never published by itself. So a selling agent takes a thread on that version
 * only when it's the clearing version of an auction this folder posted, of an offer the folder
 * still publishes, and Avow's copy of the auction, checked against the notice the folder kept and
 * with every award replayed by the spec's `awardProblem`, has its newest award standing for exactly
 * that version, that buyer and that quantity. Once the award went ahead, it carries on only a thread
 * it already moved on while the award stood.
 *
 * It approves nothing. The thread still passes the thread's rules and the seller's mandate before
 * the agent signs any move, and its acceptance on the buyer's lock is held to the mandate again.
 */

/** What the check reads, which `sandboxServices` hands in and a test replaces. */
export interface AwardedSaleDeps {
  store: SandboxStore
  chainId: number
  /** The agent's enrolled key, which `readOutcome` names a standing award against. */
  agentKey: Address
  /** The service offer versions a funded order can be accepted on. */
  acceptable(): Promise<readonly ServiceOfferVersion[]>
  /** Avow's answer to a read of a notice, signed by the folder's signing key as its poster. */
  readNotice(noticeHash: Hex): Promise<AuctionRead>
}

/**
 * The clearing version a thread order is on when it's the order an award of this folder's own
 * auction lets through, or null when it isn't one. A read that fails or an answer that doesn't
 * check out counts as none, so the thread is declined as an offer the folder doesn't publish.
 */
export async function awardedClearing(
  deps: AwardedSaleDeps,
  order: ThreadOrder,
): Promise<ServiceOfferVersion | null> {
  const version = order.thread.base
  const id = offerVersionId(version)
  const first = order.thread.moves[0]?.move
  if (!first) return null
  const acceptable = await deps.acceptable()
  const posted = (await keptAuctions(deps.store, deps.chainId)).filter(
    (k) =>
      k.role === 'poster' &&
      k.notice.kind === 'auction' &&
      offerVersionId(clearingVersion(k.notice.base, version.unitPrice)) === id &&
      publishedOffer({ offer: k.notice.base }, acceptable) !== null,
  )
  for (const kept of posted) {
    try {
      const read = await deps.readNotice(kept.noticeHash)
      if (!signedByPoster(read.notice)) continue
      const seen = await readOutcome({ kept, read, agentKey: deps.agentKey })
      // Once the award's reserve went ahead, Avow takes plain thread orders on the version again,
      // so a thread opened after that is no order of the award's. Only a thread this seller
      // already moved on while the award stood is carried on to its acceptance.
      const movedWhileStanding = order.thread.moves.some((m) => m.move.side === 'supplier')
      if (seen.state !== 'awarded' && !(seen.state === 'went_ahead' && movedWhileStanding)) continue
      const award = seen.award?.message
      const fits =
        award !== undefined &&
        award.clearingOffer === id &&
        award.buyer === order.buyer.businessId &&
        award.quantity === first.quantity &&
        award.unitPrice === version.unitPrice
      if (fits) return version
    } catch {
      // An answer that can't be read or trusted lets nothing through.
    }
  }
  return null
}

import {
  agreedQuote,
  type NegotiationMove,
  type NegotiationThread,
  type ServiceQuote,
  threadStateAt,
} from '@avow-finance/spec'

/**
 * The proposal a thread agreed to and the supplier's quote for it, at `now`, or once the agreement
 * lapsed, as it stood just before the acceptance stopped standing. Null for a thread that ended
 * any other way. The lapsed reading serves only a reserve the lock already holds: the buyer's, to
 * report one it funded, and the supplier's, to accept one once the buyer funded it, since from the
 * reserve on the lock's deadlines govern and the acceptance's own expiry no longer does.
 */
export function threadAgreement(
  thread: NegotiationThread,
  now: bigint,
): { proposal: NegotiationMove; quote: ServiceQuote } | null {
  const last = thread.moves.at(-1)?.move
  if (last?.kind !== 'accept') return null
  const at = now < last.expiry ? now : last.expiry - 1n
  const state = threadStateAt(thread, at)
  const quote = agreedQuote(thread, at)
  return state.status === 'agreed' && quote ? { proposal: state.proposal, quote } : null
}

import { formatUsd } from '@avow-finance/spec'
import type { ThreadSellStep } from '../sandbox/thread-selling.js'
import { declineSentence } from './services.js'

/**
 * What a selling agent's step on a thread order says, as `listen` prints it and the MCP server's
 * `sell` answers it. A decline says it as the buyer hears it, and adds the agent's own reason only
 * for the agent.
 */
export function threadSellSentence(orderId: string, step: ThreadSellStep): string {
  switch (step.step) {
    case 'countered': {
      const { unitPrice, quantity, leadTime } = step.change
      const parts = [
        unitPrice === undefined ? null : `${formatUsd(unitPrice)} a unit`,
        quantity === undefined ? null : `${quantity} unit${quantity === 1 ? '' : 's'}`,
        leadTime === undefined ? null : `delivery within ${Number(leadTime) / 3600} hours`,
      ].filter(Boolean)
      return `Thread ${orderId}: countered the buyer's proposal with ${parts.join(', ')}. The next move is the buyer's.`
    }
    case 'agreed':
      return `Thread ${orderId}: accepted the buyer's proposal, which signed your business's agreement to its terms. Nothing is committed until the buyer funds the terms and your agent accepts on the buyer's lock.`
    case 'declined': {
      const own = step.refusal ? ` Your agent's own reason was ${step.refusal}.` : ''
      const said = declineSentence({
        reason: step.reason,
        retryAt: null,
        available: null,
        current: null,
      })
      return `Thread ${orderId}: declined, so the buyer's agent hears why and nothing is reserved. ${said}${own}`
    }
    case 'accepted':
      return `Thread ${orderId}: accepted on the buyer's lock, so the commitment stands on the bargained terms. Deliver by the terms' deadline.`
  }
}

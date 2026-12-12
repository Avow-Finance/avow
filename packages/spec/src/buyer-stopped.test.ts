import { describe, expect, it } from 'vitest'
import { buyerStoppedSentence, isBuyerAgentStopped } from './buyer-stopped.js'

describe('buyerStoppedSentence', () => {
  it('tells a seller what a stopped buyer agent leaves standing', () => {
    const said = buyerStoppedSentence('agent.revoked')
    expect(said).toMatch(/^The buyer's business revoked the agent that funded this reserve/)
    expect(said).toMatch(
      /Every commitment you already accepted from that agent still stands on its terms/,
    )
    expect(buyerStoppedSentence('chain.agent_key_inactive')).toMatch(
      /revoked on chain, or ends before/,
    )
    expect(isBuyerAgentStopped('mandate.revoked')).toBe(true)
  })

  it('says nothing for any other refusal', () => {
    expect(buyerStoppedSentence('terms.hash_mismatch')).toBeNull()
  })
})

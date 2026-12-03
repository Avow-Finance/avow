import { keccak256 } from 'viem'
import { describe, expect, it } from 'vitest'
import { mandateVersion } from './eip712.js'
import { setupBuyerIn, setupCompletionJson } from './setup-approval.js'
import { CHAIN_ID, demoMandate, LOCK, newKey } from './test-helpers.js'
import type { FirstMandate } from './types.js'
import { toWire } from './wire.js'

describe("a setup completion's buyer's mandate", () => {
  it('names the transaction the key went on in by its hash, and reads back as a completion reads it', () => {
    const mandate = demoMandate(newKey().address, newKey().address) as FirstMandate
    const proof = {
      type: 'Mandate' as const,
      schemaVersion: mandateVersion(mandate),
      chainId: CHAIN_ID,
      lock: LOCK,
      message: mandate,
    }
    const transaction = '0x76f8aa01' as const
    const buyer = setupBuyerIn(proof, transaction)
    expect(buyer.keyAuthorizedIn).toBe(keccak256(transaction))
    expect(buyer.mandate.authorizedIn).toBe(keccak256(transaction))
    const read = setupCompletionJson.shape.buyer.safeParse(
      JSON.parse(JSON.stringify(toWire(buyer))),
    )
    expect(read.success).toBe(true)
    expect(read.data?.keyAuthorizedIn).toBe(keccak256(transaction))
    expect(read.data?.mandate.authorizedIn).toBe(keccak256(transaction))
  })
})

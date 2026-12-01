import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { MemoryChain } from './chain.js'
import { CHAIN_ID, id } from './test-helpers.js'

const ACCOUNT: Address = '0x00000000000000000000000000000000000000ac'
const KEY: Address = '0x00000000000000000000000000000000000000a1'
const TX: Hex = id('the transaction that put the key on')
const MANDATE: Hex = id('the mandate the key went on with')

describe("an agent's key on the in-memory chain", () => {
  it('reads a key the account never held as none', async () => {
    expect(await new MemoryChain(CHAIN_ID).agentKey(ACCOUNT, KEY, TX)).toBeNull()
  })

  it('reads a live key with its witness, for the transaction that put it on and no other', async () => {
    const chain = new MemoryChain(CHAIN_ID)
    const live = { active: true, expiry: null, witness: MANDATE }
    chain.setAgentKey(ACCOUNT, KEY, live, TX)
    expect(await chain.agentKey(ACCOUNT, KEY, TX)).toEqual(live)
    expect(await chain.agentKey(ACCOUNT, KEY, id('another transaction'))).toEqual({
      ...live,
      witness: null,
    })
  })

  it('reads an expired key as active with its expiry and its witness, which the caller compares', async () => {
    const chain = new MemoryChain(CHAIN_ID)
    const expired = { active: true, expiry: 1_000n, witness: MANDATE }
    chain.setAgentKey(ACCOUNT, KEY, expired, TX)
    expect(await chain.agentKey(ACCOUNT, KEY, TX)).toEqual(expired)
  })

  it('reads a revoked key as held and inactive, with no witness and no time left', async () => {
    const chain = new MemoryChain(CHAIN_ID)
    chain.setAgentKey(ACCOUNT, KEY, { active: true, expiry: null, witness: MANDATE }, TX)
    chain.revokeAgentKey(ACCOUNT, KEY)
    const revoked = { active: false, expiry: 0n, witness: null }
    expect(await chain.agentKey(ACCOUNT, KEY, TX)).toEqual(revoked)
    expect(await chain.agentKey(ACCOUNT, KEY, id('another transaction'))).toEqual(revoked)
  })

  it('keeps no witness or expiry for a key recorded as inactive, since the chain keeps none', async () => {
    const chain = new MemoryChain(CHAIN_ID)
    chain.setAgentKey(ACCOUNT, KEY, { active: false, expiry: null, witness: MANDATE }, TX)
    expect(await chain.agentKey(ACCOUNT, KEY, TX)).toEqual({
      active: false,
      expiry: 0n,
      witness: null,
    })
  })
})

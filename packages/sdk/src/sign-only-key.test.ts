import { type AvowDomain, dollars, type Mandate, mandateHash } from '@avow-finance/spec'
import { type Address, decodeFunctionData, keccak256, stringToHex } from 'viem'
import { Abis, Addresses } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { agentKeyTerms, authorizeKeyCall } from './agent-key.js'
import { RESERVE_SELECTOR } from './lock.js'
import { SignOnlyKeyRefused, signOnlyKeyTerms } from './sign-only-key.js'

const LOCK: Address = '0x00000000000000000000000000000000000010c4'
const TOKEN: Address = '0x20c0000000000000000000000000000000000001'
const KEY: Address = '0x0000000000000000000000000000000000000a9e'
const DOMAIN: AvowDomain = { chainId: 42431, verifyingContract: LOCK }

const mandate: Mandate = {
  mandateId: keccak256(stringToHex('mandate-1')),
  businessId: 'biz_buyer',
  agentId: 'agt_1',
  account: '0x0000000000000000000000000000000000000a11',
  agentKey: KEY,
  actions: ['reserve'],
  currency: 'USD',
  capPerCommitment: dollars(1000),
  capOpenReserves: dollars(2000),
  suppliers: ['biz_supplier'],
  categories: [],
  paymentLimits: [{ token: TOKEN, amount: dollars(5000), period: 86_400n }],
  approvalRule: { kind: 'always' },
  expiry: 1_900_000_000n,
  nonce: 1n,
}

/** What the account's root key would put on the chain, read back from the call it signs. */
function putOn(terms: ReturnType<typeof signOnlyKeyTerms>) {
  const call = authorizeKeyCall({ accessKeyAddress: KEY, keyType: 'secp256k1' }, terms)
  expect(call.to).toBe(Addresses.accountKeychain)
  const { functionName, args } = decodeFunctionData({ abi: Abis.accountKeychain, data: call.data })
  if (functionName !== 'authorizeKey') throw new Error(`Not a key authorization: ${functionName}`)
  const [key, , restrictions, witness] = args as unknown as [
    Address,
    number,
    {
      expiry: bigint
      enforceLimits: boolean
      limits: readonly unknown[]
      allowAnyCalls: boolean
      allowedCalls: readonly { target: Address }[]
    },
    string,
  ]
  return { key, restrictions, witness }
}

describe('a key that only signs', () => {
  it('can make no call, so it never reserves, cancels, approves a token or changes a key', () => {
    const { restrictions } = putOn(signOnlyKeyTerms(mandate, DOMAIN))
    expect(restrictions.allowAnyCalls).toBe(false)
    expect(restrictions.allowedCalls).toEqual([])
    // The same mandate gives an agent's own key both the token and the lock.
    const agent = agentKeyTerms(mandate, DOMAIN, { lock: LOCK, lockSelectors: [RESERVE_SELECTOR] })
    expect(putOn(agent).restrictions.allowedCalls.map((c) => c.target.toLowerCase())).toEqual([
      TOKEN,
      LOCK,
    ])
  })

  it('has its limits enforced as an empty list, so it pays no fee, whatever the mandate names', () => {
    const { restrictions } = putOn(signOnlyKeyTerms(mandate, DOMAIN))
    expect(restrictions.enforceLimits).toBe(true)
    expect(restrictions.limits).toEqual([])
  })

  it('ends with its mandate and carries its hash', () => {
    const { key, restrictions, witness } = putOn(signOnlyKeyTerms(mandate, DOMAIN))
    expect(key.toLowerCase()).toBe(KEY)
    expect(restrictions.expiry).toBe(1_900_000_000n)
    expect(witness).toBe(mandateHash(mandate, DOMAIN))
  })

  it.each([{ kind: 'never' }, { kind: 'above', amount: 0n }] as const)(
    'is refused under a mandate that lets a reserve through without a person, $kind',
    (approvalRule) => {
      expect(() => signOnlyKeyTerms({ ...mandate, approvalRule }, DOMAIN)).toThrow(
        SignOnlyKeyRefused,
      )
    },
  )

  it('is refused under a mandate that lets it cancel or start', () => {
    expect(() =>
      signOnlyKeyTerms({ ...mandate, actions: ['reserve', 'cancel', 'start'] }, DOMAIN),
    ).toThrow(/neither cancel nor start/)
  })
})

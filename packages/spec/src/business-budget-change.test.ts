import type { Address, Hex } from 'viem'
import { Account, P256 } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { API_REQUEST_MAX_VALIDITY } from './api-request.js'
import {
  type BusinessBudgetChange,
  businessBudgetChangeDigest,
  businessBudgetChangeOrderProblem,
  businessBudgetChangeProofProblem,
  businessBudgetChangeTypedData,
  type NewestBudgetChange,
  nextBudgetNumber,
  parseBusinessBudgetChange,
} from './business-budget-change.js'
import type { AvowDomain, Signed } from './eip712.js'
import { CHAIN_ID, DOMAIN, LOCK, NOW, newKey, OTHER_LOCK } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const site = { origin: 'https://testnet.avow.finance', rpId: 'testnet.avow.finance' }
const passkey = (o: Record<string, unknown> = {}, key = P256.randomPrivateKey()) =>
  Account.fromHeadlessWebAuthn(key, { rpId: site.rpId, origin: site.origin, ...o })
const rootKey = P256.randomPrivateKey()
const root = passkey({}, rootKey)
const ACCOUNT = root.address.toLowerCase() as Address

const change: BusinessBudgetChange = {
  businessId: 'biz_buyer',
  account: ACCOUNT,
  number: 1n,
  amount: 500_000_000n,
  expiry: NOW + 120n,
}
const removal: BusinessBudgetChange = { ...change, number: 2n, amount: null }

type Signer = { sign: (a: { hash: Hex }) => Promise<Hex> }
const signed = async (
  c = change,
  by: Signer = root,
  d: AvowDomain = DOMAIN,
): Promise<Signed<BusinessBudgetChange>> => ({
  type: 'BusinessBudgetChange',
  schemaVersion: MESSAGE_VERSIONS.BusinessBudgetChange,
  chainId: CHAIN_ID,
  lock: LOCK,
  message: c,
  signature: await by.sign({ hash: businessBudgetChangeDigest(c, d) }),
})

describe("a change to a business's budget", () => {
  it('signs every field, under the lock and the chain', () => {
    const digest = businessBudgetChangeDigest(change, DOMAIN)
    const changes: Partial<BusinessBudgetChange>[] = [
      { businessId: 'biz_other' },
      { account: LOCK },
      { number: 2n },
      { amount: 500_000_001n },
      { amount: null },
      { expiry: change.expiry + 1n },
    ]
    for (const c of changes) {
      expect(businessBudgetChangeDigest({ ...change, ...c }, DOMAIN)).not.toBe(digest)
    }
    const otherLock = { ...DOMAIN, verifyingContract: OTHER_LOCK }
    expect(businessBudgetChangeDigest(change, otherLock)).not.toBe(digest)
    expect(businessBudgetChangeDigest(change, { ...DOMAIN, chainId: 1 })).not.toBe(digest)
  })

  it('signs to one fixed digest, so a change to the signed form is noticed', () => {
    const fixed = { ...change, account: '0x00000000000000000000000000000000000a11ce' as const }
    expect(businessBudgetChangeDigest(fixed, DOMAIN)).toMatchInlineSnapshot(
      `"0xfc36f2a18c00aa1d8033537f97a8f55c196c4d07e6ea47e327983d491be11a5b"`,
    )
  })

  it('signs a removal as zero, and never signs a budget of zero, which would read as one', () => {
    expect(businessBudgetChangeTypedData(removal, DOMAIN).message.amount).toBe(0n)
    expect(() => businessBudgetChangeTypedData({ ...change, amount: 0n }, DOMAIN)).toThrow(
      RangeError,
    )
  })
})

describe('reading a change from JSON', () => {
  const where = { chainId: CHAIN_ID, lock: LOCK }
  const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))
  const reason = (json: unknown) => {
    const read = parseBusinessBudgetChange(json, where)
    return read.ok ? null : read.reason
  }

  it('reads back one that sets a budget and one that removes it', async () => {
    for (const c of [change, removal]) {
      const sound = await signed(c)
      expect(parseBusinessBudgetChange(wire(sound), where)).toEqual({ ok: true, value: sound })
    }
  })

  it('refuses another chain, lock, type or version', async () => {
    const json = wire(await signed())
    expect(reason({ ...json, chainId: CHAIN_ID + 1 })).toBe('message.wrong_chain')
    expect(reason({ ...json, lock: OTHER_LOCK })).toBe('message.wrong_contract')
    expect(reason({ ...json, type: 'SellerKeyRevocation' })).toBe('message.schema_unknown')
    expect(reason({ ...json, schemaVersion: '2' })).toBe('message.schema_unknown')
  })

  it('refuses a budget of zero, a change numbered zero, and a field missing or added', async () => {
    const json = wire(await signed())
    const { amount: _, ...unnamed } = json.message
    for (const message of [
      { ...json.message, amount: '0' },
      { ...json.message, number: '0' },
      { ...json.message, period: '86400' },
      unnamed,
    ]) {
      expect(reason({ ...json, message }), JSON.stringify(message)).toBe('message.invalid')
    }
  })
})

describe("whether a change is the business's own word", () => {
  const expected = { domain: DOMAIN, businessId: 'biz_buyer', account: root.address, site }
  const problem = businessBudgetChangeProofProblem

  it("takes the account's passkey on Avow's site, to set or remove", async () => {
    expect(problem(await signed(), expected)).toBeNull()
    expect(problem(await signed(removal), expected)).toBeNull()
  })

  it('refuses a bare key, another passkey, and the passkey on another site', async () => {
    const bare = newKey()
    const theirs = { ...change, account: bare.address.toLowerCase() as Address }
    expect(problem(await signed(theirs, bare), { ...expected, account: bare.address })).toBe(
      'passkey.required',
    )
    expect(problem(await signed(change, passkey()), expected)).toBe('passkey.credential_mismatch')
    const elsewhere = passkey({ origin: 'https://avow.example' }, rootKey)
    expect(problem(await signed(change, elsewhere), expected)).toBe('passkey.origin_mismatch')
  })

  it('refuses a change altered after it was signed, or signed under another lock', async () => {
    const sound = await signed()
    const raised = { ...sound, message: { ...change, amount: 900_000_000n } }
    expect(problem(raised, expected)).toBe('passkey.challenge_mismatch')
    const otherLock = await signed(change, root, { ...DOMAIN, verifyingContract: OTHER_LOCK })
    expect(problem(otherLock, expected)).toBe('passkey.challenge_mismatch')
    expect(problem({ ...sound, lock: OTHER_LOCK }, expected)).toBe('message.wrong_contract')
  })

  it('refuses one for another business or account, and one out of form', async () => {
    const sound = await signed()
    expect(problem(sound, { ...expected, businessId: 'biz_other' })).toBe('message.invalid')
    expect(problem(sound, { ...expected, account: LOCK })).toBe('message.invalid')
    for (const message of [null, { ...change, amount: 0n }, { ...change, extra: 1 }]) {
      expect(problem({ ...sound, message: message as never }, expected)).toBe('message.invalid')
    }
    expect(problem(null as never, expected)).toBe('message.invalid')
  })
})

describe('the order changes are taken in', () => {
  const inForce: NewestBudgetChange = { number: 4n, amount: 500_000_000n }
  const removed: NewestBudgetChange = { number: 4n, amount: null }
  const problem = businessBudgetChangeOrderProblem

  it('takes only the number after the newest, from 1, counting a removal', () => {
    expect(nextBudgetNumber(null)).toBe(1n)
    expect(nextBudgetNumber(inForce)).toBe(5n)
    expect(nextBudgetNumber(removed)).toBe(5n)
    expect(problem(change, null, NOW)).toBeNull()
    for (const newest of [inForce, removed]) {
      expect(problem({ ...change, number: 5n }, newest, NOW)).toBeNull()
      for (const number of [1n, 4n, 6n]) {
        expect(problem({ ...change, number }, newest, NOW)).toBe('business.budget_changed')
      }
    }
    expect(problem({ ...change, number: 2n }, null, NOW)).toBe('business.budget_changed')
  })

  it('removes only a budget in force', () => {
    const remove = { ...removal, number: 5n }
    expect(problem(remove, inForce, NOW)).toBeNull()
    expect(problem(remove, removed, NOW)).toBe('message.invalid')
    expect(problem({ ...removal, number: 1n }, null, NOW)).toBe('message.invalid')
  })

  it('refuses a change that has expired, or that stays good longer than a request may', () => {
    expect(problem(change, null, change.expiry - 1n)).toBeNull()
    expect(problem(change, null, change.expiry)).toBe('message.expired')
    const longest = { ...change, expiry: NOW + API_REQUEST_MAX_VALIDITY }
    expect(problem(longest, null, NOW)).toBeNull()
    expect(problem({ ...longest, expiry: longest.expiry + 1n }, null, NOW)).toBe(
      'message.validity_too_long',
    )
  })
})

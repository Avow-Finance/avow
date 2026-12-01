import { signForAccount, tempoKeychainCheck } from '@avow-finance/spec'
import { readAgentKey } from '@avow-finance/verifier'
import {
  type Address,
  ContractFunctionRevertedError,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { simulateContract } from 'viem/actions'
import { Abis, Account, Addresses } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { moderatoClient } from '../moderato.js'
import { loadBusinessItem } from './business-store.js'
import { liveKeys, lockCreatedIn } from './keys.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadAgentItem, memoryStore } from './store.js'
import { openKey } from './vault.js'

/**
 * Lowering the authority on Moderato, for the business Avow's sandbox registers for the run. In the
 * first test the new mandate revokes the old agent key, so only the new agent key is left. In the
 * second the verifier reads the revoked agent key as one the account held and revoked, the new key
 * as active, and a key the account never held as none.
 *
 * Moderato dropped admin keys at its T14 upgrade, so an account has one key that signs as the
 * account, its root key. The first test pins that too: the keychain refuses `authorizeAdminKey`, a
 * key that isn't the account's own address is no admin key, and the root key's signature still
 * verifies through `verifyKeychainAdmin`. Runs when AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'
const KEYCHAIN = Addresses.accountKeychain as Address
/** What Tempo's precompiles revert with for a selector they don't have. */
const UNKNOWN_SELECTOR = parseAbi(['error UnknownFunctionSelector(bytes4 selector)'])

/**
 * The run's business for one test, kept in memory, which says yes to every question and keeps what
 * it was asked. Each call to `business` sets it up at an authority, and a lower one signs a new
 * mandate that revokes every other key on the account.
 */
async function liveBusiness() {
  const store = memoryStore()
  await useSharedBusiness(store)
  const asked: string[] = []
  const prompts = {
    newPassphrase: async () => LIVE_PASSPHRASE,
    passphrase: async () => LIVE_PASSPHRASE,
    confirm: async (question: string, details: readonly string[] = []) => {
      asked.push([question, ...details].join(' '))
      return true
    },
  }
  const business = (authority: number) =>
    prepareSandboxBusiness({
      config: {
        name: 'Revocation Live Test',
        authority,
        dailyLimit: 1000,
        suppliers: [LIVE_SUPPLIER],
      },
      prompts,
      store,
      session: null,
      log: () => {},
    })
  return { store, asked, business }
}

describe.skipIf(!live)('revocation on Moderato', () => {
  it(
    'revokes the old agent key when the authority goes down, on an account whose root key is its one key',
    async () => {
      const { store, asked, business } = await liveBusiness()
      expect((await business(500)).signed).toBe(true)
      const before = await loadAgentItem(store)
      const item = await loadBusinessItem(store)
      if (!before || !item?.business) throw new Error('The business has no agent')
      const client = moderatoClient()
      const root = Account.fromSecp256k1(await openKey(item.key, LIVE_PASSPHRASE, item.account))
      // The key a business would once have made an admin key of its account.
      const other = privateKeyToAccount(generatePrivateKey())
      const isAdmin = (key: Address) =>
        client.readContract({
          address: KEYCHAIN,
          abi: Abis.accountKeychain,
          functionName: 'isAdminKey',
          args: [root.address, key],
        })
      // The keychain no longer has `authorizeAdminKey`, so the root key's own call is refused,
      // with the selector it doesn't know.
      const authorize = {
        abi: [...Abis.accountKeychain, ...UNKNOWN_SELECTOR],
        functionName: 'authorizeAdminKey',
        args: [other.address, 0, keccak256(toHex('revocation-live-test'))],
      } as const
      const refused = await simulateContract(client, {
        account: root.address,
        address: KEYCHAIN,
        ...authorize,
      }).then(
        () => null,
        (error: { walk?: (is: (e: unknown) => boolean) => unknown }) =>
          error.walk?.((e) => e instanceof ContractFunctionRevertedError) ?? error,
      )
      expect(refused).toBeInstanceOf(ContractFunctionRevertedError)
      expect((refused as ContractFunctionRevertedError).data).toMatchObject({
        errorName: 'UnknownFunctionSelector',
        args: [encodeFunctionData(authorize).slice(0, 10)],
      })
      // Only the account's own address reads as its admin key, so no other key signs as it.
      expect(await isAdmin(other.address)).toBe(false)
      expect(await isAdmin(root.address)).toBe(true)
      // The root key's signature still verifies through Tempo's `verifyKeychainAdmin`, which is
      // the check the lock makes, and another key's signature for the account doesn't.
      const digest = keccak256(toHex(`revocation-live-test ${Date.now()}`))
      const signedBy = async (key: Parameters<typeof signForAccount>[2]) =>
        tempoKeychainCheck(client)({
          signer: root.address,
          digest,
          signature: await signForAccount(root.address, digest, key),
        })
      expect(await signedBy(root)).toBe(true)
      expect(await signedBy(other)).toBe(false)

      expect((await business(100)).signed).toBe(true)
      expect(asked.at(-1)).toMatch(
        /^Sign a new mandate .* It revokes every other key on the account/,
      )
      const after = await loadAgentItem(store)
      if (!after) throw new Error('The business has no agent after the change')
      const old = await client.readContract({
        address: KEYCHAIN,
        abi: Abis.accountKeychain,
        functionName: 'getKey',
        args: [root.address, before.mandate.message.agentKey],
      })
      expect(old.isRevoked).toBe(true)
      const since = await lockCreatedIn({
        client,
        factory: item.business.factory,
        account: root.address,
        lock: item.business.lock,
      })
      expect(await liveKeys(client, root.address, since)).toEqual([
        getAddress(after.mandate.message.agentKey),
      ])
    },
    15 * 60_000,
  )

  it(
    'reads the revoked agent key as held and inactive, apart from a key the account never held',
    async () => {
      const { store, business } = await liveBusiness()
      expect((await business(500)).signed).toBe(true)
      const before = await loadAgentItem(store)
      expect((await business(100)).signed).toBe(true)
      const after = await loadAgentItem(store)
      const item = await loadBusinessItem(store)
      if (!before || !after || !item) throw new Error('The business has no agent')
      const client = moderatoClient()
      const old = await client.readContract({
        address: KEYCHAIN,
        abi: Abis.accountKeychain,
        functionName: 'getKey',
        args: [item.account, before.mandate.message.agentKey],
      })
      // Moderato clears a revoked key's record down to its revoked mark, id and all, which is the
      // shape the verifier's unit test reads.
      expect(old.isRevoked).toBe(true)
      expect(isAddressEqual(old.keyId, zeroAddress)).toBe(true)
      const read = (key: Address, authorizedIn = before.keyAuthorizedIn) =>
        readAgentKey(client, item.account, key, authorizedIn)
      // Nothing is left of its expiry either, which is what the in-memory chain answers too.
      expect(await read(before.mandate.message.agentKey)).toEqual({
        active: false,
        expiry: 0n,
        witness: null,
      })
      expect(await read(after.mandate.message.agentKey, after.keyAuthorizedIn)).toMatchObject({
        active: true,
      })
      expect(await read(privateKeyToAccount(generatePrivateKey()).address)).toBeNull()
    },
    15 * 60_000,
  )
})

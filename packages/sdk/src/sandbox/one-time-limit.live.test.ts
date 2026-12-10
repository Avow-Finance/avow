import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeFunctionData, erc20Abi } from 'viem'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { agentRequestKey, httpAvowApi } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { fileStore } from '../node/platform.js'
import { SendError, sendOwn, sendSponsored } from '../send.js'
import { keyLeftToday, Refusal, sandboxAgent } from './agent.js'
import { loadSandboxDeployment } from './deployment.js'
import { LOOP_RESOURCE } from './loop.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadAgentItem } from './store.js'

/**
 * On Moderato, an agent key with a one-time limit of exactly one reserve, the limit a setup that
 * approves one booking gives its key. The reserve lands with Avow's relay paying the fee, which
 * leaves the limit at zero, and then nothing more moves: Avow refuses a second booking as over the
 * key's payment limit, and the keychain refuses the key's next approval to the lock with
 * `SpendingLimitExceeded` whoever pays its fee. The mandate's caps sit well above the reserve, so
 * neither refusal is the lock's cap at work. Runs when AVOW_LIVE_TEMPO=1.
 *
 * A setup that carries a booking isn't run here, since its approval needs a passkey on Avow's site
 * and its reserve path runs in Avow's API, which the API's route tests cover against Postgres.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'
const RESERVE = 2
/** The mandate's caps, above the reserve and above both bookings together. */
const CAP = 5

describe.skipIf(!live)('a one-time limit of exactly one reserve, on Moderato', () => {
  it(
    'lets the key fund that reserve through the relay once, and refuses the next',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-one-time-live-'))
      const store = fileStore(join(dir, '.avow'))
      await useSharedBusiness(store)
      await prepareSandboxBusiness({
        config: {
          name: 'One-time Limit Live Test',
          authority: CAP,
          oneTimeLimit: RESERVE,
          suppliers: [LIVE_SUPPLIER],
        },
        prompts: {
          newPassphrase: async () => LIVE_PASSPHRASE,
          passphrase: async () => LIVE_PASSPHRASE,
          confirm: async () => true,
        },
        store,
        session: null,
        log: () => {},
      })
      const item = await loadAgentItem(store)
      if (!item) throw new Error('the folder holds an agent')
      const deployment = await loadSandboxDeployment(SANDBOX_SCREEN_URL, fetch)
      const client = moderatoClient(deployment.rpcUrl)
      const account = item.business.account
      const key = Account.fromSecp256k1(item.agentKey, { access: account })
      const left = () => keyLeftToday(client, account, key.accessKeyAddress, deployment.token)
      expect(item.mandate.message.paymentLimits).toEqual([
        { token: deployment.token, amount: BigInt(RESERVE) * 1_000_000n, period: 0n },
      ])
      expect(await left()).toBe(BigInt(RESERVE) * 1_000_000n)

      // The one reserve, funded by the key with Avow's relay paying the fee, which is the SDK's only
      // way to send it.
      const agent = await sandboxAgent({ store })
      const booking = { supplier: LIVE_SUPPLIER.id, resource: LOOP_RESOURCE, reserve: RESERVE }
      const booked = await agent.book(booking)
      expect(booked.commitment.reservedIn).toMatch(/^0x[0-9a-f]{64}$/)
      expect(await left()).toBe(0n)

      expect(item.mandate.message.capOpenReserves).toBe(BigInt(CAP) * 1_000_000n)

      // Avow counts what it approved over the key's whole life, so it refuses a second booking as
      // over the key's payment limit. The lock would hold both reserves within its cap, so the
      // cap isn't what refuses.
      const second = await agent.book({ ...booking, reserve: 1 }).catch((e: unknown) => e)
      expect(second).toBeInstanceOf(Refusal)
      expect(second).toMatchObject({ code: 'mandate.over_payment_limit', layer: 'avow' })
      expect(await left()).toBe(0n)

      // The chain refuses the key's next approval to the lock, sponsored or self-paid, since the
      // limit never refills.
      const approve = {
        to: deployment.token,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [item.business.lock, 1n],
        }),
      }
      const avow = httpAvowApi({
        baseUrl: deployment.apiUrl,
        key: agentRequestKey(key),
        domain: { chainId: deployment.chainId, verifyingContract: item.business.lock },
      })
      const sponsored = await sendSponsored({
        client,
        account: key,
        calls: [approve],
        sponsor: (transaction) => avow.sponsor(transaction),
      }).catch((e: unknown) => e)
      expect(sponsored).toBeInstanceOf(SendError)
      const own = await sendOwn({ client, account: key, calls: [approve] }).catch((e: unknown) => e)
      expect(own).toBeInstanceOf(SendError)
      // Both are the keychain's refusal, read through the error's causes.
      expect(keychainSaid(sponsored)).toBe(true)
      expect(keychainSaid(own)).toBe(true)
      console.log(
        'second approval refused:',
        (sponsored as SendError).message,
        '|',
        (own as SendError).message,
      )
      expect(await left()).toBe(0n)
    },
    10 * 60_000,
  )
})

/** Whether `SpendingLimitExceeded`, the keychain's refusal, shows anywhere in an error's causes. */
function keychainSaid(error: unknown): boolean {
  let e: unknown = error
  for (let i = 0; i < 8 && e instanceof Error; i++) {
    if (/SpendingLimitExceeded/.test(e.message)) return true
    e = e.cause
  }
  return false
}

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  COMPUTE_CATEGORY,
  newPurchaseId,
  type ReasonCode,
  TESTNET_DEMO_PROFILE,
} from '@avow-finance/spec'
import { encodeFunctionData, erc20Abi } from 'viem'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { LIVE_PASSPHRASE, LIVE_SUPPLIER } from '../../../../scripts/live/shared-business.mjs'
import { createAgent } from '../agent.js'
import type { AvowApi } from '../avow-api.js'
import { agentRequestKey, httpAvowApi } from '../http.js'
import { moderatoClient, moderatoUsdToken } from '../moderato.js'
import { fileStore } from '../node/platform.js'
import { SendError, sendOwn, sendSponsored } from '../send.js'
import { keyLeftToday, Refusal, sandboxAgent } from './agent.js'
import { loadSandboxDeployment } from './deployment.js'
import { LOOP_RESOURCE } from './loop.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadAgentItem } from './store.js'
import { connectSupplier } from './suppliers.js'
import { sandboxTerms } from './terms.js'

/**
 * On Moderato, an agent key with a one-time limit of exactly one reserve, the limit a setup that
 * approves one booking gives its key. The reserve lands with Avow's relay paying the fee, which
 * leaves the limit at zero, and then nothing more moves. Each layer refuses a second booking on its
 * own: the SDK reads what's left of the limit from the keychain before it signs, Avow refuses the
 * same booking sent past the SDK's check as over the key's payment limit, and the keychain refuses
 * the key's next approval to the lock with `SpendingLimitExceeded` whoever pays its fee. The
 * mandate's caps sit well above the reserve, so no refusal is the lock's cap at work. Runs when
 * AVOW_LIVE_TEMPO=1.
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

      // The SDK reads what's left of the one-time limit from the keychain and refuses a second
      // booking before it signs anything. The lock would hold both reserves within its cap, so the
      // cap isn't what refuses.
      const second = await agent
        .book({ ...booking, reserve: 1, newPurchase: newPurchaseId() })
        .catch((e: unknown) => e)
      expect(second).toBeInstanceOf(Refusal)
      expect(second).toMatchObject({ code: 'keychain.over_one_time_limit', layer: 'keychain' })
      expect(await left()).toBe(0n)

      const avow = httpAvowApi({
        baseUrl: deployment.apiUrl,
        key: agentRequestKey(key),
        domain: { chainId: deployment.chainId, verifyingContract: item.business.lock },
      })

      // Avow counts what it approved over the key's whole life, so the same second booking, sent
      // through the core agent with no keychain read in front of it, reaches Avow and is refused
      // there as over the key's payment limit. Nothing is sent to the chain.
      const avowAnswers: (ReasonCode | 'approved')[] = []
      const watched = {
        ...avow,
        approveReserve: async (request) => {
          const answer = await avow.approveReserve(request)
          avowAnswers.push(answer.ok ? 'approved' : answer.reason)
          return answer
        },
      } satisfies AvowApi
      const core = createAgent({
        client,
        key,
        mandate: item.mandate,
        token: moderatoUsdToken(deployment.token),
        profile: TESTNET_DEMO_PROFILE,
        avow: watched,
        send: async () => {
          throw new Error("Avow approved a reserve past the key's one-time limit")
        },
      })
      const supplier = item.suppliers.find((s) => s.id === LIVE_SUPPLIER.id)
      if (!supplier) throw new Error('the folder reaches the live supplier')
      const past = await core.book({
        supplier: await connectSupplier(supplier, fetch),
        category: COMPUTE_CATEGORY,
        terms: sandboxTerms({
          deployment,
          resource: LOOP_RESOURCE,
          reserve: 1_000_000n,
          now: BigInt(Math.floor(Date.now() / 1000)),
        }),
      })
      expect(past).toMatchObject({ ok: false, reason: 'mandate.over_payment_limit' })
      expect(avowAnswers).toEqual(['mandate.over_payment_limit'])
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

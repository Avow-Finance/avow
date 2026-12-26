import {
  type AvowDomain,
  type FirmQuoteOptIn,
  type FirmQuoteOptInStanding,
  firmQuoteOptInProblem,
  type Signed,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { firmQuoteOptInSentence } from '../node/listen.js'
import {
  type FirmQuoteOptInDeps,
  sendFirmQuoteOptIn,
  syncFirmQuoteOptIn,
} from './firm-quote-opt-in.js'
import { memoryStore, type SandboxStore } from './store.js'

const DOMAIN: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000010c4',
}
const BUSINESS = `sandbox-${'7a'.repeat(20)}`
const NOW = 1_800_000_000n

/** An Avow that keeps the newest opt-in it's sent and checks each as the API does. */
function avow(o: { absent?: boolean } = {}) {
  const sent: Signed<FirmQuoteOptIn>[] = []
  let kept: Signed<FirmQuoteOptIn> | null = null
  return {
    sent,
    kept: () => kept,
    post: async (
      optIn: Signed<FirmQuoteOptIn>,
      key: string,
    ): Promise<FirmQuoteOptInStanding | null> => {
      if (o.absent) return null
      sent.push(optIn)
      const problem = await firmQuoteOptInProblem(optIn, {
        domain: DOMAIN,
        businessId: BUSINESS,
        signingKey: key as `0x${string}`,
        now: NOW + 3600n,
      })
      if (problem) throw new Error(problem)
      if (kept && optIn.message.signedAt <= kept.message.signedAt) throw new Error('stale')
      kept = optIn
      return { answers: optIn.message.answers, kept }
    },
  }
}

function seller(store: SandboxStore, server: ReturnType<typeof avow>, now = () => NOW) {
  const account = privateKeyToAccount(generatePrivateKey())
  const deps: FirmQuoteOptInDeps = {
    businessId: BUSINESS,
    store,
    signing: { address: account.address, sign: (p) => account.sign(p) },
    domain: DOMAIN,
    post: (optIn) => server.post(optIn, account.address),
    now,
  }
  return deps
}

describe("the seller's signed firm quote opt-in", () => {
  it('signs an opt-in Avow keeps, and a withdrawal signed later takes its place', async () => {
    const store = memoryStore()
    const server = avow()
    const deps = seller(store, server)
    const on = await sendFirmQuoteOptIn(deps, true)
    expect(on).toEqual({ kind: 'kept', standing: { answers: true, kept: server.sent[0] } })
    // Sent in the same second, the withdrawal is still signed later, so Avow takes it.
    const off = await sendFirmQuoteOptIn(deps, false)
    expect(off.kind).toBe('kept')
    expect(server.kept()?.message).toMatchObject({ answers: false, signedAt: NOW + 1n })
    expect(firmQuoteOptInSentence(on)).toContain('routes firm quote asks')
    // Testnet routes a business's asks too, so the line names no deployment that leaves them out.
    expect(firmQuoteOptInSentence(on)).toMatch(/for such a business up to ten minutes\.$/)
    expect(firmQuoteOptInSentence(off)).toContain('withdrew')
  })

  it("follows the agent's policy: on when it answers, withdrawn when it stops, silent when it never did", async () => {
    const store = memoryStore()
    const server = avow()
    const deps = seller(store, server)
    expect(await syncFirmQuoteOptIn(store, () => deps, {})).toBeNull()
    expect(server.sent).toHaveLength(0)
    await syncFirmQuoteOptIn(store, () => deps, { firmQuotes: true })
    expect(server.kept()?.message.answers).toBe(true)
    await syncFirmQuoteOptIn(store, () => deps, { firmQuotes: false })
    expect(server.kept()?.message.answers).toBe(false)
    // Withdrawn once, a policy that still doesn't answer sends nothing more.
    expect(await syncFirmQuoteOptIn(store, () => deps, {})).toBeNull()
    expect(server.sent).toHaveLength(2)
  })

  it('needs no signing key when there is nothing to withdraw', async () => {
    const store = memoryStore()
    const step = await syncFirmQuoteOptIn(
      store,
      () => {
        throw new Error('no signing key')
      },
      {},
    )
    expect(step).toBeNull()
  })

  it('keeps no note when the sandbox carries no firm quote asks, and says so', async () => {
    const store = memoryStore()
    const deps = seller(store, avow({ absent: true }))
    const step = await sendFirmQuoteOptIn(deps, true)
    expect(step).toEqual({ kind: 'unavailable' })
    expect(await store.read('firm-quote-opt-in')).toBeNull()
    expect(firmQuoteOptInSentence(step)).toContain('carries no firm quote asks')
  })

  it("says Avow routes nothing when it keeps the opt-in but the key isn't the registered one", () => {
    const kept = { message: { answers: true } } as Signed<FirmQuoteOptIn>
    const line = firmQuoteOptInSentence({ kind: 'kept', standing: { answers: false, kept } })
    expect(line).toContain('routes no firm quote asks here')
  })
})

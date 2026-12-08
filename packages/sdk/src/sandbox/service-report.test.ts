import {
  dollars,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  TESTNET_DEMO_PROFILE,
} from '@avow-finance/spec'
import {
  type LockedBacking,
  MemoryChain,
  REPORT_ABI,
  type ReportConfig,
} from '@avow-finance/verifier'
import { decodeFunctionData, type Hex, keccak256, stringToHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signingRequestKey } from '../http.js'
import type { Call } from '../lock.js'
import { ReportRefusal } from '../report.js'
import { SendError } from '../send.js'
import { quoteService } from '../service/quote.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import type { SandboxStore } from './store.js'
import { loadSupplierItem } from './supplier-key.js'

/** The chain as these tests have it, which the mocked context reports against. */
const NOW = 1_800_000_000n
const FREE_CANCEL_BY = NOW + 600n
const DELIVER_BY = NOW + 1800n
const CHARGE_DEADLINE = NOW + 90_000n
const LATE_MOST = dollars(2)
const NO_SHOW_MOST = dollars(5)
const HASH: Hex = keccak256(stringToHex('the report transaction'))
const COMMITMENT: Hex = keccak256(stringToHex('the commitment'))
const ORDER = 'a7'.repeat(16)

let chain: MemoryChain
let clock: { now: bigint; finalized: bigint }
let sent: Call[]
let sendDoes: 'land' | 'unknown'
/** The signing key the lock holds for the commitment, the seller's own unless a test says not. */
let lockSigner: Hex | null

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
// A report goes to the chain, so the tests stand in for the reader, the clock and the send.
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => {
      const context = await real.mailboxContext(o)
      return {
        ...context,
        reporting: () => {
          const { signing } = context.needSupplier()
          const config: ReportConfig = {
            chainId: deployment.chainId,
            signingKey: signing.address,
            acceptedTokens: [],
          }
          if (lockSigner === null) setLock({ supplierSigner: signing.address })
          return {
            config,
            chain,
            signingKey: signing,
            send: async (
              call: Call,
              onSent: (hash: Hex, validBefore: bigint | null) => unknown,
            ) => {
              sent.push(call)
              await onSent(HASH, clock.now + 25n)
              if (sendDoes === 'unknown') {
                throw new SendError('the node went quiet', 'unknown', {
                  hashes: [HASH],
                  signings: 1,
                })
              }
              const before = (await chain.backing(LOCK, COMMITMENT, 'buyer')) as LockedBacking
              setLock({ hasReport: true, reportCount: before.reportCount + 1 })
              return { status: 'success' as const }
            },
            chainTime: async () => clock.now,
            finalizedTime: async () => clock.finalized,
          }
        },
      }
    },
  }
})

const { sandboxServices } = await import('./services.js')
const { folderLedger } = await import('./service-report.js')

const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const HOUR = 3600n

const offer: ServiceOfferVersion = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(10),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: HOUR,
    maxPerBooking: 1,
    dailyCapacity: 5,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 24n * HOUR },
  },
  supplier: SELLER,
}

const buyer = {
  businessId: BUYER,
  account: LOCK,
  lock: LOCK,
  chainId: deployment.chainId,
  mandateHash: `0x${'cd'.repeat(32)}` as Hex,
}

const base: LockedBacking = {
  state: 'accepted',
  token: deployment.token,
  amount: NO_SHOW_MOST,
  held: NO_SHOW_MOST,
  payee: LOCK,
  supplier: LOCK,
  supplierSigner: LOCK,
  freeCancelBy: FREE_CANCEL_BY,
  acceptBy: NOW,
  chargeDeadline: CHARGE_DEADLINE,
  contestWindow: 600n,
  releaseDate: CHARGE_DEADLINE,
  charges: [
    { kind: 'lateCancellation', most: LATE_MOST, earliest: FREE_CANCEL_BY },
    { kind: 'noShow', most: NO_SHOW_MOST, earliest: DELIVER_BY },
  ],
  day90SupplierShareBps: 0,
  arbiter: LOCK,
  termsHash: `0x${'11'.repeat(32)}`,
  mandateHash: buyer.mandateHash,
  approvalHash: `0x${'22'.repeat(32)}`,
  fundingKey: LOCK,
  reportCount: 0,
  reportKind: null,
  reportAmount: 0n,
  hasReport: false,
  contested: false,
  chargeStart: 0n,
  pausedAt: 0n,
  hasRuling: false,
}

let lockNow: LockedBacking
function setLock(change: Partial<LockedBacking>) {
  lockNow = { ...lockNow, ...change }
  chain.setBacking(LOCK, COMMITMENT, 'buyer', lockNow)
}

/** The order as Avow's mailbox answers it, accepted unless a test changes it. */
async function orderOf(
  store: SandboxStore,
  change: (o: Record<string, unknown>) => void = () => {},
) {
  const supplier = await loadSupplierItem(store)
  if (!supplier) throw new Error('the folder sells nothing')
  const request = {
    orderId: ORDER,
    commitmentId: COMMITMENT,
    offer,
    quantity: 1,
    builtAt: NOW,
    expiry: NOW + 300n,
  }
  const quote = await quoteService({
    order: request,
    buyer,
    supplier: supplier.profile,
    signingKey: signingRequestKey(privateKeyToAccount(supplier.signingKey)),
    settlement: { arbiter: deployment.arbiter, day90SupplierShareBps: 0 },
    expiry: NOW + 120n,
    sellerMandate: null,
  })
  const order = wire({
    ...request,
    buyer,
    requestedAt: NOW,
    status: 'accepted',
    quote,
    reserve: { fundedIn: `0x${'aa'.repeat(32)}`, amount: NO_SHOW_MOST, acceptBy: NOW + 600n },
    acceptedIn: `0x${'bb'.repeat(32)}`,
  })
  change(order)
  return order
}

async function seller(change?: (o: Record<string, unknown>) => void) {
  const { store } = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [],
    categories: [SERVICE_CATEGORY],
  })
  const order = await orderOf(store, change)
  // The lock holds the commitment under the terms the order agreed.
  setLock({ termsHash: (order.quote as { agreement: { termsHash: Hex } }).agreement.termsHash })
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.serviceOrder(ORDER)) return json(order)
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return { services: await sandboxServices({ store, fetch }), store }
}

const kept = async (store: SandboxStore) => JSON.parse((await store.read('reports')) ?? '{}')

beforeEach(() => {
  chain = new MemoryChain(deployment.chainId)
  chain.setLock(LOCK, {
    fromFactory: true,
    account: LOCK,
    token: deployment.token,
    timing: TESTNET_DEMO_PROFILE.lockTiming,
  })
  lockNow = base
  lockSigner = null
  chain.setBacking(LOCK, COMMITMENT, 'buyer', lockNow)
  clock = { now: FREE_CANCEL_BY + 60n, finalized: FREE_CANCEL_BY + 60n }
  sent = []
  sendDoes = 'land'
})

describe("a selling agent's report of a charge", () => {
  it('files a late-cancellation charge for the most the terms allow and keeps it in the folder', async () => {
    const { services, store } = await seller()
    const report = await services.report({ orderId: ORDER, kind: 'lateCancellation' })
    expect(report).toEqual({
      orderId: ORDER,
      commitmentId: COMMITMENT,
      lock: LOCK.toLowerCase(),
      kind: 'lateCancellation',
      amount: LATE_MOST,
      reportNumber: 1,
      transaction: HASH,
    })
    expect(sent).toHaveLength(1)
    const [m] = decodeFunctionData({ abi: REPORT_ABI, data: (sent[0] as Call).data }).args
    expect(m.commitmentId).toBe(COMMITMENT)
    expect(m.amount).toBe(LATE_MOST)
    expect(m.kind).toBe(0)
    const { reports } = await kept(store)
    expect(reports).toHaveLength(1)
    expect(reports[0].sent.hash).toBe(HASH)
    // Nothing the call answers or keeps holds the signing key.
    const supplier = await loadSupplierItem(store)
    expect(JSON.stringify(reports)).not.toContain(supplier?.signingKey.slice(2))
    expect(JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? `${v}` : v))).not.toContain(
      supplier?.signingKey.slice(2),
    )
  })

  it('files a no-show charge for a smaller amount once delivery is due', async () => {
    const { services } = await seller()
    clock = { now: DELIVER_BY + 60n, finalized: DELIVER_BY + 60n }
    const report = await services.report({
      orderId: ORDER,
      kind: 'noShow',
      amount: dollars(1),
    })
    expect(report).toMatchObject({ kind: 'noShow', amount: dollars(1), transaction: HASH })
  })

  it('never sends a report twice once one has landed', async () => {
    const { services } = await seller()
    await services.report({ orderId: ORDER, kind: 'lateCancellation' })
    const again = await services.report({ orderId: ORDER, kind: 'lateCancellation' })
    expect(again).toMatchObject({ reportNumber: 1, transaction: null })
    expect(sent).toHaveLength(1)
  })

  it('sends nothing while a report it sent may still land', async () => {
    const { services } = await seller()
    sendDoes = 'unknown'
    await expect(services.report({ orderId: ORDER, kind: 'lateCancellation' })).rejects.toThrow(
      'the node went quiet',
    )
    sendDoes = 'land'
    await expect(services.report({ orderId: ORDER, kind: 'lateCancellation' })).rejects.toThrow(
      'may still land',
    )
    expect(sent).toHaveLength(1)
    // Once the finalized chain has passed its window without it, a new report goes.
    clock = { now: clock.now + 60n, finalized: clock.now + 60n }
    const report = await services.report({ orderId: ORDER, kind: 'lateCancellation' })
    expect(report.transaction).toBe(HASH)
    expect(sent).toHaveLength(2)
  })

  it('keeps one report to a commitment whatever case its id is written in', async () => {
    const { store } = await seller()
    const ledger = folderLedger(store)
    const filed = {
      commitmentId: COMMITMENT.toUpperCase().replace('0X', '0x') as Hex,
      reportNumber: 1,
      kind: 'lateCancellation' as const,
      amount: LATE_MOST,
      note: 'a note',
      evidenceHash: keccak256(stringToHex('a note')),
    }
    await ledger.putReport(filed)
    await ledger.putReport({ ...filed, sent: { hash: HASH, validBefore: NOW } })
    expect((await kept(store)).reports).toHaveLength(1)
    expect((await ledger.report(COMMITMENT))?.sent?.hash).toBe(HASH)
  })

  it('needs the signing key a seller connects with', async () => {
    const { store } = await folderWithAgent(BUYER, {
      suppliers: [SELLER],
      categories: [SERVICE_CATEGORY],
    })
    const fetch = (async () => json(wire(deployment))) as unknown as typeof globalThis.fetch
    const services = await sandboxServices({ store, fetch })
    await expect(services.report({ orderId: ORDER, kind: 'lateCancellation' })).rejects.toThrow(
      'no signing key',
    )
  })
})

describe('a report refused before anything is signed', () => {
  const refused = async (
    p: Promise<unknown>,
    reason: string,
    store: SandboxStore,
  ): Promise<void> => {
    const error = await p.then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(ReportRefusal)
    expect((error as ReportRefusal).reason).toBe(reason)
    expect(sent).toEqual([])
    expect(await store.read('reports')).toBeNull()
  }

  it('for an order not yet accepted', async () => {
    const { services, store } = await seller((o) => {
      o.status = 'reserved'
      delete o.acceptedIn
    })
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'order.out_of_step',
      store,
    )
  })

  it("for another business's sale", async () => {
    const { services, store } = await seller((o) => {
      ;(o.offer as Record<string, unknown>).supplier = 'sandbox-other'
      ;(o.quote as { agreement: Record<string, unknown> }).agreement.supplierBusinessId =
        'sandbox-other'
    })
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'order.supplier_mismatch',
      store,
    )
  })

  it('for an order whose agreement names another commitment', async () => {
    const { services, store } = await seller((o) => {
      ;(o.quote as { agreement: Record<string, unknown> }).agreement.commitmentId =
        `0x${'ef'.repeat(32)}`
    })
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'order.commitment_mismatch',
      store,
    )
  })

  it('for a commitment the lock holds under other terms than the order agreed', async () => {
    const { services, store } = await seller()
    setLock({ termsHash: `0x${'33'.repeat(32)}` })
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'reference.commitment_mismatch',
      store,
    )
  })

  it('for a commitment the lock holds for another signing key', async () => {
    const { services, store } = await seller()
    lockSigner = privateKeyToAccount(generatePrivateKey()).address
    setLock({ supplierSigner: lockSigner })
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'chain.supplier_mismatch',
      store,
    )
  })

  it('for a kind of charge the agreed terms carry none of', async () => {
    const { services, store } = await seller()
    setLock({ charges: base.charges.filter((c) => c.kind === 'lateCancellation') })
    clock = { now: DELIVER_BY + 60n, finalized: DELIVER_BY + 60n }
    await refused(
      services.report({ orderId: ORDER, kind: 'noShow' }),
      'report.kind_not_allowed',
      store,
    )
  })

  it('for an amount over what the terms allow', async () => {
    const { services, store } = await seller()
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation', amount: LATE_MOST + 1n }),
      'report.amount_invalid',
      store,
    )
  })

  it('before the terms let the charge be reported', async () => {
    const { services, store } = await seller()
    await refused(services.report({ orderId: ORDER, kind: 'noShow' }), 'report.too_early', store)
  })

  it('once the charge deadline has passed', async () => {
    const { services, store } = await seller()
    clock = { now: CHARGE_DEADLINE, finalized: CHARGE_DEADLINE }
    await refused(
      services.report({ orderId: ORDER, kind: 'lateCancellation' }),
      'commitment.ended',
      store,
    )
  })
})

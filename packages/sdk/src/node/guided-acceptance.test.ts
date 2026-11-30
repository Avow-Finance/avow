import {
  digestOf,
  dollars,
  parseServiceQuote,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type Signed,
  sellerMandateHash,
  sellerMandateTermsJson,
  sellerMandateTypedData,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256, recoverAddress, stringToHex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK } from '../test/sandbox-business.js'

// Tempo's verifier is asked whether the business account signed a digest, which for a secp256k1
// root key is whether the signature recovers to the account.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck:
    () =>
    async ({ signer, digest, signature }: { signer: Address; digest: Hex; signature: Hex }) =>
      (await recoverAddress({ hash: digest, signature })).toLowerCase() === signer.toLowerCase(),
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))

const { sandboxServices } = await import('../sandbox/services.js')
const { sandboxMailbox } = await import('../sandbox/mailbox.js')
const { runListener } = await import('./listen.js')

/**
 * The acceptance test for guided setup. A connected agent that has never sold anything skips
 * seller setup and attempts one sale, by listening with an order already waiting. Avow holds
 * seller's mandates and none for its key.
 */

const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const ID = 'ab'.repeat(16)
const HOUR = 3600n
const id = (word: string): Hex => keccak256(stringToHex(word))

/** Transcription at $50 a unit, published with `offer publish` and no seller setup. */
const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 4,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
} as const

/** What a developer types at guided setup's questions, in the order it asks them. */
const ANSWERS = {
  sells: 'item',
  lowest_price: '40',
  most_outstanding: '2000',
  horizon_hours: '48',
  ends: '2029-12-31',
  buyers: 'any',
  decides: 'agent',
  may_bargain: '',
}

const until = async (what: () => boolean, tries = 400) => {
  for (let i = 0; i < tries && !what(); i += 1) await new Promise((r) => setTimeout(r, 5))
  if (!what()) throw new Error('what the test waits for never came')
}

/** A selling agent's folder with one offer published, one order waiting, and Avow as it answers. */
async function attempt(o: { routeAbsent?: boolean; answers?: Partial<typeof ANSWERS> } = {}) {
  const { store, root } = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  let mandate: SellerMandate | null = null
  let request: { ask: Record<string, unknown>; status: Record<string, unknown> } | null = null
  let order: Record<string, unknown> | null = null
  const posted: { path: string; body: Record<string, unknown> }[] = []
  const held = () => ({ id: ID, businessId: SELLER, agentKey: `0x${'11'.repeat(20)}` })
  const asRequest = () => ({
    ...held(),
    requestedAt: '1800000000',
    expiresAt: '1800086400',
    ...request?.ask,
    status: request?.status,
    basis: { sellerMandate: null },
  })
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    posted.push({ path, body })
    const noRoute = () =>
      json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    if (path === SANDBOX_PATHS.sellerMandates) {
      if (o.routeAbsent) return noRoute()
      if (!mandate) {
        return json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
      }
      const signature = await root.sign({ hash: digestOf(sellerMandateTypedData(mandate, domain)) })
      const current = {
        type: 'SellerMandate',
        schemaVersion: '1',
        chainId: deployment.chainId,
        lock: LOCK.toLowerCase(),
        message: mandate,
        signature,
      } as Signed<SellerMandate>
      return json(JSON.parse(JSON.stringify(toWire({ current, earlier: [], revocation: null }))))
    }
    if (path === SANDBOX_PATHS.approvalRequests) {
      request = { ask: body, status: { state: 'waiting' } }
      return json(asRequest())
    }
    if (path === SANDBOX_PATHS.approvalRequest(ID)) return json(asRequest())
    if (path === SANDBOX_PATHS.serviceInbox) return json({ orders: order ? [order] : [] })
    if (path === SANDBOX_PATHS.mailboxInbox) return json({ orders: [] })
    if (order && path === SANDBOX_PATHS.serviceQuote(String(order.orderId))) {
      order = { ...order, status: 'quoted', quote: body }
      return json(order)
    }
    if (order && path === SANDBOX_PATHS.serviceDecline(String(order.orderId))) {
      order = { ...order, status: 'declined', quote: null, decline: { ...body, declinedAt: '1' } }
      return json(order)
    }
    return noRoute()
  }) as typeof globalThis.fetch

  const services = await sandboxServices({ store, fetch })
  const { version } = await services.publish(draft)
  const builtAt = BigInt(Math.floor(Date.now() / 1000))
  order = wire({
    orderId: 'cd'.repeat(16),
    commitmentId: id('commitment'),
    offer: version,
    quantity: 2,
    builtAt,
    expiry: builtAt + 600n,
    buyer: {
      businessId: BUYER,
      account: LOCK,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: `0x${'cd'.repeat(32)}` as Hex,
    },
    requestedAt: builtAt,
    status: 'requested',
  }) as Record<string, unknown>

  /** The administrator signs a mandate with exactly the terms the agent asked for. */
  const approve = () => {
    if (!request) throw new Error('nothing was asked')
    const terms = sellerMandateTermsJson.parse(request.ask.terms)
    mandate = {
      ...terms,
      mandateId: id('seller-mandate-1'),
      businessId: SELLER,
      account: root.address.toLowerCase() as Address,
      nonce: 0n,
      replaces: null,
    }
    request.status = { state: 'active', at: '1800000100', transaction: null }
    return sellerMandateHash(mandate, domain)
  }
  const decline = () => {
    if (request) request.status = { state: 'declined', at: '1800000100' }
  }
  const lapse = () => {
    order = null
  }

  /** Runs `avow-sandbox listen` in the folder, on a terminal a developer types at, or none. */
  function listen(terminal = true) {
    const said: string[] = []
    const asked: string[] = []
    const typed = { ...ANSWERS, ...o.answers }
    const stop = new AbortController()
    const fast = <T extends { every?: number }>(p: T | undefined) => ({ ...p, every: 5 }) as T
    const ended = (async () => {
      const [mailbox, opened] = await Promise.all([
        sandboxMailbox({ store, fetch }),
        sandboxServices({ store, fetch }),
      ])
      return runListener({
        folder: '/srv/seller',
        open: async () => ({
          mailbox: { ...mailbox, listen: (p) => mailbox.listen(fast(p)) },
          services: {
            ...opened,
            listen: (p) => opened.listen(fast(p)),
            awaitSellRequest: (rid, p) => opened.awaitSellRequest(rid, fast(p)),
          },
          jobSales: async () => [],
        }),
        out: { log: (l) => said.push(l), error: (l) => said.push(l), status: () => {} },
        signal: stop.signal,
        lock: async () => ({ ok: true, release: () => {} }),
        ask: terminal
          ? async (question) => {
              asked.push(question)
              const key = (Object.keys(typed) as (keyof typeof typed)[])[asked.length - 1]
              return key ? typed[key] : null
            }
          : null,
      })
    })()
    return { said, asked, ended, stop: () => stop.abort('SIGINT') }
  }

  const sent = (end: string) => posted.filter((p) => p.path.endsWith(end))
  const asks = () => posted.filter((p) => p.path === SANDBOX_PATHS.approvalRequests)
  return { listen, approve, decline, lapse, sent, asks, orderId: 'cd'.repeat(16) }
}

describe('a first sale by an agent that skipped seller setup', () => {
  it('leads into the missing questions, hands over the link, and books the order once after the signature', async () => {
    const { listen, approve, sent, asks, orderId } = await attempt()
    const first = listen()
    await until(() => first.said.some((l) => l.includes('Send your person this link')))

    // 1. The attempt asked what only a person can say, with what it may sell and the lowest price
    // as questions of their own, and who decides each sale as a plain choice.
    expect(first.asked[0]).toMatch(/What may your agent sell\? Type item for "Transcript" alone/)
    expect(first.asked[1]).toMatch(
      /lowest price.+Your offer lists \$50, and the lowest is yours to set/,
    )
    expect(first.asked.join('\n')).toMatch(/most it may have promised/)
    expect(first.asked.join('\n')).toMatch(/How far ahead/)
    expect(first.asked.join('\n')).toMatch(/last day the mandate runs/)
    expect(first.asked.join('\n')).toMatch(/Who it may sell to/)
    expect(first.asked.join('\n')).toMatch(
      /Type person and your administrator approves every sale.+Type agent and it sells by itself/,
    )
    const said = first.said.join('\n')
    expect(said).toMatch(/Guided setup/)
    expect(said).toContain(`The request id is ${ID}`)
    expect(said).toMatch(/sells nothing until its administrator signs/)
    // It asked once, with the person's answers and what the offer fixes, and nothing more.
    expect(asks()).toHaveLength(1)
    expect(asks()[0]?.body).toMatchObject({
      kind: 'seller_mandate',
      reason: 'new_seller',
      terms: {
        limits: [
          {
            category: 'service',
            item: 'Transcript',
            minUnitPrice: '40000000',
            maxUnitsPerOrder: 4,
            maxUnitsPerDay: 80,
          },
        ],
        maxOrderValue: '200000000',
        maxOutstanding: '2000000000',
        maxDeliveryHorizon: '172800',
        approvalRule: { kind: 'never' },
        negotiable: [],
        buyers: [],
      },
    })
    // The order waits: nothing is quoted or declined before the signature.
    await until(() => first.said.some((l) => l.includes('waits for the seller')))
    expect(first.said).toContain(`${orderId}: waits for the seller's mandate to be signed.`)
    expect(sent('/quote')).toEqual([])
    expect(sent('/decline')).toEqual([])

    // 2. After approval the original order is held to the signed limits and quoted exactly once.
    const hash = approve()
    await until(() => sent('/quote').length > 0)
    await new Promise((r) => setTimeout(r, 60))
    expect(sent('/quote')).toHaveLength(1)
    expect(parseServiceQuote(sent('/quote')[0]?.body)?.agreement.sellerMandate).toBe(hash)
    expect(first.said.join('\n')).toMatch(/seller's mandate is in force/)
    expect(first.said.join('\n')).toContain(`${orderId}: waited for the mandate`)
    first.stop()
    expect((await first.ended).code).toBe('listen.stopped')

    // A restart finds the mandate in force, asks nothing again and quotes nothing twice.
    const again = listen()
    await new Promise((r) => setTimeout(r, 80))
    again.stop()
    await again.ended
    expect(again.asked).toEqual([])
    expect(asks()).toHaveLength(1)
    expect(sent('/quote')).toHaveLength(1)
  })

  it('finds the open ask after a restart, and asks nothing twice', async () => {
    const { listen, asks, sent } = await attempt()
    const first = listen()
    await until(() => asks().length === 1)
    first.stop()
    await first.ended
    const again = listen()
    await until(() => again.said.some((l) => l.includes('Send your person this link')))
    again.stop()
    await again.ended
    expect(again.asked).toEqual([])
    expect(asks()).toHaveLength(1)
    expect(sent('/quote')).toEqual([])
  })

  it('books nothing for an order that lapsed while the ask waited, and says so', async () => {
    const { listen, approve, lapse, sent, orderId } = await attempt()
    const run = listen()
    await until(() => run.said.some((l) => l.includes('Send your person this link')))
    lapse()
    approve()
    await until(() => run.said.some((l) => l.includes('lapsed or was withdrawn')))
    expect(run.said.join('\n')).toContain(
      `${orderId}: lapsed or was withdrawn while the ask waited, so nothing was booked for it.`,
    )
    run.stop()
    await run.ended
    expect(sent('/quote')).toEqual([])
  })

  it('books nothing for an order the signed limits do not cover, and says which limit', async () => {
    const { listen, approve, sent } = await attempt({ answers: { buyers: 'sandbox-other' } })
    const run = listen()
    await until(() => run.said.some((l) => l.includes('Send your person this link')))
    approve()
    await until(() => sent('/decline').length > 0)
    run.stop()
    await run.ended
    expect(sent('/quote')).toEqual([])
    expect(sent('/decline')[0]?.body).toMatchObject({ reason: 'counterparty.not_eligible' })
    expect(run.said.join('\n')).toMatch(/declined\. Reason code counterparty\.not_eligible/)
  })

  it('stops once the administrator declines, tells the buyer, and never asks again by itself', async () => {
    const { listen, decline, sent, asks } = await attempt()
    const run = listen()
    await until(() => run.said.some((l) => l.includes('Send your person this link')))
    decline()
    expect((await run.ended).code).toBe('listen.no_mandate')
    const said = run.said.join('\n')
    expect(said).toMatch(/administrator declined it, so this agent sells nothing/)
    expect(said).toMatch(/Avow takes no new ask for a day after a decline/)
    // The buyer hears why at once, in place of waiting out its order.
    expect(sent('/decline')).toHaveLength(1)
    expect(sent('/decline')[0]?.body).toMatchObject({ reason: 'supplier.not_authorized' })
    expect(sent('/quote')).toEqual([])
    // A listener started again reads the ask that ended, asks no question and sends no ask.
    const again = listen()
    expect((await again.ended).code).toBe('listen.no_mandate')
    expect(again.asked).toEqual([])
    expect(asks()).toHaveLength(1)
  })

  it('names the exact command where nobody can type, and declines the order that waits', async () => {
    const { listen, sent, asks } = await attempt()
    const run = listen(false)
    expect((await run.ended).code).toBe('listen.no_mandate')
    const said = run.said.join('\n')
    expect(said).toContain(
      'npx avow-sandbox ask-to-sell --sells <sells> --lowest-price <lowest-price> --most-outstanding <most-outstanding> --horizon-hours <horizon-hours> --ends <ends> --buyers <buyers> --decides <decides>',
    )
    expect(said).toMatch(/--lowest-price: The lowest price it may accept/)
    expect(asks()).toEqual([])
    expect(sent('/decline')[0]?.body).toMatchObject({ reason: 'supplier.not_authorized' })
  })

  it('sells as it did before where the deployment holds no seller’s mandates', async () => {
    const { listen, sent, asks } = await attempt({ routeAbsent: true })
    const run = listen()
    await until(() => sent('/quote').length > 0)
    run.stop()
    await run.ended
    expect(run.asked).toEqual([])
    expect(asks()).toEqual([])
    expect(parseServiceQuote(sent('/quote')[0]?.body)?.agreement).not.toHaveProperty(
      'sellerMandate',
    )
  })
})

import {
  digestOf,
  dollars,
  mandateHash,
  type NegotiationThread,
  parseApiAuthorization,
  parseSignedMove,
  parseThreadOrderRequest,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  type Signed,
  type SignedMove,
  sellerMandateTypedData,
  sellerMandateVersion,
  sellerOnlyMandate,
  signedMoveProblem,
  type ThreadOrder,
  termsPrice,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256, recoverAddress, stringToHex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK } from '../test/sandbox-business.js'
import { privateAcceptAt } from './seller-bargain.js'
import { loadAgentItem, saveAgentItem } from './store.js'
import type { ThreadSellStep } from './thread-selling.js'

const commits = vi.fn()
const checks = vi.fn()
const accepts = vi.fn()
const firmQuotes = vi.fn()
let onLock: { state: string } | null = null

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
// Funding and accepting go to Avow and the chain, so the tests stand in for the calls that do.
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => onLock,
      commit: commits,
      signsOnly: async () => false,
      accept: accepts,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})
// What the agent answers a firm quote ask by, which these tests read and never send.
vi.mock('./firm-quote-selling.js', async (original) => ({
  ...(await original<typeof import('./firm-quote-selling.js')>()),
  sellFirmQuote: firmQuotes,
}))
// The buyer's mandate check of a move reads Avow and the chain, so the tests say what it answers.
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({ checkOrder: checks }),
}))

const { sandboxServices } = await import('./services.js')
const { NAMED_MANDATE_CHANGED, SellerMandateRefusal } = await import('./seller-mandate.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const HOUR = 3600n
const FUNDED = `0x${'aa'.repeat(32)}` as Hex
const ACCEPTED = `0x${'bb'.repeat(32)}` as Hex
const MANDATE = `0x${'cd'.repeat(32)}` as Hex

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
} as const

const MANDATE_ID = keccak256(stringToHex('seller-mandate-threads'))

/** A seller's mandate that lets the agent sell transcripts at $40 or more and bargain the price. */
const sellerMandate = (
  account: Address,
  signingKey: Address,
  change: Partial<SellerMandate> = {},
): SellerMandate => ({
  mandateId: MANDATE_ID,
  businessId: SELLER,
  account: account.toLowerCase() as Address,
  signingKey: signingKey.toLowerCase() as Address,
  currency: 'USD',
  limits: [
    {
      category: SERVICE_CATEGORY,
      item: 'Transcript',
      minUnitPrice: dollars(40),
      maxUnitsPerOrder: 10,
      maxUnitsPerDay: 50,
    },
  ],
  maxOrderValue: dollars(500),
  maxOutstanding: dollars(5_000),
  maxDeliveryHorizon: 30n * 24n * HOUR,
  minLateCancellationBps: 0,
  minNoShowBps: 0,
  maxFreeCancelWindow: 24n * HOUR,
  buyers: [],
  excludedBuyers: [],
  excludedCountries: [],
  requiresBusinessCheck: false,
  negotiable: ['unitPrice'],
  approvalRule: { kind: 'never' },
  expiry: 1_900_000_000n,
  nonce: 1n,
  replaces: null,
  ...change,
})

const now = () => BigInt(Math.floor(Date.now() / 1000))

/**
 * Avow's mailbox for one thread order between a buyer and a seller in two folders. It keeps a move
 * only when the thread takes it, serves the seller's inbox only on its turn or once the thread is
 * funded, and serves the seller's mandate, or none for `{ mandate: null }`, as one Avow holds and
 * none for the key.
 */
async function twoAgents(
  o: {
    mandate?: Partial<SellerMandate> | null
    /** How Avow answers the seller's agent key on the thread's path. */
    agentKeyRefusal?: { status: number; reason: string }
    /** The seller was connected to sell and to buy nothing. */
    onlySells?: boolean
  } = {},
) {
  const buyer = await folderWithAgent(BUYER, {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const seller = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  if (o.onlySells) {
    const item = await loadAgentItem(seller.store)
    if (!item) throw new Error('No agent')
    const { mandateId, businessId, agentId, account, agentKey, expiry } = item.mandate.message
    const only = sellerOnlyMandate({
      ...{ mandateId, businessId, agentId, account, agentKey, expiry },
      token: item.business.token,
    })
    await saveAgentItem(seller.store, {
      ...item,
      mandate: await signMandate(only, domain, accountSigner(account, seller.root)),
      mandateHash: mandateHash(only, domain),
    })
  }
  const kept = JSON.parse((await seller.store.read('supplier')) ?? '{}') as {
    profile: { signingKey: Address }
  }
  const signedMandate = async (change: Partial<SellerMandate>) => {
    const message = sellerMandate(seller.root.address, kept.profile.signingKey, change)
    const hash = digestOf(sellerMandateTypedData(message, domain))
    return toWire({
      current: {
        type: 'SellerMandate',
        schemaVersion: sellerMandateVersion(message),
        chainId: deployment.chainId,
        lock: LOCK.toLowerCase(),
        message,
        signature: await seller.root.sign({ hash }),
      } as Signed<SellerMandate>,
      earlier: [],
      revocation: null,
    })
  }
  let served = o.mandate === null ? null : await signedMandate(o.mandate ?? {})
  // Avow reads a thread under the seller's lock only for its registered signing key, and answers
  // the seller's agent key as a signer it doesn't know.
  const sellerAgentKey = (
    JSON.parse((await seller.store.read('agent')) ?? '{}') as {
      mandate: { message: { agentKey: Address } }
    }
  ).mandate.message.agentKey.toLowerCase()
  const agentKeyRefusal = o.agentKeyRefusal ?? { status: 401, reason: 'request.signer_unknown' }
  let order: ThreadOrder | null = null
  const paths: string[] = []
  const threadReaders: string[] = []
  const orderReaders: string[] = []
  const restate = (thread: NegotiationThread): ThreadOrder => {
    if (!order) throw new Error('No thread')
    return { ...order, thread, status: threadStateAt(thread, now()).status } as ThreadOrder
  }
  const take = (move: SignedMove) => {
    if (!order) throw new Error('No thread')
    const problem = signedMoveProblem(order.thread, move, domain, now())
    if (problem) return json({ error: { reason: problem, message: 'Refused' } }, 400)
    order = restate({ ...order.thread, moves: [...order.thread.moves, move] })
    return json(wire(order))
  }
  const sellersTurn = (o: ThreadOrder) =>
    o.status === 'reserved' ||
    (o.status === 'open' &&
      threadStateAt(o.thread, now()).status === 'open' &&
      o.thread.moves.at(-1)?.move.side === 'buyer')
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return served
        ? json(JSON.parse(JSON.stringify(served)))
        : json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
    }
    paths.push(path)
    if (/\/service-orders\/[0-9a-f]{32}$/.test(path)) {
      const signer = parseApiAuthorization(new Headers(init?.headers).get('authorization'))?.signer
      if (signer) orderReaders.push(signer)
      return json({ error: { reason: 'order.unknown', message: 'No order' } }, 404)
    }
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.threadOrders) {
      const request = parseThreadOrderRequest(body)
      if (!request) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      order = {
        orderId: request.orderId,
        thread: {
          base: request.base,
          buyer: { businessId: BUYER, mandateHash: MANDATE },
          settlement: {
            arbiter: deployment.arbiter,
            day90SupplierShareBps: deployment.day90SupplierShareBps,
          },
          moves: [],
        },
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: MANDATE,
        },
        requestedAt: now(),
        status: 'open',
      }
      return take(request.proposal)
    }
    if (path === SANDBOX_PATHS.threadInbox) {
      return json({ orders: order && sellersTurn(order) ? [wire(order)] : [] })
    }
    if (!order) return json({ error: { reason: 'order.unknown', message: 'No order' } }, 404)
    if (path === SANDBOX_PATHS.threadMove(order.orderId)) {
      const move = parseSignedMove(body)
      if (!move) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      return take(move)
    }
    if (path === SANDBOX_PATHS.threadReserved(order.orderId)) {
      const reserve = { fundedIn: body.fundedIn, amount: 1n, acceptBy: now() + 600n }
      order = { ...order, status: 'reserved', reserve } as ThreadOrder
      return json(wire(order))
    }
    if (path === SANDBOX_PATHS.threadAccepted(order.orderId)) {
      if (order.status !== 'reserved') {
        return json({ error: { reason: 'order.out_of_step', message: 'Not funded' } }, 409)
      }
      order = { ...order, status: 'accepted', acceptedIn: body.acceptedIn } as ThreadOrder
      return json(wire(order))
    }
    if (path === SANDBOX_PATHS.threadOrder(order.orderId)) {
      const signer = parseApiAuthorization(new Headers(init?.headers).get('authorization'))?.signer
      if (signer) threadReaders.push(signer)
      if (signer === sellerAgentKey) {
        const { status, reason } = agentKeyRefusal
        return json({ error: { reason, message: 'Refused' } }, status)
      }
      return json(wire(order))
    }
    return json({ error: { reason: 'request.invalid', message: `No route ${path}` } }, 404)
  }) as typeof globalThis.fetch
  return {
    buying: await sandboxServices({ store: buyer.store, fetch }),
    selling: await sandboxServices({ store: seller.store, fetch }),
    order: () => order,
    sellerStore: seller.store,
    paths,
    threadReaders,
    orderReaders,
    sellerAgentKey,
    sellerSigningKey: kept.profile.signingKey.toLowerCase(),
    /** Avow serves a different mandate for the key from now on, as a fresh one in force. */
    reissue: async (change: Partial<SellerMandate>) => {
      served = await signedMandate(change)
    },
  }
}

type Two = Awaited<ReturnType<typeof twoAgents>>

/** The seller's next step on whatever waits in its thread inbox, or null when nothing waits. */
async function sellerStep(two: Two): Promise<ThreadSellStep | null> {
  const [waiting] = await two.selling.threadInbox()
  if (!waiting) return null
  let taken: ThreadSellStep | null = null
  await two.selling.sellThread(waiting, (step) => {
    taken = step
  })
  return taken
}

const passes = { passes: true, price: 0n, amounts: {}, terms: {} }

beforeEach(() => {
  commits.mockReset()
  checks.mockReset()
  accepts.mockReset()
  checks.mockResolvedValue(passes)
  commits.mockResolvedValue({ ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] })
  accepts.mockResolvedValue(ACCEPTED)
  onLock = null
})

/** The agent's own accept-at price as two units show it, rounded up to a total in whole cents. */
const ownFor = (floor: bigint) => {
  const own = privateAcceptAt(floor, dollars(50), MANDATE_ID, 'Transcript')
  return ((own + 4_999n) / 5_000n) * 5_000n
}

describe('a negotiation between two SDK agents', () => {
  it('holds to the accept-at price its person set, names it to no one, and goes back to its own', async () => {
    for (const [set, countered] of [
      [dollars(46), dollars(46)],
      // At the mandate's lowest price or under it, the price set would show a buyer the lowest one,
      // so the agent picks its own, as with none set.
      [dollars(40), ownFor(dollars(40))],
      [dollars(1), ownFor(dollars(40))],
      [null, ownFor(dollars(40))],
    ] as const) {
      const two = await twoAgents()
      const { version } = await two.selling.publish(draft)
      await two.selling.setAcceptAt('Transcript', dollars(47))
      await two.selling.setAcceptAt('Transcript', set)
      const opened = await two.buying.openThread({
        offer: version as ServiceOfferVersion,
        quantity: 2,
        terms: { unitPrice: dollars(20) },
      })
      expect(await sellerStep(two)).toMatchObject({
        step: 'countered',
        change: { unitPrice: countered },
      })
      // The buyer reads one counter-offer, and nothing that says it's the seller's limit.
      const { order } = await two.buying.readThread(opened.orderId)
      expect(JSON.stringify(toWire(order))).not.toMatch(/accept-?at/i)
    }
  })

  it('answers by the price its person set while it listens, and in a firm quote', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const offer = version as ServiceOfferVersion
    await two.selling.setAcceptAt('Transcript', dollars(46))
    await two.buying.openThread({ offer, quantity: 2, terms: { unitPrice: dollars(20) } })
    const stop = new AbortController()
    const steps: ThreadSellStep[] = []
    const heard = (step: ThreadSellStep) => {
      steps.push(step)
      stop.abort()
    }
    await two.selling.listenThreads({
      every: 1,
      signal: stop.signal,
      onStep: (_, step) => heard(step),
      onError: (_, error) => {
        stop.abort()
        throw error
      },
    })
    expect(steps).toMatchObject([{ step: 'countered', change: { unitPrice: dollars(46) } }])

    firmQuotes.mockReset()
    const ask = { ask: { offer } } as unknown as Parameters<typeof two.selling.sellFirmQuote>[0]
    await two.selling.sellFirmQuote(ask, { firmQuotes: true })
    expect(firmQuotes.mock.calls[0]?.[2]).toEqual({ firmQuotes: true, keptAcceptAt: dollars(46) })
  })

  it('never shows a buyer a lowest price that a newer mandate raised past the price its person set', async () => {
    const raised = dollars(47)
    for (const set of [dollars(46), raised]) {
      const two = await twoAgents()
      const { version } = await two.selling.publish(draft)
      await two.selling.setAcceptAt('Transcript', set)
      const [limit] = sellerMandate(LOCK, LOCK).limits
      if (!limit) throw new Error('No limit')
      await two.reissue({ limits: [{ ...limit, minUnitPrice: raised }] })
      const { orderId } = await two.buying.openThread({
        offer: version as ServiceOfferVersion,
        quantity: 2,
        terms: { unitPrice: dollars(20) },
      })
      const own = ownFor(raised)
      expect(own).toBeGreaterThan(raised)
      const asked: bigint[] = []
      // Six proposals end the thread, three of them the seller's, so the last is the agent's lowest.
      while (asked.length < 3) {
        const step = await sellerStep(two)
        if (step?.step !== 'countered') throw new Error('No counter-offer')
        asked.push(step.change.unitPrice as bigint)
        if (asked.length === 3) break
        await two.buying.counterOffer(orderId, { unitPrice: dollars(20 + asked.length) })
      }
      // Bargained to the end, the buyer has seen the agent's own pick and nothing under it.
      expect(asked.at(-1)).toBe(own)
      expect(asked.every((price) => price >= own)).toBe(true)
    }
  })

  it('bargains from the buyer’s proposal to a backed commitment the seller accepts on the lock', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 2,
      terms: { unitPrice: dollars(30) },
    })

    // The seller's own accept-at price sits between its $40 floor and the $50 listing, at $42.32
    // for this mandate. Halfway between the buyer's $30 and its own $50 is under it, so the seller
    // counters at the accept-at price, rounded up so two units total whole cents.
    const acceptAt = privateAcceptAt(dollars(40), dollars(50), MANDATE_ID, 'Transcript')
    expect(acceptAt).toBe(42_315_799n)
    const asked = 42_320_000n
    expect(await sellerStep(two)).toMatchObject({
      step: 'countered',
      change: { unitPrice: asked },
    })
    // The buyer's turn takes nothing from the seller's inbox.
    expect(await sellerStep(two)).toBeNull()
    const paused = await two.buying.negotiate({ resume: opened.orderId, pollEvery: 1 })
    expect(paused).toMatchObject({ ok: false, turn: 'buyer' })

    // The buyer counters at $41, under the accept-at price, and the seller holds at it.
    await two.buying.counterOffer(opened.orderId, { unitPrice: dollars(41) })
    expect(await sellerStep(two)).toMatchObject({
      step: 'countered',
      change: { unitPrice: asked },
    })
    await two.buying.acceptProposal(opened.orderId)

    // An accept-at price that can't be read stops a move, and never an agreed thread's acceptance.
    await two.sellerStore.write('accept-at', 'broken')
    // The buyer funds the agreed terms while the seller waits for the reserve, then accepts.
    const steps: string[] = []
    const buying = two.buying.negotiate({
      resume: opened.orderId,
      pollEvery: 1,
      onStep: (s) => steps.push(s.step),
    })
    let accepted: ThreadSellStep | null = null
    while (!accepted) {
      await new Promise((done) => setTimeout(done, 2))
      const step = await sellerStep(two)
      if (step?.step === 'accepted') accepted = step
    }
    const outcome = await buying
    expect(outcome.ok).toBe(true)
    expect(steps).toEqual(['agreed', 'reserved', 'accepted'])
    expect(accepted).toMatchObject({ acceptedIn: ACCEPTED, standing: { state: 'in_force' } })

    // One commitment, funded at the bargained price, and accepted on the lock with the same quote.
    expect(commits).toHaveBeenCalledTimes(1)
    const funded = commits.mock.calls[0]?.[0]
    expect(termsPrice(funded.terms)).toBe(2n * asked)
    expect(accepts).toHaveBeenCalledTimes(1)
    const [buyer, quote] = accepts.mock.calls[0] ?? []
    expect(buyer).toMatchObject({ businessId: BUYER })
    expect(buyer.lock.toLowerCase()).toBe(LOCK.toLowerCase())
    expect(quote.agreement.termsHash).toBe(funded.agreement.termsHash)
    expect(quote.agreement.sellerMandate).toBeDefined()
    expect(two.order()?.status).toBe('accepted')
    expect(two.paths).toContain(SANDBOX_PATHS.threadAccepted(opened.orderId))
  })

  it('reads a thread with its signing key once Avow says it doesn’t know the agent key', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    const read = await two.selling.readThread(opened.orderId)
    expect(read.order.orderId).toBe(opened.orderId)
    expect(two.threadReaders).toEqual([two.sellerAgentKey, two.sellerSigningKey])
  })

  it('surfaces any other refusal of its agent key without trying its signing key', async () => {
    const two = await twoAgents({
      agentKeyRefusal: { status: 401, reason: 'message.signature_invalid' },
    })
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    await expect(two.selling.readThread(opened.orderId)).rejects.toMatchObject({
      reason: 'message.signature_invalid',
    })
    expect(two.threadReaders).toEqual([two.sellerAgentKey])
  })

  it('reads with its signing key alone when it only sells, and answers the thread', async () => {
    const two = await twoAgents({
      onlySells: true,
      agentKeyRefusal: { status: 403, reason: 'seller_only.not_allowed' },
    })
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    const read = await two.selling.readThread(opened.orderId)
    expect(read.order.orderId).toBe(opened.orderId)
    expect(two.threadReaders).toEqual([two.sellerSigningKey])
    expect(await sellerStep(two)).not.toBeNull()
    // Reading a plain order takes the same key, and this stand-in holds none.
    await expect(two.selling.read('ab'.repeat(16))).rejects.toMatchObject({ status: 404 })
    expect(two.orderReaders).toEqual([two.sellerSigningKey])
  })

  it("declines a buyer its mandate won't sell to, with the reason the buyer may hear", async () => {
    const two = await twoAgents({ mandate: { buyers: ['sandbox-someone-else'] } })
    const { version } = await two.selling.publish(draft)
    await two.buying.openThread({ offer: version as ServiceOfferVersion, quantity: 1 })
    const step = await sellerStep(two)
    expect(step).toMatchObject({ step: 'declined' })
    const last = two.order()?.thread.moves.at(-1)?.move
    expect(last).toMatchObject({ side: 'supplier', kind: 'decline' })
    expect(last?.reason).toBe('counterparty.not_eligible')
    expect(accepts).not.toHaveBeenCalled()
  })

  it('signs and sends nothing where Avow holds no seller’s mandate for its key', async () => {
    const two = await twoAgents({ mandate: null })
    const { version } = await two.selling.publish(draft)
    await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
      terms: { unitPrice: dollars(44) },
    })
    const [waiting] = await two.selling.threadInbox()
    if (!waiting) throw new Error('The thread waits on the seller')
    await expect(two.selling.sellThread(waiting)).rejects.toBeInstanceOf(SellerMandateRefusal)
    expect(two.order()?.thread.moves).toHaveLength(1)
  })

  it('accepts nothing on the lock once the mandate in force is no longer the one it agreed under', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    expect(await sellerStep(two)).toMatchObject({ step: 'agreed' })
    await two.reissue({ nonce: 2n })
    const reserved = {
      ...(two.order() as ThreadOrder),
      status: 'reserved',
      reserve: { fundedIn: FUNDED, amount: 1n, acceptBy: now() + 600n },
    } as ThreadOrder
    await expect(two.selling.sellThread(reserved)).rejects.toThrow(NAMED_MANDATE_CHANGED)
    expect(accepts).not.toHaveBeenCalled()
    expect(two.paths).not.toContain(SANDBOX_PATHS.threadAccepted(opened.orderId))
  })

  it('accepts nothing on the lock for an agreement it never signed', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    await two.selling.acceptProposal(opened.orderId)
    const reserved = { ...(two.order() as ThreadOrder), status: 'reserved' } as ThreadOrder
    const stranger = await twoAgents()
    await stranger.selling.publish(draft)
    await expect(
      stranger.selling.sellThread({
        ...reserved,
        reserve: { fundedIn: FUNDED, amount: 1n, acceptBy: now() + 600n },
      } as ThreadOrder),
    ).rejects.toThrow("isn't one this agent signed")
    expect(accepts).not.toHaveBeenCalled()
  })
})

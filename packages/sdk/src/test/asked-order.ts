import {
  API_PATHS,
  bookingApprovalExpiry,
  bookingApprovalOf,
  digestOf,
  dollars,
  FIRM_QUOTE_BUYER_HEADER,
  firmQuoteAskStandingJson,
  MANDATE_VERSIONS_HEADER,
  MESSAGE_VERSIONS,
  parseApprovalRequest,
  parseOfferSearch,
  parseServiceOrder,
  SANDBOX_PATHS,
  type SameItemAsk,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  sellerMandateTypedData,
  sellerMandateVersion,
  type ThreadOrder,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, zeroHash } from 'viem'
import { Account } from 'viem/tempo'
import type { BargainPolicy } from '../sandbox/seller-bargain.js'
import { sandboxServices } from '../sandbox/services.js'
import { loadAgentItem } from '../sandbox/store.js'
import { loadSupplierItem } from '../sandbox/supplier-key.js'
import { folderWithAgent, json, noPurchaseRoute, wire } from './agent-folder.js'
import { searchAnswer } from './offer-search.js'
import { deployment, domain, LOCK } from './sandbox-business.js'
import { threadMailbox } from './thread-mailbox.js'

/**
 * An order a seller's agent quoted, whose reserve the buyer's mandate hands to a person, with
 * stand-ins for Avow and the chain. A test mocks the chain reads and `mailboxContext`'s `held` and
 * `supplierProfile` over the `AskedChain` it passes. Avow's reserve check answers as though the
 * reserve landed, so a test reads what was asked of it.
 */
export interface AskedChain {
  witness: Hex | null
  onLock: { state: string; acceptBy?: bigint } | null
  /** Whether the lock can't be read just now. */
  unread?: boolean
  /** Whether the lock's events say the seller never accepted a reserve it gave back. */
  neverAccepted?: boolean
  profile: unknown
  /** The finalized block's time, in unix seconds. */
  finalized?: bigint
  /** Whether the keychain lets the buyer's key only sign. */
  signsOnly?: boolean
}

/** What the keychain answers of the buyer's key, or null for any other read. */
export function keychainAnswers(chain: AskedChain, functionName: string) {
  if (functionName === 'getKey') return { enforceLimits: true, isRevoked: false }
  if (functionName === 'getAllowedCalls') return [true, chain.signsOnly ? [] : [{ target: LOCK }]]
  return null
}

const BUYER_ID = 'sandbox-buyer'
export const SELLER = 'sandbox-seller'
const HOUR = 3600n
export const REQUEST = 'c0'.repeat(16)
const REQUEST_ID = REQUEST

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
} as const

/** The transaction a person's passkey funds a reserve in. */
export const PASSKEY_TRANSACTION: Hex = `0x${'7a'.repeat(32)}`

export const QUOTE_ASK = 'd0'.repeat(16)

/** Two units at $50, whose $50 reserve is above the $40 the buyer's agent may reserve by itself. */
export async function quotedOrder(
  chain: AskedChain,
  caps?: { perCommitment: bigint; atOnce: bigint },
  /** Which bookings it asks about: above a $40 reserve, none, or above a price, for an order at $100. */
  rule: 'above' | 'never' | 'always' | { askAbove: bigint } = 'above',
) {
  const w = await askingFolder(chain, caps, rule)
  const placed = await w.buying.order({ offer: w.version, quantity: 2 })
  await w.sellerQuotes()
  return { ...w, orderId: placed.orderId, commitmentId: placed.commitmentId }
}

/** The same buyer and seller with nothing ordered, and an offer at $50 a unit that opens its price. */
export async function openToBargain(...o: Parameters<typeof askingFolder>) {
  const w = await askingFolder(...o)
  const { version } = await w.selling.publish({
    ...draft,
    negotiation: { open: ['unitPrice'], leadTime: null },
  })
  return { ...w, offer: version as ServiceOfferVersion }
}

/**
 * The same buyer and seller before anything was ordered. The seller answers a firm quote ask by its
 * own rule unless `holds` is false, and quotes each order as it comes, or says it sold out.
 */
export async function askingFolder(
  chain: AskedChain,
  caps?: { perCommitment: bigint; atOnce: bigint },
  rule: 'above' | 'never' | 'always' | { askAbove: bigint } = 'above',
  /** Whether the seller's offer opens its price, so a want under its listing is bargained for. */
  opens = false,
  /** Who buys and the request's id, for a test with two customers in one process. */
  ids: { buyer: string; request: string } = { buyer: BUYER_ID, request: REQUEST_ID },
) {
  const { buyer: BUYER, request: REQUEST } = ids
  const buyer = await folderWithAgent(BUYER, {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
    ...(typeof rule === 'object'
      ? { askAbove: rule.askAbove }
      : {
          approvalRule: rule === 'above' ? { kind: 'above', amount: dollars(40) } : { kind: rule },
        }),
    ...(caps ? { caps } : {}),
  })
  const seller = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const item = await loadAgentItem(buyer.store)
  if (!item) throw new Error('no agent')
  chain.witness = item.mandateHash
  chain.profile = (await loadSupplierItem(seller.store))?.profile

  const seen = {
    asks: [] as unknown[],
    reserves: [] as Record<string, unknown>[],
    /** How many reports of a reserve Avow was sent. */
    reports: 0,
    /** The transaction the last report named. */
    reportedIn: null as string | null,
    /** The mandate versions the seller said it reads when it quoted. */
    sellerReads: null as string | null,
    /** The firm quote asks sent, the ones withdrawn, and the orders. */
    holds: [] as Record<string, unknown>[],
    letGo: [] as string[],
    /** What the agent asked about the same item. */
    sameItem: [] as Record<string, unknown>[],
    orders: [] as Record<string, unknown>[],
    /** The header each read of the seller's firm quote inbox said it reads a buyer's business with. */
    inboxReads: [] as (string | null)[],
  }
  /** What the seller does with a firm quote ask and an order while nobody else answers it. */
  const sellerAct = {
    tampers: false,
    holds: true,
    answersOrders: false,
    /** Whether the seller has accepted a reported reserve by now. */
    accepts: () => true,
    soldOut: false,
    /** How Avow shows the seller a withdrawn thread: as it is, still open, or as another buyer's. */
    threadShown: 'withdrawn' as 'withdrawn' | 'open' | 'strangers',
    /** Avow refuses the buyer's withdrawal of its thread. */
    keepsThread: false,
    /** Avow refuses the buyer's withdrawal of its order, as while an approved reserve can land. */
    keepsOrder: false,
  }
  let held: Record<string, unknown> | null = null
  /** What Avow holds as the basis of an ask, and why it refuses one, when it does. */
  const avow = {
    mandate: item.mandateHash as Hex,
    refuses: null as string | null,
    /** When Avow says the agent can ask again, beside a refusal. */
    askAgainAt: null as bigint | null,
    /** Whether Avow refuses a report of the reserve, past the seller's own deadline. */
    reportsLate: false,
    /** Whether Avow finds a reserve on the lock to take a report of. */
    finds: true,
    /** Whether Avow's node hasn't seen a reserve that landed yet, so its report is asked again. */
    lags: false,
    /** What Avow answers about the same item, or undefined where it serves no such route. */
    sameItem: undefined as SameItemAsk | null | undefined,
    /** How a reserve ends: on the lock, approved and not on it yet, or refused with a reason. */
    reserve: 'lands' as 'lands' | 'on_its_way' | 'human_required' | 'unread' | 'too_late',
  }
  let request: Record<string, unknown> = {}
  let quote: unknown = null
  let status = 'requested'
  let asked: Record<string, unknown> | null = null
  const order = () => {
    if (status === 'reserved' && sellerAct.accepts()) status = 'accepted'
    return shownOrder()
  }
  const shownOrder = () => ({
    ...request,
    buyer: {
      businessId: BUYER,
      account: item.business.account,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: item.mandateHash,
    },
    requestedAt: '1800000000',
    status,
    ...(status === 'requested' ? {} : { quote }),
    ...(status === 'withdrawn' ? { withdrawnAt: '1800000000' } : {}),
    ...(status === 'declined'
      ? {
          decline: {
            reason: 'capacity.exhausted',
            retryAt: null,
            available: null,
            current: null,
            declinedAt: '1800000000',
          },
        }
      : {}),
    ...(status === 'reserved' || status === 'accepted'
      ? { reserve: { fundedIn: null, amount: String(dollars(50)), acceptBy: '1900000000' } }
      : {}),
    ...(status === 'accepted' ? { acceptedIn: zeroHash.replace('00', 'bb') } : {}),
  })
  const sellersMandate = opens ? await bargainingMandate(seller) : null
  const mailbox = threadMailbox(BUYER, {
    account: item.business.account,
    mandateHash: item.mandateHash,
  })
  let bargains: BargainPolicy = {}
  let sellerMoves: ((thread: ThreadOrder) => Promise<void>) | null = null
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    const raw = init?.body
    const body = raw
      ? JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array))
      : {}
    if (path.startsWith(SANDBOX_PATHS.threadOrders)) {
      if (sellerAct.keepsThread && body.move?.kind === 'decline') {
        return json({ error: { reason: 'order.out_of_step', message: 'No' } }, 409)
      }
      const shown = mailbox.order()
      if (seen.orders.length > 0 && shown?.thread.moves.at(-1)?.move.kind === 'decline') {
        const { thread, buyer } = shown
        if (sellerAct.threadShown === 'open') {
          const open = { ...thread, moves: thread.moves.slice(0, -1) }
          return json(wire({ ...shown, thread: open, status: 'open' }))
        }
        if (sellerAct.threadShown === 'strangers') {
          const other = { ...buyer, businessId: 'sandbox-other' }
          const theirs = { ...thread, buyer: { ...thread.buyer, businessId: 'sandbox-other' } }
          return json(wire({ ...shown, thread: theirs, buyer: other }))
        }
      }
      const answer = mailbox.answer(path, body)
      const thread = mailbox.order()
      if (thread) await sellerMoves?.(thread)
      return answer.ok && thread ? json(wire(mailbox.order())) : answer
    }
    if (path === SANDBOX_PATHS.serviceOrders) {
      if (request.orderId !== body.orderId) {
        seen.orders.push(body)
        status = 'requested'
      }
      request = body
      if (sellerAct.soldOut) status = 'declined'
      else if (sellerAct.answersOrders && status === 'requested') await sellerQuotes()
      return json(order())
    }
    if (path === SANDBOX_PATHS.supplier(SELLER)) {
      const { payee, signingKey } = chain.profile as Record<string, string>
      return json({ businessId: SELLER, account: payee, payee, signingKey })
    }
    if (path === SANDBOX_PATHS.offerSearch) {
      const search = parseOfferSearch(body)
      if (!search.ok) throw new Error('the search parses')
      return json(searchAnswer(search.value, item.mandateHash, [version]))
    }
    if (path === SANDBOX_PATHS.firmQuoteInbox) {
      seen.inboxReads.push(new Headers(init?.headers).get(FIRM_QUOTE_BUYER_HEADER))
      return json({ asks: [] })
    }
    if (path === SANDBOX_PATHS.firmQuoteAsks) {
      seen.holds.push(body)
      if (!sellerAct.holds) {
        return json({ error: { reason: 'firm_quote.unavailable', message: 'Not opted in' } }, 409)
      }
      const now = BigInt(Math.floor(Date.now() / 1000))
      held = {
        id: QUOTE_ASK,
        buyerKey: Account.fromSecp256k1(item.agentKey, { access: item.business.account })
          .accessKeyAddress,
        seller: SELLER,
        buyer: BUYER,
        ask: body,
        expiresAt: (now + 120n).toString(),
        answer: { kind: 'waiting' },
      }
      await selling.sellFirmQuote(firmQuoteAskStandingJson.parse(held), {
        ...bargains,
        firmQuotes: true,
      })
      return json(held, 201)
    }
    if (path === SANDBOX_PATHS.firmQuoteAnswer(QUOTE_ASK) && held) {
      // A price nobody signed for, as anyone between the two could write.
      if (sellerAct.tampers && body.quote) body.quote.message.unitPrice = '1000000'
      held.answer = body.quote
        ? { kind: 'quoted', quote: body.quote }
        : { kind: 'declined', reason: body.decline }
      return json(held)
    }
    if (path === SANDBOX_PATHS.firmQuoteWithdrawal(QUOTE_ASK) && held) {
      seen.letGo.push(QUOTE_ASK)
      return json({ ...held, answer: { kind: 'withdrawn' } })
    }
    if (path.endsWith('/quote')) {
      seen.sellerReads = new Headers(init?.headers).get(MANDATE_VERSIONS_HEADER)
      quote = body
      status = 'quoted'
      return json(order())
    }
    if (path === SANDBOX_PATHS.sameItem && avow.sameItem !== undefined) {
      seen.sameItem.push(body)
      return json(wire({ mandateHash: item.mandateHash, asks: avow.sameItem }))
    }
    if (path === API_PATHS.reserveApprovals) {
      seen.reserves.push(body)
      if (avow.reserve === 'too_late') {
        return json({ ok: false, decisionId: 'dec_1', reason: 'approval.human_invalid' })
      }
      if (avow.reserve === 'human_required') {
        return json({ ok: false, decisionId: 'dec_1', reason: 'approval.human_required' })
      }
      if (avow.reserve === 'unread') {
        return json({ ok: false, decisionId: 'dec_1', reason: 'service.unavailable' })
      }
      // Avow marks the request used in the step that approves the reserve, before it lands.
      if ((asked?.status as { state: string } | undefined)?.state === 'approved')
        asked = {
          ...asked,
          status: {
            state: 'active',
            at: Math.floor(Date.now() / 1000).toString(),
            transaction: null,
          },
        }
      if (avow.reserve === 'lands') chain.onLock = { state: 'reserved' }
      return json({ ok: false, decisionId: 'dec_1', reason: 'message.replayed' })
    }
    if (path.endsWith('/reserved')) {
      seen.reports++
      seen.reportedIn = body.fundedIn
      if (!avow.finds) return json({ error: { reason: 'order.unknown', message: 'None' } }, 404)
      if (avow.lags) {
        return json({ error: { reason: 'chain.reserve_missing', message: 'Not yet' } }, 409)
      }
      if (avow.reportsLate) {
        return json(
          { error: { reason: 'authorization.accept_by_passed', message: 'Too late' } },
          409,
        )
      }
      status = 'reserved'
      return json(order())
    }
    if (path === SANDBOX_PATHS.approvalRequests) {
      seen.asks.push(body)
      if (avow.refuses) {
        const retryAt = avow.askAgainAt?.toString()
        return json({ error: { reason: avow.refuses, message: 'No', retryAt } }, 403)
      }
      const now = BigInt(Math.floor(Date.now() / 1000))
      asked = {
        id: REQUEST,
        kind: 'booking',
        businessId: BUYER,
        agentKey: Account.fromSecp256k1(item.agentKey, { access: item.business.account })
          .accessKeyAddress,
        terms: body.terms,
        reason: body.reason,
        basis: { mandate: avow.mandate },
        requestedAt: now.toString(),
        expiresAt: (now + 100n).toString(),
        status: { state: 'waiting' },
        humanApproval: null,
      }
      return json(asked, 201)
    }
    if (path === SANDBOX_PATHS.approvalRequest(REQUEST) && asked) return json(asked)
    if (path === SANDBOX_PATHS.sellerMandates && sellersMandate) return json(sellersMandate)
    if (path === SANDBOX_PATHS.agentMandates || path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    const { orderId } = request
    if (typeof orderId === 'string' && path === SANDBOX_PATHS.serviceWithdraw(orderId)) {
      if (sellerAct.keepsOrder) {
        const retryAt = String(Math.floor(Date.now() / 1000) + 180)
        const message = "It can't be withdrawn until `retryAt`"
        return json({ error: { reason: 'order.out_of_step', message, retryAt } }, 409)
      }
      status = 'withdrawn'
      return json(order())
    }
    if (path.startsWith(SANDBOX_PATHS.serviceOrders)) return json(order())
    return json({ error: { reason: 'request.invalid', message: `No such route: ${path}` } }, 404)
  }) as typeof globalThis.fetch

  const buying = await sandboxServices({ store: buyer.store, fetch })
  const selling = await sandboxServices({ store: seller.store, fetch })
  const { version } = await selling.publish(
    opens ? { ...draft, negotiation: { open: ['unitPrice'], leadTime: null } } : draft,
  )
  /** The seller's agent quotes the order the mailbox holds, by its own rule. */
  async function sellerQuotes() {
    const waiting = parseServiceOrder(order())
    if (!waiting) throw new Error("the mailbox's order didn't parse")
    await selling.sell(waiting)
  }

  return {
    buying,
    selling,
    store: buyer.store,
    sellerStore: seller.store,
    fetch,
    version,
    sellerQuotes,
    seller: sellerAct,
    /** The thread the mailbox holds. */
    thread: mailbox.order,
    /** Has the seller's agent answer each of the buyer's moves by its own rule. */
    sellerBargains(policy: BargainPolicy) {
      bargains = policy
      let busy = false
      sellerMoves = async (thread) => {
        if (busy || thread.status !== 'open') return
        busy = true
        await selling.sellThread(thread, undefined, policy).finally(() => {
          busy = false
        })
      }
    },
    item,
    seen,
    avow,
    /** Avow ends the quoted order at its own expiry, or the seller declines it. */
    lapse(as: 'expired' | 'declined' = 'expired') {
      status = as
    },
    /** Another run on this folder has Avow take the person's approval for the reserve. */
    useElsewhere() {
      if (!asked) throw new Error('nothing was asked')
      const at = Math.floor(Date.now() / 1000).toString()
      asked = { ...asked, status: { state: 'active', at, transaction: null } }
    },
    /**
     * The person's passkey sent the reserve itself, and it's on its way, on the lock or never
     * landed. Avow holds no approval of theirs beside that transaction.
     */
    passkeySends(state: 'executing' | 'active' | 'failed', transaction = PASSKEY_TRANSACTION) {
      if (!asked) throw new Error('nothing was asked')
      const at = Math.floor(Date.now() / 1000).toString()
      const how = state === 'failed' ? { reason: 'chain.reserve_missing' } : { transaction }
      asked = { ...asked, status: { state, at, ...how } }
      if (state === 'active') chain.onLock = { state: 'reserved', acceptBy: 1_900_000_000n }
    },
    /** The account's root key, which stands for its person's passkey. */
    root: buyer.root,
    /** The request as Avow holds it. */
    request() {
      const read = parseApprovalRequest(asked)
      if (!read.ok || read.value.kind !== 'booking') throw new Error('nothing was asked')
      return read.value
    },
    /** The seller accepts the reserve on the lock, some time after it landed. */
    sellerAccepts() {
      if (status !== 'reserved') throw new Error('no reserve to accept')
      status = 'accepted'
      chain.onLock = { state: 'accepted' }
    },
    /** The administrator's answer, as Avow then holds it on the request. */
    decide(state: 'approved' | 'declined') {
      const read = parseApprovalRequest(asked)
      if (!read.ok || read.value.kind !== 'booking') throw new Error('nothing to decide')
      const at = BigInt(Math.floor(Date.now() / 1000))
      asked = { ...asked, status: { state, at: at.toString() } }
      if (state === 'declined') return
      const message = bookingApprovalOf(read.value, bookingApprovalExpiry(read.value, at))
      asked.humanApproval = toWire({
        type: 'HumanApproval',
        schemaVersion: MESSAGE_VERSIONS.HumanApproval,
        chainId: domain.chainId,
        lock: domain.verifyingContract,
        message,
        signature: `0x${'ab'.repeat(65)}`,
      })
    },
  }
}

/** A signed seller's mandate that lets the agent sell the transcript from $42 and move its price. */
async function bargainingMandate(seller: Awaited<ReturnType<typeof folderWithAgent>>) {
  const signingKey = (await loadSupplierItem(seller.store))?.profile.signingKey
  if (!signingKey) throw new Error('no signing key')
  const message: SellerMandate = {
    mandateId: `0x${'5a'.repeat(32)}`,
    businessId: SELLER,
    account: seller.root.address.toLowerCase() as Address,
    signingKey: signingKey.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: draft.item.name,
        minUnitPrice: dollars(42),
        maxUnitsPerOrder: 10,
        maxUnitsPerDay: 100,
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
  }
  const signature = await seller.root.sign({
    hash: digestOf(sellerMandateTypedData(message, domain)),
  })
  const current = {
    type: 'SellerMandate',
    schemaVersion: sellerMandateVersion(message),
    chainId: domain.chainId,
    lock: LOCK.toLowerCase(),
    message,
    signature,
  }
  return wire({ current, earlier: [], revocation: null })
}

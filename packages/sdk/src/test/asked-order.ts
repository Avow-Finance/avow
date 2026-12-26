import {
  API_PATHS,
  bookingApprovalExpiry,
  bookingApprovalOf,
  dollars,
  MANDATE_VERSIONS_HEADER,
  MESSAGE_VERSIONS,
  parseApprovalRequest,
  parseServiceOrder,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  toWire,
} from '@avow-finance/spec'
import { type Hex, zeroHash } from 'viem'
import { Account } from 'viem/tempo'
import { sandboxServices } from '../sandbox/services.js'
import { loadAgentItem } from '../sandbox/store.js'
import { loadSupplierItem } from '../sandbox/supplier-key.js'
import { folderWithAgent, json, noPurchaseRoute, wire } from './agent-folder.js'
import { deployment, domain, LOCK } from './sandbox-business.js'

/**
 * An order a seller's agent quoted, whose reserve the buyer's mandate hands to a person, with
 * stand-ins for Avow and the chain. A test mocks the chain reads and `mailboxContext`'s `held` and
 * `supplierProfile` over the `AskedChain` it passes. Avow's reserve check answers as though the
 * reserve landed, so a test reads what was asked of it.
 */
export interface AskedChain {
  witness: Hex | null
  onLock: { state: string } | null
  /** Whether the lock's events say the seller never accepted a reserve it gave back. */
  neverAccepted?: boolean
  profile: unknown
  /** The finalized block's time, in unix seconds. */
  finalized?: bigint
}

const BUYER = 'sandbox-buyer'
export const SELLER = 'sandbox-seller'
const HOUR = 3600n
export const REQUEST = 'c0'.repeat(16)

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

/** Two units at $50, whose $50 reserve is above the $40 the buyer's agent may reserve by itself. */
export async function quotedOrder(
  chain: AskedChain,
  caps?: { perCommitment: bigint; atOnce: bigint },
  /** Which bookings it asks about: above a $40 reserve, none, or above a price, for an order at $100. */
  rule: 'above' | 'never' | { askAbove: bigint } = 'above',
) {
  const buyer = await folderWithAgent(BUYER, {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
    ...(typeof rule === 'object'
      ? { askAbove: rule.askAbove }
      : {
          approvalRule:
            rule === 'never' ? { kind: 'never' } : { kind: 'above', amount: dollars(40) },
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
    /** The mandate versions the seller said it reads when it quoted. */
    sellerReads: null as string | null,
  }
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
    /** How a reserve ends: on the lock, approved and not on it yet, or refused with a reason. */
    reserve: 'lands' as 'lands' | 'on_its_way' | 'human_required' | 'unread',
  }
  let request: Record<string, unknown> = {}
  let quote: unknown = null
  let status = 'requested'
  let asked: Record<string, unknown> | null = null
  const order = () => ({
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
    ...(status === 'accepted'
      ? {
          reserve: { fundedIn: null, amount: String(dollars(50)), acceptBy: '1900000000' },
          acceptedIn: zeroHash.replace('00', 'bb'),
        }
      : {}),
  })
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
    if (path === SANDBOX_PATHS.serviceOrders) {
      request = body
      return json(order())
    }
    if (path.endsWith('/quote')) {
      seen.sellerReads = new Headers(init?.headers).get(MANDATE_VERSIONS_HEADER)
      quote = body
      status = 'quoted'
      return json(order())
    }
    if (path === API_PATHS.reserveApprovals) {
      seen.reserves.push(body)
      if (avow.reserve === 'human_required') {
        return json({ ok: false, decisionId: 'dec_1', reason: 'approval.human_required' })
      }
      if (avow.reserve === 'unread') {
        return json({ ok: false, decisionId: 'dec_1', reason: 'service.unavailable' })
      }
      // Avow marks the request used in the step that approves the reserve, before it lands.
      if (asked)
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
      if (!avow.finds) return json({ error: { reason: 'order.unknown', message: 'None' } }, 404)
      if (avow.reportsLate) {
        return json(
          { error: { reason: 'authorization.accept_by_passed', message: 'Too late' } },
          409,
        )
      }
      status = 'accepted'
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
    if (path === SANDBOX_PATHS.agentMandates || path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    if (path.startsWith(SANDBOX_PATHS.serviceOrders)) return json(order())
    return json({ error: { reason: 'request.invalid', message: `No route ${path}` } }, 404)
  }) as typeof globalThis.fetch

  const buying = await sandboxServices({ store: buyer.store, fetch })
  const selling = await sandboxServices({ store: seller.store, fetch })
  const { version } = await selling.publish(draft)
  const placed = await buying.order({ offer: version, quantity: 2 })
  const waiting = parseServiceOrder(order())
  if (!waiting) throw new Error("the mailbox's order didn't parse")
  await selling.sell(waiting)

  return {
    buying,
    store: buyer.store,
    fetch,
    orderId: placed.orderId,
    commitmentId: placed.commitmentId,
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

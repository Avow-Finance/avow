import {
  dollars,
  type FirmQuoteAnswerBody,
  type FirmQuoteAsk,
  type FirmQuoteAskStanding,
  firmQuoteAskJson,
  type OfferVersion,
  offerFits,
  parseOfferSearch,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  toWire,
  verifyApiRequest,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { sellFirmQuote } from '../sandbox/firm-quote-selling.js'
import { holdSale, type SellerStanding } from '../sandbox/seller-mandate.js'
import { json, wire } from './agent-folder.js'
import { searchAnswer } from './offer-search.js'
import { deployment, LOCK } from './sandbox-business.js'

/**
 * Avow's testnet as a want from an agent with no business meets it, for the MCP server's `want` and
 * `avow-sandbox want` alike: one test seller, the setup ceilings, one setup request and its
 * booking's approval, and once the agent holds authority the directory and the order path.
 */

export const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
export const BUYER = 'sandbox-zushi'

/** Tinderbrook's test H100 hour, $2 a unit with a fifth of the price charged for a no-show. */
export const h100: ServiceOfferVersion = {
  supplier: TINDERBROOK,
  item: {
    name: 'Test H100 hour',
    summary:
      'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
  },
  currency: 'USD',
  unitPrice: dollars(2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 3600n,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
}

const CEILINGS = {
  capPerCommitment: '3000000000',
  capOpenReserves: '10000000000',
  lifetime: '7776000',
  dailyLimit: '5000000000',
  maxOrderValue: '3000000000',
  maxOutstanding: '10000000000',
  sellerLifetime: '7776000',
}

/**
 * Avow's testnet as far as a want with no business needs it: the test sellers, the setup ceilings,
 * one setup request and, once the agent holds authority, the directory and the order path.
 */
export function avow(
  o: {
    /** The offer the test seller lists in place of the $2 hour. */
    offer?: ServiceOfferVersion
    /** The seller's signing key Avow registered, which a firm quote is signed by. */
    signingKey?: string
    /** Answers a firm quote ask signed by `buyerKey`, as the seller's agent would through Avow. */
    quote?: (ask: FirmQuoteAsk, buyerKey: string) => Promise<FirmQuoteAskStanding>
    /** Refuses every firm quote ask with this reason, as Avow refuses one before any seller sees it. */
    refuseQuoteAsks?: { status: number; reason: string; message: string }
    /** Whether Avow takes a buyer's withdrawal of its firm quote ask. Left out, it has no such route. */
    withdrawals?: boolean
    /** Answers every setup ask with this in place of a request that waits, such as a refusal. */
    answerSetups?: { status: number; body: unknown }
    /**
     * Refuses another ask while one waits and names the one that does, as Avow does. Left out, every
     * ask is answered with the one that waits.
     */
    oneSetupAtATime?: boolean
    /** Waited on before a setup ask is answered, so a test can read the folder with one in flight. */
    beforeSetup?: (nth: number) => Promise<void>
    /**
     * Whether Avow takes a setup that offers a budget, as its setup choices say. Left out, it does.
     * False answers as a deployment from before budgets, with no such route.
     */
    budgets?: boolean
    /** Whether Avow takes a setup that offers several bookings. Left out, it says nothing of it. */
    options?: boolean
    /**
     * Whether Avow takes a setup with no business name or country. Left out, it says nothing of it,
     * as a deployment from before they could be left out.
     */
    businessOptional?: boolean
    /** How many reads of the setup choices fail before one is answered. Left out, none does. */
    choicesFail?: number
    /** The name the test seller goes by. Left out, it's Tinderbrook's. */
    sellerName?: string
    /** What the directory holds, for a search, with the name of the business that sells it. */
    directory?: { name: string; versions: OfferVersion[] }
    /** Answers a path before anything here does, or null to leave it. */
    first?: (path: string) => Response | null
    /** Test sellers listed beside the one, each by its id with the offer it lists. */
    others?: { businessId: string; name: string; offer: ServiceOfferVersion }[]
  } = {},
) {
  const choiceReads: number[] = []
  const quoteAsks: { ask: FirmQuoteAsk; buyerKey: string }[] = []
  const standings = new Map<string, FirmQuoteAskStanding>()
  const withdrawnAsks: string[] = []
  const withdrawnBy: string[] = []
  const asks: Record<string, unknown>[] = []
  const orders: Record<string, unknown>[] = []
  const cancels: string[] = []
  const searches: unknown[] = []
  let request: Record<string, unknown> | null = null
  let mandate = `0x${'00'.repeat(32)}`
  let booking: unknown = null
  const account = '0x00000000000000000000000000000000000000c3'
  const now = () => Math.floor(Date.now() / 1000)
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const first = o.first?.(path)
    if (first) return first
    if (path === '/config.json') {
      return json({
        ...wire(deployment),
        testSellers: [
          {
            businessId: TINDERBROOK,
            name: o.sellerName ?? 'Tinderbrook Compute (test business)',
            offers: [toWire(o.offer ?? h100)],
          },
          ...(o.others ?? []).map(({ offer, ...s }) => ({ ...s, offers: [toWire(offer)] })),
        ],
      })
    }
    if (path === SANDBOX_PATHS.setupCeilings) return json(CEILINGS)
    if (path === SANDBOX_PATHS.setupChoices) {
      choiceReads.push(choiceReads.length < (o.choicesFail ?? 0) ? 503 : 200)
      if (choiceReads.at(-1) === 503) {
        return json({ error: { reason: 'service.unavailable', message: 'Try again' } }, 503)
      }
      return o.budgets === false
        ? json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
        : json({
            budget: true,
            ...(o.options === undefined ? {} : { options: o.options }),
            ...(o.businessOptional === undefined ? {} : { businessOptional: o.businessOptional }),
          })
    }
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.firmQuoteAsks && o.refuseQuoteAsks) {
      const { status, reason, message } = o.refuseQuoteAsks
      quoteAsks.push({ ask: firmQuoteAskJson.parse(body), buyerKey: signer(path, init) })
      return json({ error: { reason, message } }, status)
    }
    if (path === SANDBOX_PATHS.firmQuoteAsks && o.quote) {
      const ask = firmQuoteAskJson.parse(body)
      const buyerKey = signer(path, init)
      quoteAsks.push({ ask, buyerKey })
      const standing = await o.quote(ask, buyerKey)
      standings.set(standing.id, standing)
      return json(toWire(standing))
    }
    const withdrawing = [...standings.values()].find(
      (s) => o.withdrawals && path === SANDBOX_PATHS.firmQuoteWithdrawal(s.id),
    )
    if (withdrawing) {
      withdrawnAsks.push(withdrawing.id)
      withdrawnBy.push(signer(path, init))
      return json(toWire({ ...withdrawing, answer: { kind: 'withdrawn' } }))
    }
    if (path === SANDBOX_PATHS.setupRequests) {
      asks.push(body)
      await o.beforeSetup?.(asks.length)
      if (o.answerSetups) return json(o.answerSetups.body, o.answerSetups.status)
      // Asking again while the setup waits answers the same request, and once it lapsed a new one.
      const state = (request?.status as { state: string } | undefined)?.state
      const lapsed = state === 'expired' || (o.oneSetupAtATime === true && state === 'cancelled')
      if (o.oneSetupAtATime && request && !lapsed) {
        if (JSON.stringify(request.terms) !== JSON.stringify(body.terms)) {
          const reason = 'approval_request.already_waiting'
          return json({ error: { reason, message: 'One waits', requestId: request.id } }, 409)
        }
      }
      if (!request || lapsed) {
        request = {
          id: (lapsed ? 'cd' : 'ab').repeat(16),
          kind: 'setup',
          businessId: null,
          agentKey: signer(path, init),
          terms: body.terms,
          reason: 'new_business',
          basis: { mandate: null },
          requestedAt: String(now()),
          expiresAt: String(now() + 1800),
          status: { state: 'waiting' },
        }
      }
      return json(request)
    }
    if (request && path === SANDBOX_PATHS.setupRequest(request.id as string)) return json(request)
    if (request && path === SANDBOX_PATHS.setupCancel(request.id as string)) {
      cancels.push(request.id as string)
      request = { ...request, status: { state: 'cancelled', at: String(now()) } }
      return json(request)
    }
    if (request && path === SANDBOX_PATHS.setupBooking(request.id as string)) {
      return json({ booking })
    }
    if (path === SANDBOX_PATHS.offerSearch) {
      searches.push(body)
      const search = parseOfferSearch(body)
      if (!search.ok) throw new Error('the search parses')
      const held = (o.directory?.versions ?? []).filter((v) =>
        offerFits(search.value, v, BigInt(now())),
      )
      return json(
        searchAnswer(search.value, mandate as `0x${string}`, held, undefined, o.directory?.name),
      )
    }
    const listed = [TINDERBROOK, ...(o.others ?? []).map((s) => s.businessId)]
    const profiled = listed.find((id) => path === SANDBOX_PATHS.supplier(id))
    if (profiled) {
      return json({
        businessId: profiled,
        account,
        payee: account,
        signingKey: o.signingKey ?? account,
      })
    }
    if (path === SANDBOX_PATHS.serviceOrders) {
      // Sending the same order again, as a retry does, is still one order.
      if (!orders.some((o) => o.orderId === body.orderId)) orders.push(body)
      return json({
        ...body,
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: mandate,
        },
        requestedAt: String(now()),
        status: 'expired',
        quote: null,
      })
    }
    const order = orders[0]
    if (order && path === SANDBOX_PATHS.serviceOrder(String(order.orderId))) {
      return json({
        ...order,
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: mandate,
        },
        requestedAt: String(now()),
        status: 'expired',
        quote: null,
      })
    }
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return {
    /** The status each read of the setup choices was answered with. */
    choiceReads,
    fetch,
    asks,
    /** The id of each setup the agent cancelled, in order. */
    cancels,
    quoteAsks,
    /** The id of each firm quote ask withdrawn, in order. */
    withdrawnAsks,
    /** The key that signed each withdrawal. */
    withdrawnBy,
    orders,
    searches,
    /** Ends the setup the background wait follows, so it stops polling. */
    end: () => {
      if (request) request = { ...request, status: { state: 'expired', at: String(now()) } }
    },
    /** The person approved, and Avow is carrying the setup out. */
    execute: () => {
      if (request) {
        request = {
          ...request,
          status: { state: 'executing', at: String(now()), transaction: null },
        }
      }
    },
    /** The setup lapsed with no approval, as Avow answers it. */
    lapse: () => {
      if (request) request = { ...request, status: { state: 'expired', approvedAt: null } }
    },
    /** The person signed in to a business they already have instead, from the setup's page. */
    move: () => {
      if (request) {
        request = {
          ...request,
          status: { state: 'cancelled', at: String(now()), reason: 'setup.moved_to_connect' },
        }
      }
    },
    useMandate: (hash: string) => {
      mandate = hash
    },
    /** The approval Avow serves for the setup's booking once the page signed it. */
    useBooking: (signed: unknown) => {
      booking = signed
    },
  }
}

/** The key that signed a request to Avow. */
function signer(path: string, init?: RequestInit): string {
  const checked = verifyApiRequest({
    audience: deployment.apiUrl,
    chainId: deployment.chainId,
    method: 'POST',
    path,
    body: init?.body as Uint8Array,
    authorization: new Headers(init?.headers).get('authorization'),
  })
  if (!checked.ok) throw new Error(`the request is signed: ${checked.reason}`)
  return checked.value.credentials.signer.toLowerCase()
}

/** A seller's mandate for the test H100 hour at no less than $1.80, its price open to bargaining. */
function sellerMandateFor(signingKey: string): SellerMandate {
  return {
    mandateId: `0x${'51'.repeat(32)}`,
    businessId: TINDERBROOK,
    account: '0x00000000000000000000000000000000000acc01',
    signingKey: signingKey.toLowerCase() as `0x${string}`,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: 'Test H100 hour',
        minUnitPrice: 1_800_000n,
        maxUnitsPerOrder: 200,
        maxUnitsPerDay: 1000,
      },
    ],
    maxOrderValue: dollars(3000),
    maxOutstanding: dollars(10_000),
    maxDeliveryHorizon: 7n * 86_400n,
    minLateCancellationBps: 2000,
    minNoShowBps: 2000,
    maxFreeCancelWindow: 86_400n,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: ['unitPrice'],
    approvalRule: { kind: 'never' },
    expiry: BigInt(Math.floor(Date.now() / 1000) + 30 * 86_400),
    nonce: 1n,
    replaces: null,
  }
}

/**
 * Tinderbrook's selling agent opted in to firm quotes, answering an ask for `listed` through the
 * SDK's own `sellFirmQuote` under a seller's mandate with a $1.80 floor and a $2.00 accept-at price
 * its developer set, signed by a key made now.
 * Give `signingKey` and `quote` to `avow`, so Avow registers that key and carries the ask to it.
 */
export function quotingSeller(listed: ServiceOfferVersion) {
  const seller = privateKeyToAccount(generatePrivateKey())
  const mandate = sellerMandateFor(seller.address)
  const answered: FirmQuoteAnswerBody[] = []
  let asked = 0
  const quote = async (ask: FirmQuoteAsk, buyerKey: string): Promise<FirmQuoteAskStanding> => {
    const waiting: FirmQuoteAskStanding = {
      // Each ask is its own, the first under the id the tests name.
      id: (0xcd + asked++).toString(16).repeat(16),
      buyerKey: buyerKey as `0x${string}`,
      seller: TINDERBROOK,
      ask,
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + 120),
      answer: { kind: 'waiting' },
    }
    const now = BigInt(Math.floor(Date.now() / 1000))
    await sellFirmQuote(
      {
        businessId: TINDERBROOK,
        published: async () => [listed],
        sellerStanding: async () =>
          ({
            state: 'in_force',
            notice: '',
            chain: { current: { hash: `0x${'5e'.repeat(32)}`, signed: { message: mandate } } },
          }) as unknown as SellerStanding,
        signing: seller,
        settlement: {
          arbiter: deployment.arbiter,
          day90SupplierShareBps: deployment.day90SupplierShareBps,
        },
        factory: { chainId: deployment.chainId, verifyingContract: deployment.factory },
        checkSale: async (standing, sale) =>
          holdSale(
            standing,
            { ...sale, signingKey: seller.address, ledger: { unitsToday: 0, outstanding: 0n } },
            now,
          ),
        answer: async (_id, body) => {
          answered.push(body)
        },
        keep: async () => {},
        now: () => now,
      },
      waiting,
      { firmQuotes: true, acceptAt: dollars(2) },
    )
    const body = answered.at(-1)
    return {
      ...waiting,
      answer:
        body && 'quote' in body
          ? { kind: 'quoted', quote: body.quote }
          : { kind: 'declined', reason: body?.decline ?? 'supplier.not_authorized' },
    }
  }
  return {
    signingKey: seller.address,
    quote,
    answered,
  }
}

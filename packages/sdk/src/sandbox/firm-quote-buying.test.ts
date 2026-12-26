import {
  type FirmQuoteAsk,
  type FirmQuoteAskStanding,
  SANDBOX_PATHS,
  type SandboxDeployment,
  type ServiceOfferVersion,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type FirmQuoteOutcome, sandboxFirmQuoteAsker } from './firm-quote-buying.js'

const DEPLOYMENT = {
  chainId: 42431,
  rpcUrl: 'https://rpc.example.test',
  apiUrl: 'https://api.example.test',
  supplierUrl: 'https://supplier.example.test',
  factory: '0x00000000000000000000000000000000000fac70',
  token: '0x20c0000000000000000000000000000000000001',
  arbiter: '0x000000000000000000000000000000000000a4b1',
  day90SupplierShareBps: 5000,
} as SandboxDeployment

const SELLER = `sandbox-${'7a'.repeat(20)}`
const ASK_ID = 'ab'.repeat(16)

/** The demo's test H100 hour, listed at $2.20 with its price open to bargaining. */
const OFFER: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Test H100 hour', summary: 'A test hour of H100 time from a test business.' },
  currency: 'USD',
  unitPrice: 2_200_000n,
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 3600n,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * 86_400n },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

/** 8 H100s for 24 hours, opened at the want's $1.76. */
const ASK: FirmQuoteAsk = {
  offer: OFFER,
  quantity: 192,
  unitPrice: 1_760_000n,
  leadTime: 3600n,
  builtAt: 1_800_000_000n,
  commitmentId: `0x${'11'.repeat(32)}`,
  salt: `0x${'22'.repeat(32)}`,
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(toWire(body)), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** A refusal in Avow's own shape. */
const refusal = (status: number, reason: string, message = `refused: ${reason}`) =>
  json({ error: { reason, message } }, status)

/**
 * An asker signed by a key made here, over a fetch that answers the ask with `asked` and each read
 * of it with `read`, and waits no real time between reads.
 */
function askerOver(o: {
  asked: (key: Address) => Response | Promise<Response>
  read?: (key: Address) => Response | Promise<Response>
}) {
  const keyHex: Hex = generatePrivateKey()
  const key = privateKeyToAddress(keyHex)
  const answer: typeof globalThis.fetch = async (url) =>
    String(url).endsWith(SANDBOX_PATHS.firmQuoteAsks) ? o.asked(key) : (o.read ?? o.asked)(key)
  return sandboxFirmQuoteAsker({
    deployment: DEPLOYMENT,
    keyHex,
    fetch: answer,
    waitMs: 6_000,
    every: 2_000,
    sleep: async () => {},
  })
}

/** Every request refused with this status and reason. */
const refusedWith = (status: number, reason: string, message?: string) =>
  askerOver({ asked: () => refusal(status, reason, message) })

/** Avow's standing of the ask, for `key`, with this answer. */
const standing = (
  key: Address,
  answer: FirmQuoteAskStanding['answer'],
  ask: FirmQuoteAsk = ASK,
): FirmQuoteAskStanding => ({
  id: ASK_ID,
  buyerKey: key,
  seller: SELLER,
  ask,
  expiresAt: ASK.builtAt + 120n,
  answer,
})

const waiting = (key: Address) => json(standing(key, { kind: 'waiting' }), 201)

describe("how a buying agent reads Avow's refusal of a firm quote ask", () => {
  it('reads only a route Avow says it lacks as a deployment that carries no asks', async () => {
    const absent = refusedWith(404, 'request.invalid', 'No such route')
    expect(await absent.ask(ASK)).toEqual({ kind: 'unavailable' })
  })

  it("reads a seller with no signed opt-in as one that doesn't answer", async () => {
    expect(await refusedWith(409, 'firm_quote.unavailable').ask(ASK)).toEqual({
      kind: 'not_answering',
    })
  })

  it.each<[number, string]>([
    [404, 'offer.unknown'],
    [429, 'sandbox.limit_reached'],
    [409, 'firm_quote.already_waiting'],
    [409, 'terms.not_negotiable'],
    [401, 'message.expired'],
  ])('reports a %i refusal with %s as refused, with its reason', async (status, reason) => {
    const outcome: FirmQuoteOutcome = await refusedWith(status, reason).ask(ASK)
    expect(outcome).toEqual({ kind: 'refused', reason })
  })

  it('reports a refusal of a later read of the ask as refused too', async () => {
    const asker = askerOver({
      asked: waiting,
      read: () => refusal(429, 'sandbox.limit_reached'),
    })
    expect(await asker.ask(ASK)).toEqual({ kind: 'refused', reason: 'sandbox.limit_reached' })
  })
})

describe('how a buying agent reads what comes back', () => {
  it('reads an ask still waiting when it stops waiting as no answer', async () => {
    expect(await askerOver({ asked: waiting }).ask(ASK)).toEqual({
      kind: 'no_answer',
      askId: ASK_ID,
    })
  })

  it('reads an ask that lapsed unanswered as no answer', async () => {
    const asker = askerOver({
      asked: waiting,
      read: (key) => json(standing(key, { kind: 'lapsed' }), 200),
    })
    expect(await asker.ask(ASK)).toEqual({ kind: 'no_answer' })
  })

  it('reads a decline as the seller gave it', async () => {
    const asker = askerOver({
      asked: (key) =>
        json(standing(key, { kind: 'declined', reason: 'terms.not_negotiable' }), 201),
    })
    expect(await asker.ask(ASK)).toEqual({ kind: 'declined', reason: 'terms.not_negotiable' })
  })

  it("reads an answer for another key or another ask as one it can't use", async () => {
    const otherKey = askerOver({
      asked: () =>
        json(standing(privateKeyToAddress(generatePrivateKey()), { kind: 'waiting' }), 201),
      read: () =>
        json(standing(privateKeyToAddress(generatePrivateKey()), { kind: 'lapsed' }), 200),
    })
    expect(await otherKey.ask(ASK)).toEqual({ kind: 'unusable', reason: 'firm_quote.mismatch' })
    const otherAsk = askerOver({
      asked: (key) => json(standing(key, { kind: 'lapsed' }, { ...ASK, quantity: 100 }), 201),
    })
    expect(await otherAsk.ask(ASK)).toEqual({ kind: 'unusable', reason: 'firm_quote.mismatch' })
  })

  it("reads an answer that doesn't parse as one it can't use", async () => {
    const asker = askerOver({ asked: () => json({ id: ASK_ID }, 201) })
    expect(await asker.ask(ASK)).toEqual({ kind: 'unusable', reason: 'message.invalid' })
  })
})

describe('a request with no definite answer', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is read as no answer, since Avow may still hold the ask', async () => {
    vi.useFakeTimers()
    const asker = askerOver({
      asked: () => {
        throw new TypeError('fetch failed')
      },
    })
    const outcome = asker.ask(ASK)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await outcome).toEqual({ kind: 'no_answer' })
  })
})

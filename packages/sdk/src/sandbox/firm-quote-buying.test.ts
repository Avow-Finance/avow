import { type FirmQuoteAsk, type SandboxDeployment, toWire } from '@avow-finance/spec'
import { generatePrivateKey } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { sandboxFirmQuoteAsker } from './firm-quote-buying.js'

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

const ASK = {
  offer: {},
  quantity: 192,
  unitPrice: 1_760_000n,
  leadTime: 3600n,
  builtAt: 1_800_000_000n,
  commitmentId: `0x${'11'.repeat(32)}`,
  salt: `0x${'22'.repeat(32)}`,
} as unknown as FirmQuoteAsk

/** An asker over a fetch that answers every request with this status and refusal. */
function refusedWith(status: number, reason: string, message = `refused: ${reason}`) {
  const answer: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify(toWire({ error: { reason, message } })), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  return sandboxFirmQuoteAsker({
    deployment: DEPLOYMENT,
    keyHex: generatePrivateKey(),
    fetch: answer,
    sleep: async () => {},
  })
}

describe("how a buying agent reads Avow's refusal of a firm quote ask", () => {
  it('reads only a route Avow says it lacks as a deployment that carries no asks', async () => {
    const absent = refusedWith(404, 'request.invalid', 'No such route')
    expect(await absent.ask(ASK)).toEqual({ kind: 'unavailable' })
    // A 404 for anything else, such as an offer Avow doesn't list, is no answer.
    expect(await refusedWith(404, 'offer.unknown').ask(ASK)).toEqual({ kind: 'no_answer' })
  })

  it("reads a seller with no signed opt-in as one that doesn't answer", async () => {
    expect(await refusedWith(409, 'firm_quote.unavailable').ask(ASK)).toEqual({
      kind: 'not_answering',
    })
  })

  it('reads a limit as no answer, so the want falls back', async () => {
    expect(await refusedWith(429, 'sandbox.limit_reached').ask(ASK)).toEqual({ kind: 'no_answer' })
  })
})

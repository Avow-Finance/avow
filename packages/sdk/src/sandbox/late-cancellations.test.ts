import {
  API_PATHS,
  LATE_CANCELLATIONS_ASKED_MAX,
  newRequestId,
  SANDBOX_PATHS,
  signApiRequest,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { agentRequestKey } from '../http.js'
import { deployment, domain } from '../test/sandbox-business.js'
import { cancelledLateOf, lateCancellations } from './late-cancellations.js'

const root = Account.fromSecp256k1(generatePrivateKey())
const agentKey = Account.fromSecp256k1(generatePrivateKey(), { access: root.address })
const idOf = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`

/** Avow's record of one cancellation, whose timestamp names the request that carried it. */
async function recorded(commitmentId: Hex, cancelledAt: bigint) {
  const signed = await signApiRequest({
    key: agentRequestKey(agentKey),
    domain,
    audience: deployment.apiUrl,
    method: 'POST',
    path: API_PATHS.cancellations(commitmentId),
    body: new TextEncoder().encode('{}'),
    requestId: newRequestId(),
    expiry: cancelledAt + 100n,
  })
  const { signer, requestId, expiry, bodyHash } = signed.request.message
  return {
    commitmentId,
    cancelledAt,
    timestamp: {
      type: 'Timestamp',
      schemaVersion: '1',
      chainId: domain.chainId,
      lock: domain.verifyingContract,
      message: { requestHash: signed.digest, receivedAt: cancelledAt },
      signature: `0x${'ab'.repeat(65)}`,
    },
    cancelledBy: { signer, requestId, expiry, bodyHash },
  }
}

/** Avow answering each read in turn, keeping the ids it was asked about. */
function avow(answers: (() => Promise<Response> | Response)[]) {
  const asked: Hex[][] = []
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(new URL(String(input)).pathname).toBe(SANDBOX_PATHS.lateCancellations)
    const body = JSON.parse(await new Response(init?.body).text())
    asked.push(body.commitmentIds)
    return (answers[asked.length - 1] ?? (() => new Response('{}', { status: 500 })))()
  }) as typeof fetch
  const read = (ids: readonly Hex[]) =>
    lateCancellations({ apiUrl: deployment.apiUrl, agentKey, domain, send }, ids)
  return { asked, read }
}
const answer = (cancellations: unknown[]) => () => Response.json(toWire({ cancellations }))
const refused = (status: number, reason: string) => () =>
  Response.json({ error: { reason, message: 'No' } }, { status })

describe('an agent asking Avow for its late cancellations', () => {
  it('tells apart one Avow recorded, one it recorded none for, and asks nothing about nothing', async () => {
    const { asked, read } = avow([answer([await recorded(idOf(1), 1_800_000_000n)])])
    expect(await read([idOf(1), idOf(2), idOf(1)])).toEqual(
      new Map([
        [idOf(1), 1_800_000_000n],
        [idOf(2), null],
      ]),
    )
    expect(asked).toEqual([[idOf(1), idOf(2)]])
    expect((await avow([]).read([])).size).toBe(0)
  })

  it('leaves out every booking Avow refused to answer about, a revoked agent among them', async () => {
    const { read } = avow([refused(403, 'agent.revoked')])
    expect((await read([idOf(1)])).size).toBe(0)
    const wrong = avow([answer([{ commitmentId: idOf(1), cancelledAt: 5n }])])
    expect((await wrong.read([idOf(1)])).size).toBe(0)
  })

  it('reads more than one answer holds, and stops at the first it does not get', async () => {
    const most = LATE_CANCELLATIONS_ASKED_MAX
    const ids = Array.from({ length: 2 * most + 1 }, (_, i) => idOf(i + 1))
    const { asked, read } = avow([answer([]), refused(429, 'sandbox.limit_reached')])
    const heard = await read(ids)
    expect(asked.map((a) => a.length)).toEqual([most, most])
    expect([...heard.keys()]).toEqual(ids.slice(0, most))
  })

  it("keeps the folder's record where Avow says nothing, or names none", () => {
    expect(cancelledLateOf(undefined, undefined)).toEqual({
      cancelledAt: null,
      cancelledFrom: null,
    })
    expect(cancelledLateOf(null, undefined)).toEqual({ cancelledAt: null, cancelledFrom: 'avow' })
    expect(cancelledLateOf(7n, 5n)).toEqual({ cancelledAt: 7n, cancelledFrom: 'avow' })
    for (const said of [undefined, null]) {
      expect(cancelledLateOf(said, 5n)).toEqual({ cancelledAt: 5n, cancelledFrom: 'folder' })
    }
  })
})

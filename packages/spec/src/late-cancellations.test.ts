import type { Hex } from 'viem'
import { beforeAll, describe, expect, it } from 'vitest'
import { API_PATHS } from './api.js'
import { encodeApiBody, newRequestId, signApiRequest } from './api-request.js'
import { LATE_CANCELLATIONS_ASKED_MAX, parseLateCancellations } from './late-cancellations.js'
import { CHAIN_ID, DOMAIN, id, LOCK, newKey, OTHER_LOCK, START } from './test-helpers.js'
import { toWire } from './wire.js'

const agent = newKey()
const audience = 'https://api.testnet.avow.finance'
const SIG = `0x${'ab'.repeat(65)}` as const
const AT = START + 12n

/** One entry as Avow answers it, for a request that cancelled `commitmentId` or another path. */
async function entry(commitmentId: Hex, o: { path?: string; lock?: Hex; at?: bigint } = {}) {
  const signed = await signApiRequest({
    key: { address: agent.address, signDigest: (hash) => agent.sign({ hash }) },
    domain: DOMAIN,
    audience,
    method: 'POST',
    path: o.path ?? API_PATHS.cancellations(commitmentId),
    body: encodeApiBody({}),
    requestId: newRequestId(),
    expiry: START + 100n,
  })
  const { signer, requestId, expiry, bodyHash } = signed.request.message
  return {
    commitmentId,
    cancelledAt: AT,
    timestamp: {
      type: 'Timestamp',
      schemaVersion: '1',
      chainId: CHAIN_ID,
      lock: o.lock ?? LOCK,
      message: { requestHash: signed.digest, receivedAt: o.at ?? AT },
      signature: SIG,
    },
    cancelledBy: { signer, requestId, expiry, bodyHash },
  }
}

const [a, b, nobodys] = [id('a'), id('b'), id('nobody')] as [Hex, Hex, Hex]
const read = (cancellations: unknown, asked: readonly Hex[] = [a, b]) =>
  parseLateCancellations(JSON.parse(JSON.stringify(toWire({ cancellations }))), {
    chainId: CHAIN_ID,
    lock: LOCK,
    audience,
    asked,
  })

describe("Avow's record of an agent's late cancellations", () => {
  let first: Awaited<ReturnType<typeof entry>>
  beforeAll(async () => {
    first = await entry(a)
  })

  it('gives each one with its time, and none where Avow recorded none', async () => {
    expect(read([first, await entry(b)])).toEqual({
      ok: true,
      value: [
        { commitmentId: a, cancelledAt: AT },
        { commitmentId: b, cancelledAt: AT },
      ],
    })
    expect(read([])).toEqual({ ok: true, value: [] })
  })

  it('refuses a booking nobody asked about, and one named twice', async () => {
    expect(read([first, await entry(nobodys)]).ok).toBe(false)
    expect(read([first, first]).ok).toBe(false)
  })

  it("refuses the whole answer when one entry's timestamp names anything but its own cancellation", async () => {
    const { cancelledBy: _, ...unnamed } = first
    const wrong = [
      await entry(b, { path: API_PATHS.cancellations(a) }),
      await entry(b, { path: API_PATHS.startRequests(b) }),
      await entry(b, { lock: OTHER_LOCK }),
      await entry(b, { at: AT + 1n }),
      { ...first, commitmentId: b },
      { ...unnamed, commitmentId: b },
      // One that names no request, timed on a digest its reader could take for its own.
      {
        ...unnamed,
        commitmentId: b,
        timestamp: { ...first.timestamp, message: { requestHash: b, receivedAt: AT } },
      },
    ]
    for (const entries of wrong) expect(read([first, entries]).ok).toBe(false)
  })

  it('refuses an answer longer than one read can name, or of another shape', () => {
    expect(read(Array.from({ length: LATE_CANCELLATIONS_ASKED_MAX + 1 }, () => first)).ok).toBe(
      false,
    )
    expect(read(undefined).ok).toBe(false)
    expect(read([{ ...first, note: 'more' }]).ok).toBe(false)
  })
})

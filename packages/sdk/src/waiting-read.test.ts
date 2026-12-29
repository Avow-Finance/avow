import {
  type AvowDomain,
  type RequestKey,
  VERSION_HEADER,
  WAIT_AFTER_HEADER,
  WAIT_HEADER,
  WAIT_SECONDS_MAX,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { AvowApiError, avowRequests, newReadCursor, QUICK_ANSWER_MS } from './http.js'
import { type Heard, pauseUnlessTold, restUntilNews, watchedInbox } from './sandbox/told.js'

// The key is generated for the run and held only in memory.
const account = privateKeyToAccount(generatePrivateKey())
const key: RequestKey = { address: account.address, signDigest: (hash) => account.sign({ hash }) }
const domain: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000010c4',
}
const AUDIENCE = 'https://api.testnet.avow.finance'
const PATH = '/v1/sandbox/firm-quotes/ab'
const V1 = '1'.repeat(32)
const V2 = '2'.repeat(32)

type Seen = { headers: Headers; signal: AbortSignal | null | undefined }
const answer = (body: unknown, version?: string) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(version ? { [VERSION_HEADER]: version } : {}),
    },
  })

/** A stand-in for Avow that records each request's headers and answers from a script. */
function fakeApi(answers: ((seen: Seen) => Response | Promise<Response>)[]) {
  const seen: Seen[] = []
  const fetcher = (async (_url: string | URL | Request, init: RequestInit = {}) => {
    const request = { headers: new Headers(init.headers), signal: init.signal }
    seen.push(request)
    const next = answers[Math.min(seen.length - 1, answers.length - 1)]
    if (!next) throw new Error('no answer scripted')
    return next(request)
  }) as typeof fetch
  const send = avowRequests({ baseUrl: AUDIENCE, key, fetch: fetcher, retryFor: 2n, retryWait: 5 })
  const read = (more: object = {}) =>
    send({
      domain,
      path: PATH,
      body: {},
      read: (json) => ({ ok: true as const, value: json as { n: number } }),
      ...more,
    })
  return { seen, read }
}

describe('a read that waits on Avow', () => {
  it('sends no wait header without a cursor, as every read did before', async () => {
    const api = fakeApi([() => answer({ n: 1 }, V1)])
    await api.read()
    expect(api.seen[0]?.headers.get(WAIT_HEADER)).toBeNull()
    expect(api.seen[0]?.headers.get(WAIT_AFTER_HEADER)).toBeNull()
  })

  it('asks Avow to hold the read past the last version its cursor saw', async () => {
    const api = fakeApi([() => answer({ n: 1 }, V1), () => answer({ n: 2 }, V2)])
    const cursor = newReadCursor()
    expect(await api.read({ cursor })).toEqual({ n: 1 })
    // Nothing to wait past yet, so the first read names no version.
    expect(api.seen[0]?.headers.get(WAIT_HEADER)).toBe(String(WAIT_SECONDS_MAX))
    expect(api.seen[0]?.headers.get(WAIT_AFTER_HEADER)).toBeNull()
    expect(cursor).toMatchObject({ state: 'told', version: V1 })
    expect(await api.read({ cursor })).toEqual({ n: 2 })
    expect(api.seen[1]?.headers.get(WAIT_AFTER_HEADER)).toBe(V1)
    expect(cursor).toMatchObject({ state: 'told', version: V2 })
  })

  it('reads an answer with no version as a deployment that holds no reads, and keeps its place', async () => {
    const api = fakeApi([() => answer({ n: 1 }, V1), () => answer({ n: 1 })])
    const cursor = newReadCursor()
    await api.read({ cursor })
    await api.read({ cursor })
    // The caller pauses by itself now, and still names the version it last saw.
    expect(cursor).toMatchObject({ state: 'untold', version: V1 })
    const never = newReadCursor()
    const old = fakeApi([() => answer({ n: 1 })])
    await old.read({ cursor: never })
    expect(never).toMatchObject({ state: 'untold', version: null })
  })

  it('never asks for longer than Avow holds a read, and asks for none to only learn the version', async () => {
    const api = fakeApi([() => answer({ n: 1 }, V1)])
    const cursor = newReadCursor()
    await api.read({ cursor, waitMs: 600_000 })
    await api.read({ cursor, waitMs: 4_200 })
    await api.read({ cursor, waitMs: 0 })
    expect(api.seen.map((s) => s.headers.get(WAIT_HEADER))).toEqual([
      String(WAIT_SECONDS_MAX),
      '5',
      '0',
    ])
  })

  it('stops when its caller stops it, and sends nothing again', async () => {
    const stop = new AbortController()
    const api = fakeApi([
      ({ signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    ])
    const cursor = newReadCursor()
    cursor.version = V1
    cursor.state = 'told'
    const held = api.read({ cursor, signal: stop.signal })
    setTimeout(() => stop.abort(new Error('stopped')), 20)
    await expect(held).rejects.toThrow('stopped')
    expect(api.seen).toHaveLength(1)
  })

  it('leaves a cursor as it was when Avow refuses the read', async () => {
    const api = fakeApi([
      () =>
        new Response(JSON.stringify({ error: { reason: 'order.unknown', message: 'unknown' } }), {
          status: 404,
        }),
    ])
    const cursor = newReadCursor()
    await expect(api.read({ cursor })).rejects.toBeInstanceOf(AvowApiError)
    expect(cursor).toEqual(newReadCursor())
  })
})

describe('what a loop does before it reads again', () => {
  const slept: number[] = []
  const sleep = async (ms: number) => {
    slept.push(ms)
  }

  it('reads at once the first time, and whenever Avow holds its reads', async () => {
    slept.length = 0
    const cursor = newReadCursor()
    const started = Date.now()
    expect(await pauseUnlessTold(cursor, 3_000, undefined, sleep)).toBe(false)
    cursor.state = 'told'
    cursor.version = V1
    cursor.readAt = Date.now()
    expect(await pauseUnlessTold(cursor, 3_000, undefined, sleep)).toBe(false)
    expect(slept).toEqual([])
    // The first answer names no version to wait past, so the next read follows it at once.
    expect(Date.now() - started).toBeLessThan(QUICK_ANSWER_MS / 2)
  })

  it('pauses as it always did when the deployment holds no reads', async () => {
    slept.length = 0
    const cursor = newReadCursor()
    cursor.state = 'untold'
    expect(await pauseUnlessTold(cursor, 3_000, undefined, sleep)).toBe(true)
    expect(slept).toEqual([3_000])
  })

  it('rests a moment after a quick answer to a read Avow could have held, so nothing spins', async () => {
    const api = fakeApi([() => answer({ n: 1 }, V1), () => answer({ n: 2 }, V2)])
    const cursor = newReadCursor()
    await api.read({ cursor })
    expect(cursor.quick).toBe(false)
    // This read named a version and was answered at once all the same.
    await api.read({ cursor })
    expect(cursor.quick).toBe(true)
    const started = Date.now()
    await pauseUnlessTold(cursor, 3_000)
    expect(Date.now() - started).toBeGreaterThanOrEqual(QUICK_ANSWER_MS - 20)
  })

  it('stops with the signal’s reason', async () => {
    const stop = new AbortController()
    stop.abort(new Error('stopped'))
    await expect(pauseUnlessTold(newReadCursor(), 3_000, stop.signal)).rejects.toThrow('stopped')
  })
})

describe('a selling agent’s rest between passes', () => {
  const told = (version: string) => ({
    state: 'told' as const,
    version,
    readAt: Date.now(),
    quick: false,
  })

  it('rests the whole time when no list has been read, or Avow holds no reads', async () => {
    const slept: number[] = []
    const fresh = watchedInbox(async () => {
      throw new Error('never read')
    })
    await restUntilNews([fresh], 5_000, {
      sleep: async (ms) => {
        slept.push(ms)
      },
    })
    expect(slept).toEqual([5_000])
  })

  it('ends when one list changes, stops the other reads and moves no cursor', async () => {
    const stopped: boolean[] = []
    const quiet = watchedInbox(
      (_cursor, _ms, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            stopped.push(true)
            reject(signal.reason)
          })
        }),
    )
    Object.assign(quiet.cursor, told(V1))
    const busy = watchedInbox(async (cursor, waitMs) => {
      expect(waitMs).toBe(5_000)
      await new Promise((r) => setTimeout(r, 30))
      Object.assign(cursor, told(V2))
    })
    Object.assign(busy.cursor, told(V1))
    const started = Date.now()
    await restUntilNews([quiet, busy], 5_000)
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(stopped).toEqual([true])
    // The loop's own next read still finds the change.
    expect(busy.cursor.version).toBe(V1)
  })

  it('is woken once by a list whose cursor nobody moves, and never spins on it', async () => {
    // Avow, 20 ms away: a held read past the version it has now waits, and any other is answered.
    let version = V2
    const reads: (string | null)[] = []
    const over = (stand: string) => {
      const inbox = watchedInbox(async (cursor, waitMs, signal) => {
        reads.push(cursor.version)
        await new Promise((r) => setTimeout(r, 20))
        const until = Date.now() + waitMs
        while (cursor.version === version && Date.now() < until) {
          if (signal.aborted) throw signal.reason
          await new Promise((r) => setTimeout(r, 5))
        }
        Object.assign(cursor, told(version))
      })
      Object.assign(inbox.cursor, told(stand))
      return inbox
    }
    // The list changed and whoever reads it is busy, so its cursor stays at V1.
    const stale = over(V1)
    const heard: Heard = new Map()
    let passes = 0
    const started = Date.now()
    while (Date.now() - started < 2_000) {
      await restUntilNews([stale], 600, { heard })
      passes += 1
    }
    // One pass for the news, then one each 600 ms, as a plain pause gives.
    expect(passes).toBeLessThanOrEqual(5)
    expect(reads.length).toBe(passes)
    // The next version still wakes it early.
    const next = Date.now()
    setTimeout(() => {
      version = '3'.repeat(32)
    }, 300)
    await restUntilNews([stale], 5_000, { heard })
    expect(Date.now() - next).toBeLessThan(1_000)
    // Once the list is read again, the loop waits past what was read.
    Object.assign(stale.cursor, told(version))
    const quiet = Date.now()
    await restUntilNews([stale], 400, { heard })
    expect(Date.now() - quiet).toBeGreaterThanOrEqual(380)
  })

  it('rests the time that’s left when a read fails or comes back with nothing new', async () => {
    const slept: number[] = []
    const sleep = async (ms: number) => {
      slept.push(ms)
    }
    const failing = watchedInbox(async () => {
      throw new Error('no answer')
    })
    Object.assign(failing.cursor, told(V1))
    await restUntilNews([failing], 5_000, { sleep })
    const unchanged = watchedInbox(async () => {})
    Object.assign(unchanged.cursor, told(V1))
    await restUntilNews([unchanged], 5_000, { sleep })
    expect(slept).toHaveLength(2)
    for (const ms of slept) expect(ms).toBeGreaterThan(4_000)
  })

  it('stops with the signal’s reason, as a pause does', async () => {
    const stop = new AbortController()
    const held = watchedInbox(
      (_cursor, _ms, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        }),
    )
    Object.assign(held.cursor, told(V1))
    const rest = restUntilNews([held], 5_000, { signal: stop.signal })
    setTimeout(() => stop.abort(new Error('stopped')), 20)
    await expect(rest).rejects.toThrow('stopped')
  })
})

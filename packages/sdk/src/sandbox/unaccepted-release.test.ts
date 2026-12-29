import { zeroAddress, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import { type MailboxContext, reportFunded } from './mailbox-context.js'
import { releasedUnaccepted, unacceptedReleaseOn } from './unaccepted-release.js'

/** A read that finds these steps, each page as far as the next, up to the final block. */
const logged = (...pages: { code: string; cause?: string }[][]) => {
  const starts: (bigint | undefined)[] = []
  const read = async (from?: bigint) => {
    starts.push(from)
    const at = from === undefined ? 0 : Number(from)
    const next = at + 1 < pages.length ? BigInt(at + 1) : null
    return { events: pages[at] ?? [], next, readTo: 0n, unread: [] } as never
  }
  return { read, starts }
}
const took = { code: 'reserve.locked' }
const accepted = { code: 'reserve.accepted' }
const released = (cause: string) => ({ code: 'reserve.released', cause })

describe('a reserve the lock gave back since its seller never accepted it', () => {
  it('is one released at the acceptance deadline, or by Avow before anyone accepted', async () => {
    for (const cause of ['not_accepted', 'returned_by_avow']) {
      expect(await releasedUnaccepted(logged([took, released(cause)]).read)).toBe(true)
    }
  })

  it('is never one the seller accepted first, however it ended', async () => {
    for (const cause of ['reached_release_date', 'supplier_consent', 'cancelled_in_time']) {
      expect(await releasedUnaccepted(logged([took, accepted, released(cause)]).read)).toBe(false)
    }
    const charged = [took, accepted, { code: 'charge.reported' }, { code: 'charge.confirmed' }]
    expect(await releasedUnaccepted(logged(charged).read)).toBe(false)
  })

  it('is none its business cancelled free, or one whose release is not final yet', async () => {
    expect(await releasedUnaccepted(logged([took, released('cancelled_in_time')]).read)).toBe(false)
    expect(await releasedUnaccepted(logged([took]).read)).toBe(false)
  })

  it('is read on from page to page until the release shows', async () => {
    const pages = logged([took], [], [released('not_accepted')])
    expect(await releasedUnaccepted(pages.read)).toBe(true)
    expect(pages.starts).toEqual([undefined, 1n, 2n])
    // An acceptance on an earlier page still counts.
    expect(await releasedUnaccepted(logged([accepted], [released('not_accepted')]).read)).toBe(
      false,
    )
  })
})

it('searches the lock from a few minutes before the order was built, through the final block', async () => {
  // A block a second, so each block's number is its time.
  const searched: [bigint, bigint][] = []
  const source = {
    chainId: 42431,
    finalBlock: async () => ({ number: 9_000n, at: 9_000n }),
    blockTime: async (n: bigint) => n,
    transactions: async (_lock: unknown, _id: unknown, from: bigint, to: bigint) => {
      searched.push([from, to])
      return []
    },
    receipt: async () => {
      throw new Error('there is none')
    },
  }
  const of = { lock: zeroAddress, commitmentId: zeroHash, builtAt: 5_000n }
  expect(await unacceptedReleaseOn(source, of)).toBe(false)
  expect(searched[0]?.[0]).toBe(4_700n)
  expect(searched.at(-1)?.[1]).toBe(9_000n)
})

describe('reporting a reserve that landed', () => {
  const report = (o: {
    state: string
    unaccepted?: boolean
    refuses?: string
    funded?: boolean
  }) => {
    const seen = { reports: 0, events: 0 }
    const context = {
      held: async () => ({ state: o.state }),
      unacceptedRelease: async () => {
        seen.events++
        return o.unaccepted === true
      },
      reportReserved: async () => {
        seen.reports++
        if (!o.refuses) return 'the order'
        throw new AvowApiError('No', {
          status: 409,
          reason: o.refuses as never,
          requestId: zeroHash,
          definite: true,
        })
      },
    } as unknown as MailboxContext
    const fundedIn = o.funded ? zeroHash : null
    const read = () => ({ ok: true as const, value: 'the order' })
    const call = { commitmentId: zeroHash, builtAt: 1n, fundedIn, path: '/reserved', read }
    return { seen, answer: reportFunded(context, call) }
  }

  it('answers null without a report once the reserve went back unaccepted', async () => {
    const r = report({ state: 'released', unaccepted: true })
    expect(await r.answer).toBeNull()
    expect(r.seen.reports).toBe(0)
  })

  it('answers null when Avow says the seller is too late, and passes on any other refusal', async () => {
    const late = report({ state: 'reserved', refuses: 'authorization.accept_by_passed' })
    expect(await late.answer).toBeNull()
    // A lagging node can hide a reserve that stands, so this alone never means it was missed.
    const missing = report({ state: 'released', refuses: 'chain.reserve_missing' })
    await expect(missing.answer).rejects.toMatchObject({ reason: 'chain.reserve_missing' })
  })

  it('reads no events for a reserve this run funded, or one the lock still holds or charged', async () => {
    for (const o of [
      { state: 'released', funded: true },
      { state: 'accepted' },
      { state: 'charged' },
    ]) {
      const r = report(o)
      expect(await r.answer).toBe('the order')
      expect(r.seen.events).toBe(0)
    }
  })
})

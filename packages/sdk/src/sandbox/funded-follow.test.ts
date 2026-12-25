import type { LockedBacking } from '@avow-finance/verifier'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { first, NOW } from '../test/quoted-want.js'
import {
  FUNDED_SEEN_WITHIN,
  type FundedFollowDeps,
  followFunded,
  fundedBookingProblem,
  fundedStanding,
} from './funded-follow.js'

const { booking } = first
const FUNDED_IN: Hex = `0x${'f0'.repeat(32)}`
const ACCEPT_BY = NOW + 900n
/** The lock's record of the booking as the passkey funded it: test dollars have six decimals. */
const reserved = {
  state: 'reserved',
  termsHash: booking.termsHash,
  amount: booking.reserve,
  acceptBy: ACCEPT_BY,
  mandateHash: `0x${'3a'.repeat(32)}`,
} as LockedBacking

/** A lock that shows `reads` in turn and then goes on showing the last, with a clock a pause moves. */
function chain(reads: (LockedBacking | null)[], o: { deskFails?: boolean; kept?: boolean } = {}) {
  let at = 0
  let now = NOW
  const calls: string[] = []
  const desk = async (name: string) => {
    calls.push(name)
    if (o.deskFails) throw new Error('Avow is unreachable')
  }
  const deps: FundedFollowDeps = {
    held: async () => reads[Math.min(at++, reads.length - 1)] ?? null,
    decimals: 6,
    intents: {
      idOf: async () => (o.kept ? 'kept-purchase' : null),
      begin: async (attempt, intent) => {
        expect(attempt).toMatchObject({ commitmentId: booking.commitmentId, order: null })
        expect(intent.newPurchase).toBe('purchase-1')
        return desk('begin')
      },
      agreed: async (_id, r) => {
        expect(r).toMatchObject({ termsHash: booking.termsHash, acceptBy: ACCEPT_BY })
        return desk('agreed')
      },
      funded: async (_id, fundedIn) => {
        expect(fundedIn).toBe(FUNDED_IN)
        return desk('funded')
      },
      accepted: async () => desk('accepted'),
    },
    goods: (offer, quantity) => ({ supplier: offer.supplier, item: offer.item.name, quantity }),
    record: async () => {
      calls.push('record')
    },
    now: () => now,
    pause: async (ms) => {
      now += BigInt(ms) / 1000n
    },
  }
  const follow = (p: { signal?: AbortSignal; pollEvery?: number } = {}) =>
    followFunded(deps, {
      booking,
      offer: first.offer,
      quantity: first.quantity,
      fundedIn: FUNDED_IN,
      intent: { newPurchase: 'purchase-1' },
      ...p,
    })
  return { follow, calls, reads: () => at }
}

describe('where the seller stands on a reserve the lock shows', () => {
  it('is accepted in every state that only follows an acceptance', () => {
    for (const state of ['accepted', 'charge_pending', 'paused', 'charged'] as const) {
      expect(fundedStanding({ state, acceptBy: ACCEPT_BY }, NOW)).toBe('accepted')
    }
  })

  it('is awaited until the acceptance deadline, and missed after it', () => {
    expect(fundedStanding({ state: 'reserved', acceptBy: ACCEPT_BY }, ACCEPT_BY)).toBe('awaited')
    expect(fundedStanding({ state: 'reserved', acceptBy: ACCEPT_BY }, ACCEPT_BY + 1n)).toBe('missed')
  })

  it('is returned once the lock has handed the reserve back', () => {
    for (const state of ['released', 'resolved', 'none'] as const) {
      expect(fundedStanding({ state, acceptBy: ACCEPT_BY }, NOW)).toBe('returned')
    }
  })
})

describe("the lock's record of a booking the person approved", () => {
  it('passes under the same terms hash and reserve', () => {
    expect(fundedBookingProblem(reserved, booking, 6)).toBeNull()
  })

  it('is missing when the lock holds nothing', () => {
    expect(fundedBookingProblem(null, booking, 6)).toBe('chain.reserve_missing')
  })

  it('is a mismatch under other terms or another amount', () => {
    const other = { ...reserved, termsHash: `0x${'99'.repeat(32)}` as Hex }
    expect(fundedBookingProblem(other, booking, 6)).toBe('chain.reserve_mismatch')
    const more = { ...reserved, amount: booking.reserve + 1n }
    expect(fundedBookingProblem(more, booking, 6)).toBe('chain.reserve_mismatch')
  })
})

describe('following a booking the passkey funded', () => {
  it('keeps the purchase and the commitment, then says booked once the seller accepted', async () => {
    const c = chain([reserved, reserved, { ...reserved, state: 'accepted' }])
    expect(await c.follow()).toEqual({
      ok: true,
      fundedIn: FUNDED_IN,
      standing: 'accepted',
      acceptBy: ACCEPT_BY,
    })
    expect(c.calls).toEqual(['begin', 'agreed', 'funded', 'record', 'accepted'])
  })

  it("reports nothing as reserved on Avow's word alone, when the lock never shows it", async () => {
    const c = chain([null])
    expect(await c.follow({ pollEvery: 5000 })).toEqual({
      ok: false,
      reason: 'chain.reserve_missing',
    })
    expect(c.calls).toEqual([])
    // It read the lock for half a minute before it gave up.
    expect(c.reads()).toBe(1 + FUNDED_SEEN_WITHIN / 5000)
  })

  it('waits out a node that trails the transaction by a moment', async () => {
    const c = chain([null, null, { ...reserved, state: 'accepted' }])
    expect(await c.follow()).toMatchObject({ ok: true, standing: 'accepted' })
  })

  it('keeps nothing of a commitment the lock holds under other terms', async () => {
    const c = chain([{ ...reserved, termsHash: `0x${'99'.repeat(32)}` }])
    expect(await c.follow()).toEqual({ ok: false, reason: 'chain.reserve_mismatch' })
    expect(c.calls).toEqual([])
  })

  it("says the seller missed its time once the deadline passes with the reserve still there", async () => {
    const c = chain([reserved])
    expect(await c.follow({ pollEvery: 600_000 })).toMatchObject({ ok: true, standing: 'missed' })
    expect(c.calls).not.toContain('accepted')
  })

  it('says the reserve came back when the lock released it', async () => {
    const c = chain([reserved, { ...reserved, state: 'released' }])
    expect(await c.follow()).toMatchObject({ ok: true, standing: 'returned' })
  })

  it('leaves the booking awaited when it is stopped, having kept it', async () => {
    const stop = new AbortController()
    stop.abort()
    const c = chain([reserved])
    expect(await c.follow({ signal: stop.signal })).toMatchObject({ ok: true, standing: 'awaited' })
    expect(c.calls).toEqual(['begin', 'agreed', 'funded', 'record'])
  })

  it('opens no second purchase when the folder already keeps this one', async () => {
    const c = chain([{ ...reserved, state: 'accepted' }], { kept: true })
    expect(await c.follow()).toMatchObject({ ok: true, standing: 'accepted' })
    expect(c.calls).not.toContain('begin')
  })

  it('still reports what the lock shows when the purchases desk cannot be reached', async () => {
    const c = chain([{ ...reserved, state: 'accepted' }], { deskFails: true })
    expect(await c.follow()).toMatchObject({ ok: true, standing: 'accepted' })
    expect(c.calls).toContain('record')
  })
})

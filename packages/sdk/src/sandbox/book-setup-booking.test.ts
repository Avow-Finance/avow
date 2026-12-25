import { NO_SETUP_CEILINGS, type SetupRequest } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bookedFor, first, firstAsk, NOW, seller, setup } from '../test/quoted-want.js'
import type { BookedWant } from './want-setup.js'

// What Avow serves for the folder's setup: the approval the page signed and the setup it holds.
const served: {
  approved: Hex | null
  commitment: Hex | null
  request: SetupRequest | null
  /** The transaction Avow says the person's passkey funded the booking in, when it did. */
  fundedIn: Hex | null
} = {
  approved: null,
  commitment: null,
  request: null,
  fundedIn: null,
}

vi.mock('./setup-request.js', async (original) => ({
  ...(await original<typeof import('./setup-request.js')>()),
  readSetupBookingAnswer: async () => ({
    booking:
      served.approved === null
        ? null
        : {
            message: {
              termsHash: served.approved,
              ...(served.commitment ? { commitmentId: served.commitment } : {}),
            },
          },
    ...(served.fundedIn ? { fundedIn: served.fundedIn } : {}),
  }),
  readSetupStanding: async () =>
    served.request && { request: served.request, link: '', pairingCode: '' },
  readSetupCeilings: async () => NO_SETUP_CEILINGS,
  cancelSetup: async () => ({ request: served.request, link: '', pairingCode: '' }),
}))
vi.mock('./deployment.js', async (original) => ({
  ...(await original<typeof import('./deployment.js')>()),
  loadSandboxDeployment: async () => ({
    chainId: 42431,
    factory: '0x00000000000000000000000000000000000fac70',
    apiUrl: 'https://avow.test',
  }),
}))
vi.mock('./supplier-profile.js', () => ({
  sandboxSupplierProfile: async () => ({ signingKey: seller.address }),
}))
vi.mock('./agent.js', () => ({
  sandboxAgent: async () => ({
    limits: async () => ({}),
    mandate: {
      chainId: 42431,
      lock: '0x00000000000000000000000000000000000010c4',
      message: { agentKey: '0x00000000000000000000000000000000000a6e47' },
    },
  }),
}))
vi.mock('./test-sellers.js', () => ({ sandboxTestSellers: async () => ({ listed: false }) }))

const { bookSetupBooking, cancelWantSetup, savePendingWant } = await import('./want-setup.js')
const { memoryStore } = await import('./store.js')

const refreshed: BookedWant = await bookedFor({
  ...firstAsk,
  builtAt: NOW + 10n * 60n,
  salt: `0x${'57'.repeat(32)}`,
})
const active = (booked: BookedWant) =>
  setup({ revision: 1, wanted: false }, booked, {
    state: 'active',
    at: NOW + 12n * 60n,
    transaction: `0x${'ab'.repeat(32)}`,
  })

/** `buy` as the services give it, recording what it was asked to order. */
function services() {
  const bought: unknown[] = []
  return {
    bought,
    services: {
      buy: async (o: unknown) => {
        bought.push(o)
        return { ok: true, order: {} } as never
      },
    },
  }
}

describe("funding a setup's booking", () => {
  beforeEach(() => {
    served.approved = null
    served.commitment = null
    served.request = null
    served.fundedIn = null
  })

  it('orders the refresh Avow holds when the approval names it, though the folder kept the first', async () => {
    served.approved = refreshed.booking.termsHash
    served.request = active(refreshed)
    const s = services()
    const ended = await bookSetupBooking(s.services, first, {})
    expect(ended.kind === 'ordered' && ended.booked.booking.termsHash).toBe(
      refreshed.booking.termsHash,
    )
    expect(s.bought).toEqual([
      expect.objectContaining({
        builtAt: refreshed.builtAt,
        fixed: { commitmentId: refreshed.booking.commitmentId, salt: refreshed.booking.salt },
      }),
    ])
  })

  it('orders nothing when the approval names terms neither the folder nor Avow holds', async () => {
    served.approved = `0x${'99'.repeat(32)}`
    for (const request of [active(first), active(refreshed)]) {
      served.request = request
      const s = services()
      await expect(bookSetupBooking(s.services, first, {})).rejects.toThrow(
        /approval names other terms than the booking this setup holds/,
      )
      expect(s.bought).toHaveLength(0)
    }
  })

  it("orders nothing when Avow holds a booking that isn't a refresh of the folder's", async () => {
    const priced = await bookedFor({
      ...firstAsk,
      unitPrice: firstAsk.unitPrice - 100_000n,
      builtAt: NOW + 10n * 60n,
      salt: `0x${'58'.repeat(32)}`,
    })
    served.approved = priced.booking.termsHash
    served.request = active(priced)
    const s = services()
    await expect(bookSetupBooking(s.services, first, {})).rejects.toThrow(
      /doesn't check as a fresh quote of it/,
    )
    expect(s.bought).toHaveLength(0)
  })

  it('orders the kept booking when the approval names it, reading nothing more', async () => {
    served.approved = first.booking.termsHash
    const s = services()
    const ended = await bookSetupBooking(s.services, first, {})
    expect(ended.kind === 'ordered' && ended.booked).toBe(first)
    expect(s.bought).toHaveLength(1)
  })

  it('sends no order for a booking the passkey funded, and follows it on the lock', async () => {
    served.approved = first.booking.termsHash
    served.fundedIn = `0x${'f0'.repeat(32)}`
    const s = services()
    const followed: unknown[] = []
    const ended = await bookSetupBooking(
      {
        ...s.services,
        followFunded: async (p) => {
          followed.push(p)
          return { ok: true, fundedIn: p.fundedIn, standing: 'awaited', acceptBy: NOW + 900n }
        },
      },
      first,
      {},
    )
    expect(s.bought).toEqual([])
    expect(followed).toEqual([
      expect.objectContaining({
        booking: first.booking,
        offer: first.offer,
        quantity: first.quantity,
        fundedIn: served.fundedIn,
      }),
    ])
    expect(ended).toMatchObject({
      kind: 'funded',
      booked: first,
      followed: { ok: true, standing: 'awaited' },
      reference: {
        commitmentId: first.booking.commitmentId,
        termsHash: first.booking.termsHash,
        lock: '0x00000000000000000000000000000000000010c4',
        side: 'buyer',
      },
    })
  })

  it("orders nothing for a funded booking where the services can't follow one", async () => {
    served.approved = first.booking.termsHash
    served.fundedIn = `0x${'f0'.repeat(32)}`
    const s = services()
    await expect(bookSetupBooking(s.services, first, {})).rejects.toThrow(/can't follow/)
    expect(s.bought).toEqual([])
  })

  it('orders the option the person picked and withdraws every other before it orders', async () => {
    const picked = await bookedFor({
      ...firstAsk,
      commitmentId: `0x${'c1'.repeat(32)}`,
      salt: `0x${'5a'.repeat(32)}`,
    })
    served.approved = picked.booking.termsHash
    served.commitment = picked.booking.commitmentId
    const withdrawn: string[] = []
    const s = services()
    const ended = await bookSetupBooking(s.services, first, {
      options: [
        { askId: 'first-ask', booked: first },
        { askId: 'picked-ask', booked: picked },
      ],
      withdraw: {
        async withdraw(askId) {
          // Withdrawn before anything is ordered.
          expect(s.bought).toHaveLength(0)
          withdrawn.push(askId)
          return { kind: 'withdrawn' }
        },
      },
    })
    expect(ended.kind === 'ordered' && ended.booked).toBe(picked)
    expect(ended.kind === 'ordered' && ended.withdrawn).toEqual([
      { supplier: first.booking.supplier, askId: 'first-ask', outcome: { kind: 'withdrawn' } },
    ])
    expect(withdrawn).toEqual(['first-ask'])
    expect(s.bought).toEqual([
      expect.objectContaining({
        fixed: { commitmentId: picked.booking.commitmentId, salt: picked.booking.salt },
        chosen: 'It was picked on the setup page from the 2 bookings this agent offered there.',
      }),
    ])
  })

  it('withdraws a fresh quote never read back, and keeps the ask its approved terms rest on', async () => {
    const at = async (n: string) => bookedFor({ ...firstAsk, salt: `0x${n.repeat(32)}` })
    const fresh = await at('5c')
    served.approved = first.booking.termsHash
    served.commitment = first.booking.commitmentId
    const withdrawn: string[] = []
    const withdraw = {
      async withdraw(askId: string) {
        withdrawn.push(askId)
        return { kind: 'withdrawn' as const }
      },
    }
    const sent = [{ termsHash: fresh.booking.termsHash, askId: 'fresh-ask' }]
    const options = [{ askId: 'first-ask', booked: first, sent }]
    await bookSetupBooking(services().services, first, { options, withdraw })
    expect(withdrawn).toEqual(['fresh-ask'])
  })

  it('withdraws nothing for a setup that offered one booking', async () => {
    served.approved = first.booking.termsHash
    served.commitment = first.booking.commitmentId
    const s = services()
    const ended = await bookSetupBooking(s.services, first, {})
    expect(ended.kind === 'ordered' && ended.withdrawn).toEqual([])
  })

  it('refuses an approval of a commitment no kept option holds, before it withdraws anything', async () => {
    const stranger = await bookedFor({
      ...firstAsk,
      commitmentId: `0x${'c7'.repeat(32)}`,
      salt: `0x${'5b'.repeat(32)}`,
    })
    served.approved = stranger.booking.termsHash
    served.commitment = stranger.booking.commitmentId
    const withdrawn: string[] = []
    const s = services()
    await expect(
      bookSetupBooking(s.services, first, {
        options: [{ askId: 'first-ask', booked: first }],
        withdraw: {
          async withdraw(askId) {
            withdrawn.push(askId)
            return { kind: 'withdrawn' }
          },
        },
      }),
    ).rejects.toThrow(/never offered, so nothing was withdrawn or ordered/)
    expect(withdrawn).toEqual([])
    expect(s.bought).toHaveLength(0)
  })
})

describe("cancelling a want's setup", () => {
  it('withdraws every firm quote the want kept once Avow says the setup is cancelled', async () => {
    const other = await bookedFor({
      ...firstAsk,
      commitmentId: `0x${'c1'.repeat(32)}`,
      salt: `0x${'5a'.repeat(32)}`,
    })
    const store = memoryStore()
    await savePendingWant(store, {
      want: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * 3600n, maxTotal: 400_000_000n },
      offer: `0x${'0f'.repeat(32)}`,
      supplier: first.booking.supplier,
      booked: first,
      options: [
        { askId: 'first-ask', booked: first },
        {
          askId: 'other-ask',
          booked: other,
          sent: [{ termsHash: `0x${'7e'.repeat(32)}`, askId: 'other-fresh' }],
        },
      ],
      setup: {
        proposal: `0x${'91'.repeat(32)}`,
        requestId: active(first).id,
        keptAt: Date.now(),
      },
    })
    const withdrawn: string[] = []
    const withdraw = {
      async withdraw(askId: string) {
        withdrawn.push(askId)
        return { kind: 'withdrawn' as const }
      },
    }
    served.request = { ...active(first), status: { state: 'cancelled', at: NOW } } as SetupRequest
    const ended = await cancelWantSetup({ store, withdraw })
    expect(withdrawn).toEqual(['first-ask', 'other-ask', 'other-fresh'])
    expect(ended.withdrawn.map((w) => w.outcome.kind)).toEqual([
      'withdrawn',
      'withdrawn',
      'withdrawn',
    ])
    // A setup Avow didn't cancel keeps its quotes, since the person may still pick.
    withdrawn.length = 0
    served.request = setup({ revision: 0, wanted: false })
    expect((await cancelWantSetup({ store, withdraw })).withdrawn).toEqual([])
    expect(withdrawn).toEqual([])
  })
})

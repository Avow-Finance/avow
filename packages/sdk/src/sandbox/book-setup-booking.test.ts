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
} = {
  approved: null,
  commitment: null,
  request: null,
}

vi.mock('./setup-request.js', async (original) => ({
  ...(await original<typeof import('./setup-request.js')>()),
  readSetupBooking: async () =>
    served.approved === null
      ? null
      : {
          message: {
            termsHash: served.approved,
            ...(served.commitment ? { commitmentId: served.commitment } : {}),
          },
        },
  readSetupStanding: async () =>
    served.request && { request: served.request, link: '', pairingCode: '' },
  readSetupCeilings: async () => NO_SETUP_CEILINGS,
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
    mandate: { message: { agentKey: '0x00000000000000000000000000000000000a6e47' } },
  }),
}))
vi.mock('./test-sellers.js', () => ({ sandboxTestSellers: async () => ({ listed: false }) }))

const { bookSetupBooking } = await import('./want-setup.js')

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
      }),
    ])
  })

  it('withdraws nothing for a setup that offered one booking', async () => {
    served.approved = first.booking.termsHash
    served.commitment = first.booking.commitmentId
    const s = services()
    const ended = await bookSetupBooking(s.services, first, {})
    expect(ended.kind === 'ordered' && ended.withdrawn).toEqual([])
  })
})

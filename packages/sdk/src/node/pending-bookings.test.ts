import {
  computeOfferTerms,
  demoComputeOffers,
  GPU_RESERVATION,
  type GpuBookingRequest,
  PENDING_BOOKING_TTL,
  SERVICE,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { CheckedGpuQuote } from '../sandbox/agent.js'
import { deployment } from '../test/sandbox-business.js'
import { pendingBookings } from './pending-bookings.js'

const NOW = 1_800_000_000n
const START = NOW + 86_400n
const listing = demoComputeOffers({ startsAt: START, deliverBy: START + 3600n, listedAt: NOW })
const amounts = {
  needed: 0n,
  left: 0n,
  authority: 0n,
  capPerCommitment: null,
  price: null,
  priceCapPerCommitment: null,
  pricePeriodLimit: null,
  dailyLimit: null,
  dailyLeft: null,
}
const quote = (id: string, expiry = START): CheckedGpuQuote => {
  const offer = listing.offers.find((o) => o.id === id)
  if (!offer) throw new Error(`no ${id}`)
  return {
    supplier: listing.supplier,
    offer: id,
    terms: computeOfferTerms(offer, 4, deployment),
    firm: false,
    expiry,
    preflight: { passes: true, amounts, needsAdministrator: false },
  }
}
const request: GpuBookingRequest = {
  template: GPU_RESERVATION,
  startAt: START,
  duration: 3600n,
  count: 4,
  gpus: ['H100'],
}

function store() {
  const clock = { now: NOW }
  return { clock, held: pendingBookings(() => clock.now) }
}

describe('the cards waiting for a Confirm', () => {
  it('gives a card to one of two Confirms at once, and the other finds it gone', () => {
    const { held } = store()
    const card = held.hold({
      kind: 'gpu',
      request,
      zone: 'UTC',
      quotes: [quote('h100-flex'), quote('h100-firm')],
    })
    const [first, second] = [held.claim(card.id, 2), held.claim(card.id, 2)]
    expect(first).toMatchObject({ kind: 'gpu', choice: 2, quote: { offer: 'h100-firm' } })
    expect(second).toEqual({ kind: 'gone' })
  })

  it('leaves the card in place for a choice it does not show, or none when it shows several', () => {
    const { held } = store()
    const card = held.hold({
      kind: 'gpu',
      request,
      zone: 'UTC',
      quotes: [quote('h100-flex'), quote('h100-firm')],
    })
    expect(held.claim(card.id, null).kind).toBe('needs_choice')
    expect(held.claim(card.id, 3).kind).toBe('needs_choice')
    expect(held.claim(card.id, 1).kind).toBe('gpu')
  })

  it('takes the only option when the card shows one, and a service card takes no other', () => {
    const { held } = store()
    const one = held.hold({ kind: 'gpu', request, zone: 'UTC', quotes: [quote('h100-flex')] })
    expect(held.claim(one.id, null)).toMatchObject({ kind: 'gpu', choice: 1 })
    const offer: ServiceOfferVersion = {
      supplier: 'acme-transcripts',
      item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
      currency: 'USD',
      unitPrice: 50_000_000n,
      rules: {
        evidence: 'The transcript is delivered to the buyer as a text file',
        leadTime: 86_400n,
        maxPerBooking: 10,
        dailyCapacity: 20,
        freeCancelWindow: 7200n,
        lateCancellationBps: 2_000,
        noShowBps: 5_000,
        payment: { route: 'transfer', dueAfterDelivery: 604_800n },
      },
    }
    const terms = serviceOfferTerms(offer, 2, NOW, deployment)
    const service = held.hold({
      kind: 'service',
      zone: 'UTC',
      request: { template: SERVICE, quantity: 2 },
      offer,
      builtAt: NOW,
      quotes: [{ supplier: offer.supplier, offer: 'v1', terms, preflight: { passes: true } }],
    })
    expect(held.claim(service.id, 2).kind).toBe('needs_choice')
    expect(held.claim(service.id, null)).toMatchObject({ kind: 'service', choice: 1 })
  })

  it('stands until the first listing lapses, when that is sooner than its own time', () => {
    const { clock, held } = store()
    const card = held.hold({
      kind: 'gpu',
      request,
      zone: 'UTC',
      quotes: [quote('h100-flex', NOW + 60n), quote('h100-firm')],
    })
    expect(card.expiresAt).toBe(NOW + 60n)
    clock.now = NOW + 60n
    expect(held.claim(card.id, 1)).toEqual({ kind: 'gone' })
    const later = held.hold({ kind: 'gpu', request, zone: 'UTC', quotes: [quote('h100-flex')] })
    expect(later.expiresAt).toBe(clock.now + PENDING_BOOKING_TTL)
  })

  it('puts a refused card back only while it stands, whatever a sweep did meanwhile', () => {
    const { clock, held } = store()
    const card = held.hold({ kind: 'gpu', request, zone: 'UTC', quotes: [quote('h100-flex')] })
    const claimed = held.claim(card.id, 1)
    if (claimed.kind !== 'gpu') throw new Error('not claimed')
    // Another card made while this Confirm runs sweeps the store, and the claimed card isn't in it.
    held.hold({ kind: 'gpu', request, zone: 'UTC', quotes: [quote('h100-firm')] })
    expect(held.restore(claimed.pending)).toBe(true)
    expect(held.claim(card.id, 1).kind).toBe('gpu')
    // A card that lapsed while its Confirm ran stays gone.
    const again = held.hold({ kind: 'gpu', request, zone: 'UTC', quotes: [quote('h100-flex')] })
    const second = held.claim(again.id, 1)
    if (second.kind !== 'gpu') throw new Error('not claimed')
    clock.now = again.expiresAt
    expect(held.restore(second.pending)).toBe(false)
    expect(held.claim(again.id, 1)).toEqual({ kind: 'gone' })
  })
})

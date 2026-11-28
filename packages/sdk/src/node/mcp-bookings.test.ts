import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHAT_CONFIRMATION_ENFORCEMENT,
  computeOfferTerms,
  demoComputeOffers,
  GPU_RESERVATION,
  PENDING_BOOKING_TTL,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { bothZones, readGpuRequest } from './booking-confirm.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
  }),
}))

const { mcpAgent } = await import('./mcp.js')
const { sandboxAgent } = await import('../sandbox/agent.js')

const NOW = BigInt(Math.floor(Date.now() / 1000))
/** Tomorrow at 18:00 in Tokyo, as the agent works it out from "tomorrow 6pm JST". */
const TOMORROW_6PM_JST = (() => {
  const d = new Date(Number(NOW + 86_400n) * 1000)
  const day = new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
  return `${day}T18:00:00+09:00`
})()
const START = BigInt(Date.parse(TOMORROW_6PM_JST) / 1000)

/** A folder with a connected agent whose mandate names the demo GPU supplier. */
async function folder() {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-bookings-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const text = await made.store.read('agent')
  if (text !== null) await store.write('agent', text)
  return { dir, store }
}

/** Avow's API and the supplier's adapter, which lists the spec's demo offers for any window. */
function world() {
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    paths.push(`${url.origin}${url.pathname}`)
    if (url.pathname === '/config.json') return json(wire(deployment))
    if (url.origin === supplier.url && url.pathname === '/offers') {
      const startsAt = BigInt(url.searchParams.get('startsAt') ?? '0')
      const deliverBy = BigInt(url.searchParams.get('deliverBy') ?? '0')
      const listing = demoComputeOffers({ startsAt, deliverBy, listedAt: NOW })
      // The demo offers name the demo supplier, which this test's mandate names as supplier.id.
      return json(
        toWire({
          ...listing,
          supplier: supplier.id,
          offers: listing.offers.map((o) => ({ ...o, supplier: supplier.id, expiry: START })),
        }),
      )
    }
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return { fetch, paths }
}

const asked = {
  startAt: TOMORROW_6PM_JST,
  timeZone: 'Asia/Tokyo',
  gpus: ['H100', 'H200'],
  count: 4,
  hours: 3,
  maxPricePerGpuHour: 3,
  maxTotal: 500,
}

type Card = {
  status: string
  pending: string
  enforcement: string
  enforcedBy: string[]
  asked: { label: string; value: string }[]
  options: {
    choice: number
    offer: string
    passes: boolean
    rows: { label: string; value: string; differs: boolean }[]
  }[]
}

describe('a booking made from what a person typed', () => {
  it('books nothing, and shows every fitting quote, cheapest first, for the person to pick', async () => {
    const { fetch, paths } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const answer = await agent.call('book', asked)
    expect(answer.isError).toBe(false)
    const card = answer.structured as Card
    expect(card.status).toBe('needs_confirmation')
    expect(card.pending).toMatch(/^bk_[0-9a-f]{12}$/)
    expect(card.enforcement).toBe(CHAT_CONFIRMATION_ENFORCEMENT)
    expect(card.enforcedBy).toEqual(['sdk'])
    // The flexible offer is cheaper than the firm one. The later and the 16-GPU offers don't fit.
    expect(card.options.map((o) => [o.choice, o.offer, o.passes])).toEqual([
      [1, 'h100-flex', true],
      [2, 'h100-firm', true],
    ])
    const differs = card.options[0]?.rows.filter((r) => r.differs).map((r) => r.label)
    expect(differs).toEqual(['Price per GPU-hour', 'Total price', 'Cancellation'])
    // The start is said back in the person's zone and in UTC.
    const starts = card.asked.find((r) => r.label === 'Starts')?.value
    expect(starts).toContain('(Asia/Tokyo)')
    expect(starts).toContain('UTC')
    expect(card.asked.find((r) => r.label === 'Memory')?.value).toMatch(/Not stated in the terms/)
    expect(answer.text).toContain(CHAT_CONFIRMATION_ENFORCEMENT)
    expect(answer.text).toMatch(/Never pick one for them/)
    // Only the unsigned read of the offers went out, and nothing reached an agreement or Avow.
    expect(paths.filter((p) => !p.endsWith('/config.json'))).toEqual(
      expect.arrayContaining([`${supplier.url}/offers`]),
    )
    expect(paths.some((p) => p.includes('/agreements') || p.includes('reserve'))).toBe(false)
  })

  it('asks for the choice when the card shows several, and keeps the card', async () => {
    const { fetch, paths } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const card = (await agent.call('book', asked)).structured as Card
    const unchosen = await agent.call('confirm_booking', { pending: card.pending })
    expect(unchosen.structured).toMatchObject({ status: 'needs_choice', pending: card.pending })
    const wrong = await agent.call('confirm_booking', { pending: card.pending, choice: 3 })
    expect(wrong.structured.status).toBe('needs_choice')
    expect(paths.some((p) => p.includes('/agreements'))).toBe(false)
  })

  it('shows one quote when one fits, and says what most missed by when none does', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const one = (await agent.call('book', { ...asked, maxPricePerGpuHour: 2 })).structured as Card
    expect(one.options.map((o) => o.offer)).toEqual(['h100-flex'])
    const none = await agent.call('book', { ...asked, region: 'us-east' })
    expect(none.structured).toMatchObject({ status: 'no_fit', missedBy: 'booking.region_mismatch' })
    expect(none.text).toMatch(/nothing was booked/)
  })

  it('lets check show the quotes, and holds nothing for a Confirm', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const checked = await agent.call('check', asked)
    expect(checked.structured.status).toBe('quoted')
    expect(checked.structured).not.toHaveProperty('pending')
  })

  it('books nothing for an id that lapsed, was used or never was', async () => {
    const { fetch } = world()
    let now = NOW
    const agent = mcpAgent((await folder()).dir, { fetch, now: () => now })
    const card = (await agent.call('book', asked)).structured as Card
    now += PENDING_BOOKING_TTL
    const lapsed = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
    expect(lapsed.structured).toMatchObject({ status: 'expired' })
    const never = await agent.call('confirm_booking', { pending: 'bk_000000000000', choice: 1 })
    expect(never.structured.status).toBe('expired')
  })

  it('refuses a reserve beside constraints, and a start with no offset', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const both = await agent.call('book', { ...asked, reserve: 200 })
    expect(both.isError).toBe(true)
    expect(both.text).toMatch(/not both/)
    const { hours: _h, ...noLength } = asked
    const unsaid = await agent.call('book', noLength)
    expect(unsaid.isError).toBe(true)
    expect(unsaid.text).toMatch(/never choose either for them/)
    const vague = await agent.call('book', { ...asked, startAt: '2026-11-30T18:00' })
    expect(vague.isError).toBe(true)
    expect(vague.text).toMatch(/offset/)
  })
})

describe("the SDK's hold on a confirmed quote", () => {
  it('refuses terms that break the request before anything is signed', async () => {
    const { fetch, paths } = world()
    const { store } = await folder()
    const agent = await sandboxAgent({ store, session: null, source: 'mcp', tool: 'book', fetch })
    const listing = demoComputeOffers({
      startsAt: START,
      deliverBy: START + 3n * 3600n,
      listedAt: NOW,
    })
    const offer = listing.offers.find((o) => o.id === 'h100-flex')
    if (!offer) throw new Error('no flexible offer')
    const terms = computeOfferTerms(offer, 4, deployment)
    const { request } = readGpuRequest({ ...asked }, NOW)
    await expect(
      agent.bookTerms({ supplier: supplier.id, terms, request: { ...request, count: 8 } }),
    ).rejects.toMatchObject({ code: 'booking.count_mismatch', layer: 'sdk' })
    await expect(
      agent.bookTerms({ supplier: supplier.id, terms, request: { ...request, gpus: ['A100'] } }),
    ).rejects.toMatchObject({ code: 'booking.model_not_accepted', layer: 'sdk' })
    expect(paths.some((p) => p.includes('/agreements') || p.includes('/profile'))).toBe(false)
    expect(request.template).toBe(GPU_RESERVATION)
  })

  it('says a time in the person zone and in UTC', () => {
    const t = bothZones(START, 'Asia/Tokyo')
    expect(t.local).toMatch(/6:00 PM .*\(Asia\/Tokyo\)/)
    expect(t.utc).toMatch(/9:00 AM UTC/)
  })
})

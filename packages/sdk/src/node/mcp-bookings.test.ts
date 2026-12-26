import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ApprovalRule,
  bothZones,
  CHAT_CONFIRMATION_ENFORCEMENT,
  computeOfferTerms,
  demoComputeOffers,
  GPU_RESERVATION,
  PENDING_BOOKING_TTL,
  refusalNextStep,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { AlreadyBought, type EarlierPurchase, PurchaseUnknown } from '../sandbox/intents.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { inAgentFolder, stringsInAgentFolder } from './agent-folder.js'
import { readGpuRequest } from './booking-input.js'
import { nextStepFacts } from './next-step.js'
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

// A booking the test lets through stands in for the SDK's own, which needs a supplier, Avow and
// the chain. Left unset, the agent books as it always does.
const fake = vi.hoisted(() => ({
  book: null as
    | null
    | ((b: { supplier: string; terms: unknown; request?: unknown }) => Promise<unknown>),
  confirm: null as null | ((requestId: string) => Promise<unknown>),
}))
vi.mock('../sandbox/agent.js', async (original) => {
  const real = await original<typeof import('../sandbox/agent.js')>()
  return {
    ...real,
    sandboxAgent: async (o: Parameters<typeof real.sandboxAgent>[0]) => {
      const agent = await real.sandboxAgent(o)
      return new Proxy(agent, {
        get: (target, key, receiver) =>
          key === 'bookTerms' && fake.book
            ? fake.book
            : key === 'confirmBooking' && fake.confirm
              ? fake.confirm
              : Reflect.get(target, key, receiver),
      })
    },
  }
})

const { mcpAgent } = await import('./mcp.js')
const { sandboxAgent, Refusal, AwaitingAdministrator, BookingNotCovered } = await import(
  '../sandbox/agent.js'
)

/** What a funded commitment answers with, as far as confirm_booking reads it. */
const funded = {
  amount: 192,
  left: 840,
  link: 'https://sandbox.avow.finance/#verify=test',
  receipt: 'https://sandbox.avow.finance/#receipt=test',
  authorized: {
    perCommitment: 200_000_000n,
    atOnce: 200_000_000n,
    suppliers: ['avow-demo-gpu'],
    until: 1_900_000_000n,
  },
  commitment: { supplier: { businessId: 'avow-demo-gpu' } },
  seller: "Avow's demo GPU supplier (test business)",
  stop: 'https://testnet.avow.finance/#agent-0x00000000000000000000000000000000000a6e47',
  reference: { kind: 'commitment' },
  verify: async () => [{ name: 'reserve', passed: true }],
}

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

/** A folder like `folder`, whose mandate asks the administrator by this rule. */
async function folderFor(approvalRule: ApprovalRule) {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
    approvalRule,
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
      if (startsAt > NOW + 7n * 86_400n) {
        return json(
          {
            error: {
              reason: 'message.invalid',
              message: 'The window has to start within seven days',
            },
          },
          400,
        )
      }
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

/** What the person asked for, as the tests outside a describe name it. */
const asked0 = asked

type Card = {
  status: string
  pending: string
  enforcement: string
  sdkHolds: string[]
  confirmationCheckedBy: null
  asked: { label: string; value: string }[]
  options: {
    choice: number
    offer: string
    passes: boolean
    needsAdministrator: boolean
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
    // The SDK holds the terms to the request and the card to one booking, and nothing checks
    // that a person confirmed.
    expect(card.sdkHolds).toEqual([
      'The booked terms carry out the request on the card',
      'A card books at most once, within its time',
    ])
    expect(card.confirmationCheckedBy).toBeNull()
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

  it('books exactly the option the person chose, and a used card books nothing', async () => {
    const { fetch } = world()
    const booked: { supplier: string; terms: unknown; request?: unknown }[] = []
    fake.book = async (b) => {
      booked.push(b)
      return funded
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const card = (await agent.call('book', asked)).structured as Card
      const done = await agent.call('confirm_booking', { pending: card.pending, choice: 2 })
      expect(done.structured).toMatchObject({ status: 'committed', choice: 2, offer: 'h100-firm' })
      // The lines every booking takes, with the links by name, then the rest for the model.
      const [lead, what, held, links, rest] = done.text.split('\n\n')
      expect(lead).toMatch(
        /^\*\*Not booked yet\.\*\* \$192 is held with Avow's demo GPU supplier \(test business\)\. The seller has until .+ to accept\.$/,
      )
      expect(what).toMatch(
        /^4 H100 for [\d.]+ hours, \$[\d.]+\. It starts at 6:00 pm .+\(UTC\+9\)\.$/,
      )
      expect(held).toMatch(/^\$192 is held until /)
      expect(links).toBe(`[Receipt](${funded.receipt}) · [Stop this agent](${funded.stop})`)
      expect(rest).toContain('Booked option 2 as your person confirmed.')
      expect(done.structured).toMatchObject({
        reserved: 192,
        acceptance: 'awaited',
        receipt: funded.receipt,
        stop: funded.stop,
        authorized: {
          perCommitment: 200,
          atOnce: 200,
          suppliers: ['avow-demo-gpu'],
          until: 1_900_000_000,
        },
      })
      expect(booked).toHaveLength(1)
      // The terms booked are the firm offer's, for the count asked, with the request beside them.
      const listing = demoComputeOffers({
        startsAt: START,
        deliverBy: START + 3n * 3600n,
        listedAt: NOW,
      })
      const firm = listing.offers.find((o) => o.id === 'h100-firm')
      if (!firm) throw new Error('no firm offer')
      expect(booked[0]?.terms).toEqual(
        computeOfferTerms({ ...firm, supplier: supplier.id, expiry: START }, 4, deployment),
      )
      expect(booked[0]?.request).toEqual(readGpuRequest(asked, NOW).request)
      const used = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(used.structured.status).toBe('expired')
      expect(booked).toHaveLength(1)
    } finally {
      fake.book = null
    }
  })

  it('keeps the card when the same thing was already bought or its purchase id is unknown', async () => {
    const { fetch } = world()
    const earlier: EarlierPurchase = {
      purchaseId: 'ab'.repeat(16),
      ask: {
        words: null,
        asked: null,
        supplier: supplier.id,
        item: 'H100 for 180 minutes',
        quantity: 4,
        startsAt: START,
        place: null,
      },
      at: NOW,
      yours: true,
      likeness: 'same',
      commitmentId: `0x${'cd'.repeat(32)}`,
      state: 'booked',
      accepted: true,
      receipt: null,
      order: null,
    }
    const code = 'one-more-0123456789abcdef'
    const stops = [new AlreadyBought(earlier, NOW, code), new PurchaseUnknown('ef'.repeat(16))]
    fake.book = async () => {
      const stop = stops.shift()
      if (stop) throw stop
      return funded
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const card = (await agent.call('book', asked)).structured as Card
      const confirm = { pending: card.pending, choice: 1 }
      const told = await agent.call('confirm_booking', confirm)
      expect(told.structured).toMatchObject({ alreadyBought: { another: code } })
      expect((await agent.call('confirm_booking', confirm)).text).toContain('has no purchase')
      // Nothing was sent either time, so the person's word still books the very card they saw.
      const done = await agent.call('confirm_booking', { ...confirm, another: code })
      expect(done.structured.status).toBe('committed')
    } finally {
      fake.book = null
    }
  })

  it('keeps the card when the SDK refuses before anything is signed', async () => {
    const { fetch } = world()
    let refuse = true
    fake.book = async () => {
      if (refuse) {
        throw new Refusal({
          code: 'approval.human_required',
          layer: 'sdk',
          amounts: {
            needed: 160_000_000n,
            left: 1_000_000_000n,
            authority: 1_000_000_000n,
            capPerCommitment: 500_000_000n,
            price: null,
            priceCapPerCommitment: null,
            pricePeriodLimit: null,
            dailyLimit: null,
            dailyLeft: null,
          },
        })
      }
      return funded
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const card = (await agent.call('book', asked)).structured as Card
      const refused = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(refused.structured).toMatchObject({ status: 'refused', cardStands: true })
      // Said plainly, with no link, since nothing was put to the administrator.
      expect(refused.text).toMatch(/wasn't put to them, so nothing was booked/)
      expect(refused.text).not.toMatch(/passkey/)
      refuse = false
      const again = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(again.structured.status).toBe('committed')
    } finally {
      fake.book = null
    }
  })

  it('books once for two Confirms of the same card at the same time', async () => {
    const { fetch } = world()
    const booked: unknown[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => {
      release = done
    })
    let atGate: () => void = () => {}
    const reachedGate = new Promise<void>((done) => {
      atGate = done
    })
    fake.book = async (b) => {
      booked.push(b)
      atGate()
      await gate
      return funded
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const card = (await agent.call('book', asked)).structured as Card
      const calls = [
        agent.call('confirm_booking', { pending: card.pending, choice: 1 }),
        agent.call('confirm_booking', { pending: card.pending, choice: 1 }),
      ]
      // While the first booking is held at the gate, the other Confirm finds the card gone.
      const first = await Promise.race(calls.map((c, i) => c.then((a) => ({ i, a }))))
      expect(first.a.structured.status).toBe('expired')
      // The gate is still closed, and the one booking that started is waiting at it.
      await reachedGate
      expect(booked).toHaveLength(1)
      release()
      const other = await (calls[1 - first.i] as (typeof calls)[number])
      expect(other.structured.status).toBe('committed')
      expect(booked).toHaveLength(1)
    } finally {
      fake.book = null
    }
  })

  it('leaves a card gone when it lapsed while a refused Confirm ran', async () => {
    const { fetch } = world()
    let now = NOW
    fake.book = async () => {
      // The booking takes past the card's time, then the SDK refuses it.
      now += PENDING_BOOKING_TTL
      throw new Refusal({
        code: 'mandate.over_commitment_cap',
        layer: 'sdk',
        amounts: {
          needed: 160_000_000n,
          left: 0n,
          authority: 0n,
          capPerCommitment: 0n,
          price: null,
          priceCapPerCommitment: null,
          pricePeriodLimit: null,
          dailyLimit: null,
          dailyLeft: null,
        },
      })
    }
    try {
      const { dir } = await folder()
      const agent = mcpAgent(dir, { fetch, now: () => now })
      const card = (await agent.call('book', asked)).structured as Card
      const refused = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(refused.structured).toMatchObject({
        status: 'refused',
        cardStands: false,
        code: 'mandate.over_commitment_cap',
        layer: 'sdk',
        // What to do next, beside the refusal's own facts, its command run in the agent's folder.
        nextStep: stringsInAgentFolder(dir, nextStepFacts('mandate.over_commitment_cap')),
      })
      expect(refused.text).toMatch(/call book for a new one/)
      // The refusal ends with the next step and the code's own address in the docs.
      expect(
        refused.text.endsWith(
          inAgentFolder(dir, refusalNextStep('mandate.over_commitment_cap') as string),
        ),
      ).toBe(true)
      expect(refused.text).toMatch(/Never split a booking to fit under a limit/)
      expect(refused.text).toContain('/docs/reference/refusal-codes#mandateover_commitment_cap')
      const again = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(again.structured.status).toBe('expired')
    } finally {
      fake.book = null
    }
  })

  it('refuses an id no card could have, or a choice that is no option number', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const odd = await agent.call('confirm_booking', { pending: 'anything' })
    expect(odd.isError).toBe(true)
    expect(odd.text).toMatch(/pending has to be the id a card gave/)
    const card = (await agent.call('book', asked)).structured as Card
    const half = await agent.call('confirm_booking', { pending: card.pending, choice: 1.5 })
    expect(half.isError).toBe(true)
    // The card still stands after a call refused at the door.
    expect((await agent.call('confirm_booking', { pending: card.pending })).structured.status).toBe(
      'needs_choice',
    )
  })

  it('books nothing for an id that lapsed or never was', async () => {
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

  it('shows only quotes the mandate allows, and says so when it refuses every fit', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    // Sixteen GPUs reserve $640, past the mandate's $500 for one commitment.
    const big = await agent.call('book', { ...asked, count: 16, maxTotal: 5000 })
    expect(big.structured).toMatchObject({
      status: 'no_fit',
      refusedBy: { code: 'mandate.over_commitment_cap', layer: 'sdk' },
    })
    expect(big.structured.fitting).toBeGreaterThan(0)
    expect(big.text).toMatch(/your mandate refuses every one, so nothing was booked/)
    expect(big.structured).toMatchObject({ what: 'booked', refusedBy: { by: 'your mandate' } })
  })

  it("passes on a supplier's own sentence for a window it won't list", async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const far = new Date(Number(NOW + 9n * 86_400n) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
    const answer = await agent.call('book', { ...asked, startAt: far })
    expect(answer.structured).toMatchObject({
      status: 'no_fit',
      unlisted: [{ supplier: supplier.id, why: 'The window has to start within seven days' }],
    })
    expect(answer.text).toContain('said "The window has to start within seven days"')
  })

  it('asks for the GPU rather than choosing one, and narrows to a supplier named beside it', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const { gpus: _g, ...noGpu } = asked
    const unsaid = await agent.call('book', noGpu)
    expect(unsaid.isError).toBe(true)
    expect(unsaid.text).toMatch(/never choose one for them/)
    const stranger = await agent.call('book', { ...asked, supplier: 'someone-else' })
    expect(stranger.isError).toBe(true)
    expect(stranger.text).toMatch(/doesn't let your agent book with someone-else/)
    const named = await agent.call('book', { ...asked, supplier: supplier.id })
    expect(named.structured.status).toBe('needs_confirmation')
  })

  it('refuses a date or time the calendar does not hold', async () => {
    const { fetch } = world()
    const agent = mcpAgent((await folder()).dir, { fetch })
    const year = new Date().getUTCFullYear() + 1
    for (const startAt of [`${year}-02-30T18:00:00+09:00`, `${year}-03-01T24:00:00+09:00`]) {
      const answer = await agent.call('book', { ...asked, startAt })
      expect(answer.isError, startAt).toBe(true)
      expect(answer.text).toMatch(/isn't a time the calendar holds/)
    }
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

describe('a booking the mandate asks the administrator about', () => {
  const REQUEST = 'c0'.repeat(16)
  /** A request about one booking, as Avow answers with it once the agent asked. */
  const asked = (state: 'waiting' | 'approved') => {
    const terms = computeOfferTerms(
      {
        ...demoComputeOffers({ startsAt: START, deliverBy: START + 3n * 3600n, listedAt: NOW })
          .offers[0],
        supplier: supplier.id,
        expiry: START,
      } as never,
      4,
      deployment,
    )
    const salt = `0x${'55'.repeat(32)}` as const
    return {
      request: {
        id: REQUEST,
        kind: 'booking',
        businessId: 'sandbox-buyer',
        agentKey: `0x${'11'.repeat(20)}`,
        terms: {
          supplier: supplier.id,
          payee: `0x${'be'.repeat(20)}`,
          category: 'compute',
          commitmentId: `0x${'c1'.repeat(32)}`,
          salt,
          terms,
          termsHash: termsHash(terms, salt),
          reserve: terms.backing.amount,
          agreementExpiry: NOW + 600n,
        },
        reason: 'booking_needs_person',
        basis: { mandate: `0x${'33'.repeat(32)}` },
        requestedAt: NOW,
        expiresAt: NOW + 600n,
        status: state === 'waiting' ? { state } : { state, at: NOW },
        humanApproval: null,
      },
      link: `https://sandbox.avow.finance/#sign-${REQUEST}`,
    } as const
  }

  it('marks an option the administrator decides, and says confirming asks them', async () => {
    const { fetch } = world()
    const { dir } = await folderFor({ kind: 'always' })
    const card = (await mcpAgent(dir, { fetch }).call('book', asked0)).structured as Card
    expect(card.options.length).toBeGreaterThan(0)
    expect(card.options.every((o) => o.passes && o.needsAdministrator)).toBe(true)
  })

  it('answers a Confirm with the link to review it on Avow and the request id, and books nothing', async () => {
    const { fetch } = world()
    fake.book = async () => {
      throw new AwaitingAdministrator(asked('waiting') as never)
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const card = (await agent.call('book', asked0)).structured as Card
      const done = await agent.call('confirm_booking', { pending: card.pending, choice: 1 })
      expect(done.structured).toMatchObject({
        status: 'needs_administrator',
        request: REQUEST,
        state: 'waiting',
        link: `https://sandbox.avow.finance/#sign-${REQUEST}`,
        change: { title: 'Approve one booking' },
      })
      expect(done.text).toMatch(/Nothing is booked yet/)
      expect(done.text).toContain(`confirm_booking with request ${REQUEST}`)
      expect(done.text).toMatch(/changes none of your agent's limits/)
    } finally {
      fake.book = null
    }
  })

  it('books an approved request through confirm_booking with its id, and nothing else', async () => {
    const { fetch } = world()
    const confirmed: string[] = []
    const terms = asked('approved').request.terms.terms
    fake.confirm = async (id) => {
      confirmed.push(id)
      return { ...funded, commitment: { terms, supplier: { businessId: supplier.id } } }
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const done = await agent.call('confirm_booking', { request: REQUEST })
      expect(done.structured).toMatchObject({ status: 'committed', request: REQUEST })
      expect(confirmed).toEqual([REQUEST])
      // A request id and a card's id together, or an id no request has, book nothing.
      const both = await agent.call('confirm_booking', {
        request: REQUEST,
        pending: 'bk_0123456789ab',
      })
      expect(both.isError).toBe(true)
      const bad = await agent.call('confirm_booking', { request: 'not-a-request' })
      expect(bad.isError).toBe(true)
      expect(confirmed).toEqual([REQUEST])
    } finally {
      fake.confirm = null
    }
  })

  it("answers a request that doesn't cover the booking with where it stands, and books nothing", async () => {
    const { fetch } = world()
    fake.confirm = async () => {
      throw new BookingNotCovered(
        `Request ${REQUEST} is waiting, so nothing was booked.`,
        'waiting',
      )
    }
    try {
      const agent = mcpAgent((await folder()).dir, { fetch })
      const done = await agent.call('confirm_booking', { request: REQUEST })
      expect(done.isError).toBe(false)
      expect(done.structured).toMatchObject({
        status: 'refused',
        request: REQUEST,
        state: 'waiting',
      })
      expect(done.text).toContain('request_status')
    } finally {
      fake.confirm = null
    }
  })
})

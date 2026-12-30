import {
  decodeLinkToken,
  decodeReceiptToken,
  dollars,
  EXAMPLE_OFFER,
  EXAMPLE_SELLER_ID,
  EXAMPLE_SELLER_NAME,
  receiptExample,
  type ThreadOrder,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { SandboxServices } from '../sandbox/services.js'
import type { WantChoice } from '../sandbox/want.js'
import { STATUS_WAIT_MAX } from './carry-on.js'
import { wantBooking } from './mcp-want.js'
import { bargainedLines, bargainFacts, bargainingLines, bargainStartWords } from './want-bargain.js'

const HOUR = 3600n
const NOW = 1_800_000_000n

/** The fit a want bargains for: Tinderbrook's H100 hour, $422.40 for 192 units. */
const choice = {
  kind: 'bargain',
  candidate: {
    id: `0x${'ab'.repeat(32)}`,
    version: {
      supplier: `sandbox-${'7a'.repeat(20)}`,
      item: {
        name: 'Test H100 hour',
        summary: 'A test hour of one H100 GPU from a test business.',
      },
      currency: 'USD',
      unitPrice: 2_200_000n,
      rules: {
        evidence: 'None. This is a test item and nothing is delivered.',
        leadTime: HOUR,
        maxPerBooking: 192,
        dailyCapacity: 10,
        freeCancelWindow: 900n,
        lateCancellationBps: 2_000,
        noShowBps: 2_000,
        payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
      },
      negotiation: { open: ['unitPrice'], leadTime: null },
    },
    supplier: { name: 'Tinderbrook Compute (test business)', sandbox: true },
    quote: {
      total: 422_400_000n,
      lateCancellation: 84_480_000n,
      noShow: 84_480_000n,
      reserve: 84_480_000n,
    },
    deliverBy: NOW + HOUR,
    testBusiness: true,
    bargain: true,
  },
  opening: 1_760_000n,
  builtAt: NOW,
  authorized: {
    perCommitment: dollars(80),
    atOnce: dollars(80),
    suppliers: [`sandbox-${'7a'.repeat(20)}`],
    until: NOW + 72n * HOUR,
  },
  agentKey: '0x0000000000000000000000000000000000000a6e',
  passedOver: [],
  picked: null,
} satisfies Extract<WantChoice, { kind: 'bargain' }>

describe('what a want says before it bargains', () => {
  it("names the test seller's ask over the budget, the opening, and that nothing is reserved until both agree", () => {
    const want = {
      what: 'H100',
      quantity: 192,
      deliverBy: NOW + 48n * HOUR,
      maxTotal: 400_000_000n,
    }
    expect(bargainStartWords(choice, want)).toBe(
      'Tinderbrook Compute (test business) asks $422.40 for 192 units of "Test H100 hour", over your $400 budget, and opens its price to bargaining. Your agent bargains within the budget, opening at $337.92, and reserves nothing until both sides agree and the agreed terms pass your mandate again.',
    )
  })
})

describe("a bargained booking's report", () => {
  const AT = 1_900_000_000n
  const example = receiptExample({
    at: AT,
    chainId: 42431,
    lock: '0x00000000000000000000000000000000000010c4',
    fundedIn: `0x${'ef'.repeat(32)}`,
    buyerBusinessId: 'sandbox-buyer',
    mandateHash: `0x${'cd'.repeat(32)}`,
    arbiter: '0x00000000000000000000000000000000000a4b17',
  })
  // The example's Tinderbrook offer, $422.40 for 192 units, bargained down to $384 within $400.
  const tinderbrook = {
    ...choice,
    candidate: {
      ...choice.candidate,
      version: EXAMPLE_OFFER,
      supplier: { name: EXAMPLE_SELLER_NAME, sandbox: true },
    },
    authorized: { ...choice.authorized, suppliers: [EXAMPLE_SELLER_ID], until: 1_800_090_000n },
  } satisfies Extract<WantChoice, { kind: 'bargain' }>
  const want = {
    what: 'H100',
    quantity: 192,
    deliverBy: AT + 48n * HOUR,
    maxTotal: dollars(400),
    offsetMinutes: 0,
  }
  const order = (status: 'reserved' | 'accepted') =>
    ({
      orderId: 'thread-1',
      thread: example.thread,
      buyer: {
        businessId: 'sandbox-buyer',
        account: example.link.reference.lock,
        lock: example.link.reference.lock,
        chainId: 42431,
        mandateHash: `0x${'cd'.repeat(32)}`,
      },
      requestedAt: AT,
      status,
      reserve: { fundedIn: example.link.fundedIn, amount: 76_800_000n, acceptBy: AT + 900n },
      acceptedIn: null,
    }) as ThreadOrder
  const said = (status: 'reserved' | 'accepted') =>
    bargainedLines(tinderbrook, { ok: true, order: order(status) }, want, AT + 100n)

  it('names the fits it checked and passed over when it picked this seller alone', () => {
    const behind = {
      ...choice.candidate,
      supplier: { name: 'Fixed Compute (test business)', sandbox: true as const },
    }
    const picked = {
      ...tinderbrook,
      picked: { pick: 'soonest' as const, by: 'asked' as const, behind: [behind] },
    }
    const sentence =
      /This agent picked the soonest delivered, as your person asked, and passed over Fixed Compute \(test business\).* at \$[0-9.,]+ listed\./
    const booked = bargainedLines(picked, { ok: true, order: order('reserved') }, want, AT + 100n)
    expect(booked.join(' ')).toMatch(sentence)
    expect(bargainingLines(picked, order('reserved'), want).join(' ')).toMatch(sentence)
    expect(bargainFacts(picked, order('reserved'), want, AT + 100n).picked).toMatchObject({
      pick: 'soonest',
      by: 'asked',
      behind: [{ supplierName: 'Fixed Compute (test business)' }],
    })
    // A bargain the usual ranking chose names nothing.
    expect(said('reserved').join(' ')).not.toContain('passed over')
  })

  it('opens with where it stands, the receipt and the way to stop, then the moves', () => {
    const lines = said('reserved')
    expect(lines[0]).toBe(
      '$76.80 reserved with Tinderbrook Compute (test business), awaiting supplier acceptance.',
    )
    expect(lines[1]).toMatch(
      /^Receipt: https:\/\/\S+\/#receipt=\S+ Anyone with the link can open it,/,
    )
    expect(lines[2]).toMatch(
      /^Stop new commitments: \S+#agent-0x0000000000000000000000000000000000000a6e /,
    )
    expect(lines.slice(3, 8)).toEqual([
      'Tinderbrook Compute (test business) asked $422.40, over your $400 budget.',
      'Your agent offered $337.92.',
      'Its agent came down to $384.',
      'Agreed at $384, within your $400 budget.',
      'That history is for you and your person, and the receipt leaves it out.',
    ])
    expect(lines.join(' ')).not.toMatch(/\bBooked\b|verified|deposit|balance/)
  })

  it('says booked only once the acceptance is on the lock', () => {
    expect(said('accepted')[0]).toBe(
      'Booked with Tinderbrook Compute (test business). $76.80 reserved.',
    )
  })

  it('says the reserve goes back once the acceptance deadline passes with none on the lock', () => {
    const late = bargainedLines(
      tinderbrook,
      { ok: true, order: order('reserved') },
      want,
      AT + 901n,
    )
    expect(late[0]).toBe(
      "$76.80 reserved with Tinderbrook Compute (test business), which didn't accept in time, so the reserve goes back to your business.",
    )
    expect(late.join(' ')).not.toMatch(/awaiting|has until|can cancel/)
    expect(bargainFacts(tinderbrook, order('reserved'), want, AT + 901n)).toMatchObject({
      acceptance: 'missed',
    })
    // At the deadline itself the seller still has time, as the wait for its acceptance judges it.
    expect(said('reserved')[0]).toContain('awaiting supplier acceptance')
    const atDeadline = bargainedLines(
      tinderbrook,
      { ok: true, order: order('reserved') },
      want,
      AT + 900n,
    )
    expect(atDeadline[0]).toContain('awaiting supplier acceptance')
  })

  it('keeps booked meaning the reserve landed, with acceptance saying what the text says', () => {
    const facts = (status: 'reserved' | 'accepted', at: bigint) =>
      bargainFacts(tinderbrook, order(status), want, at)
    // Status stays booked from the moment the reserve lands, and acceptance tells the stages apart.
    expect(facts('reserved', AT + 900n)).toMatchObject({ status: 'booked', acceptance: 'awaited' })
    expect(facts('reserved', AT + 901n)).toMatchObject({ status: 'booked', acceptance: 'missed' })
    expect(facts('accepted', AT + 901n)).toMatchObject({ status: 'booked', acceptance: 'accepted' })
    const accepted = bargainedLines(
      tinderbrook,
      { ok: true, order: order('accepted') },
      want,
      AT + 901n,
    )
    expect(accepted[0]).toMatch(/^Booked with/)
    expect(accepted.join(' ')).not.toMatch(/awaiting|has until/)
  })

  it('shares a receipt that carries only the reference, the subject and the funding', () => {
    const receipt = said('accepted')[1]?.split(' ')[1] ?? ''
    const token = receipt.slice(receipt.indexOf('#receipt=') + 9)
    expect(decodeReceiptToken(token)).toEqual({ ok: true, value: example.link })
    const json = decodeLinkToken(token, Number.POSITIVE_INFINITY)?.json
    expect(Object.keys(json as object).sort()).toEqual(['fundedIn', 'reference', 'subject'])
    const text = JSON.stringify(json)
    expect(text).not.toContain(example.salt.slice(2))
    expect(text).not.toMatch(/thread|moves|unitPrice|2000000|1760000|384/)
  })

  it('carries the same opening in its structured facts', () => {
    const facts = bargainFacts(tinderbrook, order('reserved'), want, AT + 100n)
    expect(facts).toMatchObject({
      status: 'booked',
      reserved: 76.8,
      price: 384,
      seller: 'Tinderbrook Compute (test business)',
      acceptance: 'awaited',
      authorized: { perCommitment: 80, atOnce: 80, suppliers: [EXAMPLE_SELLER_ID] },
    })
    expect(facts.receipt).toBe(said('reserved')[1]?.split(' ')[1])
    expect(facts.stop).toMatch(/#agent-0x0000000000000000000000000000000000000a6e$/)
    expect(facts.moves).toHaveLength(3)
  })

  it('leaves the opening out before the agreed terms are funded', () => {
    const facts = bargainFacts(tinderbrook, null, want, AT + 100n)
    expect(facts).toMatchObject({ status: 'bargain', receipt: null, stop: null, acceptance: null })
  })
})

describe('how long a want waits once its reserve landed', () => {
  const at = BigInt(Math.floor(Date.now() / 1000))
  const example = receiptExample({
    at,
    chainId: 42431,
    lock: '0x00000000000000000000000000000000000010c4',
    fundedIn: `0x${'ef'.repeat(32)}`,
    buyerBusinessId: 'sandbox-buyer',
    mandateHash: `0x${'cd'.repeat(32)}`,
    arbiter: '0x00000000000000000000000000000000000a4b17',
  })
  const reserved = {
    orderId: 'thread-1',
    thread: example.thread,
    buyer: {
      businessId: 'sandbox-buyer',
      account: example.link.reference.lock,
      lock: example.link.reference.lock,
      chainId: 42431,
      mandateHash: `0x${'cd'.repeat(32)}`,
    },
    requestedAt: at,
    status: 'reserved',
    reserve: { fundedIn: example.link.fundedIn, amount: 76_800_000n, acceptBy: at + 900n },
    acceptedIn: null,
  } as unknown as ThreadOrder

  const want = {
    what: 'H100',
    quantity: 192,
    deliverBy: at + 48n * HOUR,
    maxTotal: dollars(400),
    offsetMinutes: 0,
  }

  /** A want whose bargain is funded at once and whose seller never accepts. */
  const silent = async (since: number) => {
    const { bookWant } = wantBooking({
      clock: () => at + 1n,
      services: async () => ({
        checkWant: async () => {},
        findForWant: async () => ({
          ...choice,
          candidate: { ...choice.candidate, version: EXAMPLE_OFFER },
        }),
        reportChoice: () => null,
        bargain: (_: unknown, __: unknown, p: Parameters<SandboxServices['bargain']>[2]) => {
          p?.onThreadStep?.({ step: 'agreed', order: reserved })
          p?.onThreadStep?.({ step: 'reserved', fundedIn: null, order: reserved })
          return new Promise(() => {})
        },
      }),
      wantAcceptanceWait: 1_500,
    } as unknown as Parameters<typeof wantBooking>[0])
    const started = Date.now()
    const told = await bookWant(want, undefined, {}, undefined, undefined, since)
    return { told, took: Date.now() - started }
  }

  it('waits its short time for the seller, and answers at once when the call has no time left', async () => {
    const waited = await silent(Date.now())
    expect(waited.took).toBeGreaterThanOrEqual(1_400)
    // The call already waited as long as a client gives it, such as on its person's approval.
    const late = await silent(Date.now() - STATUS_WAIT_MAX * 1000)
    expect(late.took).toBeLessThan(1_000)
    for (const { told } of [waited, late]) {
      expect(told.text).toContain('**Not booked yet.**')
      expect(told.text).toMatch(/#receipt=/)
      expect(told.structured).toMatchObject({ acceptance: 'awaited' })
    }
  })
})

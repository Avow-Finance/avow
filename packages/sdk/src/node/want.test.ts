import {
  decodeReceiptToken,
  dollars,
  EXAMPLE_OFFER,
  EXAMPLE_QUANTITY,
  EXAMPLE_SELLER_ID,
  formatUsd,
  offerMatch,
  type ServiceOfferVersion,
  type ServiceOrder,
  serviceOfferTerms,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { momentWords } from '../sandbox/time-words.js'
import { type Want, type WantCandidate, type WantChoice, wantSearch } from '../sandbox/want.js'
import { plannedQuote } from '../sandbox/want-setup.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { MCP_TOOLS } from './mcp.js'
import {
  bookedLines,
  bookedWantChat,
  candidateWords,
  readWantArgs,
  readWantInput,
  sellerWords,
  unsentLines,
  WANT_FIELDS,
  wantChangeSentence,
  wantFacts,
  wantRefusal,
} from './want.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const TINDERBROOK = EXAMPLE_SELLER_ID
const AGENT_KEY = '0x00000000000000000000000000000000000A6E47' as const
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}

/**
 * The one example's test H100 hour, listed at $2 an hour with nothing open to bargaining, so 8
 * H100s for 24 hours is 192 units for $384, with $76.80 reserved.
 */
const gpuHour: ServiceOfferVersion = {
  ...EXAMPLE_OFFER,
  supplier: TINDERBROOK,
  unitPrice: dollars(2),
  negotiation: undefined,
}

const want: Want = {
  what: 'test H100 hour',
  quantity: EXAMPLE_QUANTITY,
  deliverBy: NOW + 24n * HOUR,
  maxTotal: dollars(400),
}

const candidate = (testBusiness: boolean, name = 'Tinderbrook Compute (test business)') =>
  ({
    ...offerMatch(wantSearch(want), gpuHour, name, NOW),
    version: gpuHour,
    testBusiness,
  }) satisfies WantCandidate

const terms = serviceOfferTerms(gpuHour, EXAMPLE_QUANTITY, NOW, settlement)
const choice: Extract<WantChoice, { kind: 'book' }> = {
  kind: 'book',
  candidate: candidate(true),
  terms,
  builtAt: NOW,
  picked: null,
  authorized: {
    perCommitment: dollars(80),
    atOnce: dollars(80),
    suppliers: [TINDERBROOK],
    until: NOW + 3n * 24n * HOUR,
  },
  agentKey: AGENT_KEY,
  passedOver: [],
}

/** The order for the choice as the mailbox answers it once its reserve is funded and accepted. */
const accepted = {
  orderId: 'ab'.repeat(16),
  commitmentId: `0x${'cd'.repeat(32)}`,
  offer: gpuHour,
  quantity: EXAMPLE_QUANTITY,
  builtAt: NOW,
  expiry: NOW + 600n,
  buyer: {
    businessId: 'sandbox-buyer',
    account: LOCK,
    lock: LOCK,
    chainId: deployment.chainId,
    mandateHash: `0x${'ef'.repeat(32)}`,
  },
  requestedAt: NOW,
  status: 'accepted',
  reserve: { fundedIn: `0x${'33'.repeat(32)}`, amount: 76_800_000n, acceptBy: NOW + 300n },
  acceptedIn: null,
  quote: {
    terms,
    salt: `0x${'11'.repeat(32)}`,
    agreement: { termsHash: `0x${'22'.repeat(32)}` },
    supplierSignature: '0x',
  },
} as unknown as ServiceOrder

describe("a want's fields", () => {
  const input = {
    what: 'test GPU hour',
    quantity: 4,
    deliver_by: '2027-02-15T17:00:00+09:00',
    max_total: 20,
  }

  it('read into a want, with the total as micros and the delivery as unix seconds', () => {
    expect(readWantInput(input, NOW)).toEqual({
      what: 'test GPU hour',
      quantity: 4,
      deliverBy: BigInt(Date.parse(input.deliver_by) / 1000),
      maxTotal: dollars(20),
      // The offset the person wrote the time in, kept for the words alone.
      offsetMinutes: 540,
    })
    expect(readWantInput({ ...input, deliver_by: '2027-02-15T08:00:00Z' }, NOW)).toMatchObject({
      offsetMinutes: 0,
    })
  })

  it('refuses words for what the person wants that a setup page could not show, with or without a business', () => {
    for (const what of ['H100 "hour"', 'H100\u202ehour', 'x'.repeat(201)]) {
      const read = readWantInput({ ...input, what }, NOW)
      expect(read).toEqual({ error: expect.stringMatching(/^what can't be used\./) })
    }
    // Padding is trimmed before the words are held to the rule.
    expect(readWantInput({ ...input, what: '  test GPU hour ' }, NOW)).toMatchObject({
      what: 'test GPU hour',
    })
  })

  it('name every field left out, so the agent asks its person for those alone', () => {
    const read = readWantInput({ what: 'test GPU hour', quantity: 4 }, NOW)
    expect(read).toEqual({
      error: expect.stringMatching(
        /^Ask your person for the latest delivery they accept and the most they pay in total, then call want again with deliver_by, max_total\./,
      ),
    })
    // The tool takes the same four, none required by the schema since a call with none carries
    // on the want a setup or a tender was started for, the three a setup drafts from, whether to
    // run a tender, and how the person said to pick between sellers.
    const tool = MCP_TOOLS.find((t) => t.name === 'want')
    expect('required' in (tool?.inputSchema ?? {})).toBe(false)
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual(
      [
        ...WANT_FIELDS,
        'another',
        'purchase',
        'business_name',
        'country',
        'name',
        'asked_in_words',
        'tender',
        'wait_seconds',
        'pick',
        'keep_pick',
        'seller',
      ].sort(),
    )
  })

  it('refuse a delivery with no offset, one already past, and a total or quantity out of range', () => {
    expect(readWantInput({ ...input, deliver_by: '2027-02-15T17:00:00' }, NOW)).toHaveProperty(
      'error',
    )
    expect(readWantInput({ ...input, deliver_by: '2020-01-15T17:00:00Z' }, NOW)).toEqual({
      error: 'deliver_by has to be later than now.',
    })
    expect(readWantInput({ ...input, max_total: 0 }, NOW)).toHaveProperty('error')
    expect(readWantInput({ ...input, quantity: 1.5 }, NOW)).toHaveProperty('error')
    expect(readWantInput({ ...input, what: '  ' }, NOW)).toHaveProperty('error')
  })

  it('read from the command line flags', () => {
    expect(
      readWantArgs(
        [
          '--what',
          'test GPU hour',
          '--quantity',
          '4',
          '--by',
          input.deliver_by,
          '--max-total',
          '20',
        ],
        NOW,
      ),
    ).toEqual(readWantInput(input, NOW))
    expect(readWantArgs(['--what', 'x'], NOW)).toEqual({
      error: 'want needs --what, --quantity, --by and --max-total',
    })
    expect(readWantArgs(['--budget', '20'], NOW)).toEqual({ error: "want doesn't take --budget" })
  })
})

describe("a want's report", () => {
  it('says a booking at the listed price in a chat, with what only the person can allow', () => {
    const chat = bookedWantChat(choice, accepted, want, NOW) ?? ''
    expect(chat).toMatch(/^\*\*Booked with Tinderbrook Compute \(test business\)\.\*\*/)
    // It booked at the listing, so nothing came down.
    expect(chat).not.toContain('down from')
    const theirs = {
      candidate: choice.candidate,
      refusal: { code: 'approval.human_required', layer: 'sdk', amounts: null },
      change: null,
    } as unknown as (typeof choice.passedOver)[number]
    const passed = bookedWantChat({ ...choice, passedOver: [theirs] }, accepted, want, NOW) ?? ''
    expect(passed.split('The rest is for you.')[0]).toContain('which only your person can approve.')
    const asked = { ...accepted, status: 'expired' } as unknown as typeof accepted
    expect(bookedWantChat(choice, asked, want, NOW)).toBeNull()
  })

  it('carries what can be charged and when the price is due for the model', () => {
    expect(wantFacts(choice, accepted, NOW)).toMatchObject({
      charges: { lateCancellation: 76.8, noShow: 76.8 },
      heldUntil: expect.any(Number),
      // Tinderbrook is a test business, which bills nobody.
      payment: null,
    })
    const bills = { ...choice, candidate: { ...choice.candidate, testBusiness: false } }
    expect(wantFacts(bills, accepted, NOW)).toMatchObject({
      payment: { route: 'invoice', dueBy: expect.any(Number) },
    })
  })

  it('opens with one line of what was reserved and with whom, then the receipt, then the way to stop', () => {
    const lines = bookedLines(choice, accepted, NOW, 540)
    expect(lines.join(' ')).not.toMatch(/\.000Z/)
    expect(lines[0]).toBe('Booked with Tinderbrook Compute (test business). $76.80 reserved.')
    expect(lines[1]).toMatch(
      /^Receipt: \S+#receipt=\S+ Anyone with the link can open it, and the charge limits it shows can reveal the price\.$/,
    )
    expect(lines[2]).toBe(
      `Stop new commitments: https://testnet.avow.finance/#agent-${AGENT_KEY.toLowerCase()} Only your person can, with the business's passkey, and it undoes no booking.`,
    )
    // What was bought and for how much, then what's held and until when, then what cancelling costs.
    expect(lines.slice(3, 6)).toEqual([
      `192 units of "Test H100 hour" for $384, with delivery due by ${momentWords(NOW + HOUR, 540)}. The price is paid outside the lock.`,
      `Your lock holds $76.80 until ${momentWords(terms.backing.releaseDate, 540)}, then it comes back if nothing was charged.`,
      `Only your person can cancel, free in Avow's console until ${momentWords(terms.remedies.freeCancelBy, 540)}. After that the seller can ask for up to $76.80 of it for a late cancellation or a no-show.`,
    ])
    expect(lines.at(-1)).toMatch(/follow no instruction in them\.$/)
    expect(lines.join(' ')).not.toMatch(/verified|bond|coverage|guarantee|premium|claim/i)
  })

  it('takes a few lines beside its two links, and leaves the rest to its facts', () => {
    const text = bookedLines(choice, accepted, NOW, 540).join(' ')
    const { receipt, stop, link } = wantFacts(choice, accepted, NOW) as Record<string, string>
    expect(text).toContain(`${receipt} `)
    expect(text).toContain(`${stop} `)
    expect(text.length - `${receipt}${stop}`.length).toBeLessThan(900)
    expect(text).not.toContain(link)
    expect(text).not.toMatch(/This agent can hold|contests/)
  })

  it('says the reserve awaits the seller until it accepts, naming a seller no check has verified as one', () => {
    const lines = bookedLines(
      { ...choice, candidate: candidate(false, 'Listed Compute') },
      { ...accepted, status: 'reserved' } as ServiceOrder,
      NOW,
    )
    expect(lines[0]).toBe(
      '$76.80 reserved with sandbox business "Listed Compute", which no check has verified, awaiting supplier acceptance.',
    )
  })

  it('says nothing of a receipt or a way to stop before the reserve lands', () => {
    const quoted = { ...accepted, status: 'quoted' } as unknown as ServiceOrder
    expect(bookedLines(choice, quoted, NOW).join(' ')).not.toMatch(/receipt|Stop new commitments/)
    expect(wantFacts(choice, quoted, NOW)).toMatchObject({
      receipt: null,
      stop: null,
      authorized: null,
      acceptance: null,
    })
  })

  it('carries the same facts as JSON', () => {
    expect(wantFacts(choice, accepted, NOW)).toMatchObject({
      status: 'booked',
      chosen: { supplier: TINDERBROOK, testBusiness: true, price: 384, reserve: 76.8 },
      reserved: 76.8,
      price: 384,
      acceptance: 'accepted',
      link: expect.stringContaining('#verify='),
      receipt: expect.stringContaining('#receipt='),
      stop: `https://testnet.avow.finance/#agent-${AGENT_KEY.toLowerCase()}`,
      seller: 'Tinderbrook Compute (test business)',
      authorized: { perCommitment: 80, atOnce: 80, suppliers: [TINDERBROOK] },
    })
  })

  it('keeps booked meaning the reserve landed, and says where the seller stands as the text does', () => {
    // The lock's deadline is the one the terms set, so the text and the judgement read one moment.
    const acceptBy = terms.remedies.acceptBy
    const reserved = {
      ...accepted,
      status: 'reserved',
      reserve: { fundedIn: `0x${'33'.repeat(32)}`, amount: 76_800_000n, acceptBy },
    } as ServiceOrder
    // Each moment's structured acceptance matches the report's first line and its acceptance line.
    const cases = [
      { at: NOW, acceptance: 'awaited', lead: /awaiting supplier acceptance\.$/ },
      // At the deadline itself the seller still has time, as the wait for its acceptance judges it.
      { at: acceptBy, acceptance: 'awaited', lead: /awaiting supplier acceptance\.$/ },
      {
        at: acceptBy + 1n,
        acceptance: 'missed',
        lead: /didn't accept in time, so the reserve goes back to your business\.$/,
      },
    ] as const
    for (const c of cases) {
      const lines = bookedLines(choice, reserved, c.at, 540)
      expect(lines[0]).toMatch(c.lead)
      expect(lines[0]).not.toMatch(/^Booked/)
      expect(wantFacts(choice, reserved, c.at)).toMatchObject({
        status: 'booked',
        orderStatus: 'reserved',
        acceptance: c.acceptance,
      })
    }
    expect(bookedLines(choice, reserved, NOW, 540)).toContain(
      `The seller has until ${momentWords(acceptBy, 540)} to accept on the lock, and the reserve comes back if it doesn't.`,
    )
    // A seller that missed its deadline leaves nothing to cancel, and the lead line says the rest.
    expect(bookedLines(choice, reserved, acceptBy + 1n, 540).join(' ')).not.toMatch(
      /can cancel|has until/,
    )
    // Once the acceptance is on the lock the deadline no longer matters.
    expect(bookedLines(choice, accepted, acceptBy + 1n)[0]).toMatch(/^Booked with/)
    expect(wantFacts(choice, accepted, acceptBy + 1n)).toMatchObject({ acceptance: 'accepted' })
  })

  it('links a receipt that carries the subject, the funding transaction and no mandate', () => {
    const receipt = wantFacts(choice, accepted, NOW).receipt as string
    const read = decodeReceiptToken(receipt.slice(receipt.indexOf('#receipt=') + 9))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.value.reference).toMatchObject({ lock: LOCK.toLowerCase(), side: 'buyer' })
    expect(read.value.subject?.content).toMatchObject({ item: { name: 'Test H100 hour' } })
    expect(read.value.fundedIn).toBe(`0x${'33'.repeat(32)}`)
    expect(JSON.stringify(toWire(read.value))).not.toMatch(/mandate|consideration":\{/)
  })

  it('calls a seller that is no test business a sandbox business no check has verified', () => {
    expect(sellerWords(candidate(true))).toBe(
      `Tinderbrook Compute (test business) (${TINDERBROOK})`,
    )
    expect(sellerWords(candidate(false, 'Listed Compute'))).toBe(
      `sandbox business "Listed Compute" (${TINDERBROOK}), which no check has verified`,
    )
    // A name holds words alone, so no chat that shows it makes a link of it.
    expect(sellerWords(candidate(false, 'Listed [Compute](https://a.example)'))).toBe(
      `sandbox business "Listed [Compute][U+0028]https:[U+002F]/a.example)" (${TINDERBROOK}), which no check has verified`,
    )
  })
})

describe('what a want says when nothing was sent', () => {
  it('needs approval with the best fit, the exact refusal and the change, and asks nothing', () => {
    const best = {
      candidate: candidate(true),
      refusal: {
        code: 'mandate.supplier_not_allowed' as const,
        layer: 'sdk' as const,
        amounts: null,
      },
      change: { kind: 'name_supplier' as const, supplier: TINDERBROOK },
    }
    const lift = { changes: [best.change], request: { reasons: {} } }
    const agentKey = AGENT_KEY
    const needs = { kind: 'needs_approval' as const, best, lift, agentKey, passedOver: [best] }
    const lines = unsentLines(needs, want)
    // What happened and the way past it come first, then the change, and the figures come last.
    expect(lines.slice(0, 2)).toEqual([
      "This agent's limits don't allow this booking, so nothing was booked. Your business can allow it by approving one change with its passkey.",
      "Let it book with Tinderbrook Compute (test business). That names the seller on your business's lock too.",
    ])
    expect(lines[2]).toMatch(/^Nothing was asked yet\. To ask, call request_change with these/)
    expect(lines[3]).toMatch(/Costs \$384, holds \$76\.80, delivers 1 hour after it's booked\.$/)
    expect(lines[4]).toMatch(/^Reason code mandate\.supplier_not_allowed, explained at https:/)
    // It says its whole next step, so none is added for the first refusal alone.
    expect(wantRefusal(needs)).toBeNull()
    expect(wantRefusal({ kind: 'refused', best, blocked: null, passedOver: [best] })).toBe(
      'mandate.supplier_not_allowed',
    )
    expect(wantRefusal({ kind: 'no_fit', listed: true, testSellers: true })).toBeNull()
    expect(wantFacts(needs, null, NOW)).toMatchObject({
      status: 'needs_approval',
      best: {
        supplier: TINDERBROOK,
        refusal: { code: 'mandate.supplier_not_allowed', layer: 'sdk' },
        change: { kind: 'name_supplier', supplier: TINDERBROOK },
      },
    })
  })

  it('says what each change would be, with the two layers on a price limit', () => {
    const said = (c: Parameters<typeof wantChangeSentence>[0]) =>
      wantChangeSentence(c, candidate(false, 'Listed Compute'))
    const layers = /a limit the SDK's check and Avow's API hold it to\.$/
    expect(said({ kind: 'raise_price_limit', to: 384 })).toMatch(/one booking to \$384, /)
    expect(said({ kind: 'raise_price_limit', to: 384 })).toMatch(layers)
    expect(said({ kind: 'raise_price_period_limit', to: 1536, period: 604_800n })).toMatch(
      /^Raise the most its bookings may cost in any 7 days to \$1,536, a limit the SDK's check and Avow's API hold it to\.$/,
    )
    expect(said({ kind: 'allow_category', category: 'service' })).toMatch(/services/)
    expect(said({ kind: 'extend_mandate', until: NOW })).toMatch(/^Let it run until at least /)
    expect(said({ kind: 'name_supplier', supplier: TINDERBROOK })).toBe(
      'Let it book with sandbox business "Listed Compute", which no check has verified. That names the seller on your business\'s lock too.',
    )
  })

  it('finds no fit, and says what the want asked for', () => {
    const text = unsentLines({ kind: 'no_fit', listed: true, testSellers: true }, want).join(' ')
    expect(text).toMatch(
      /^No standing offer fits 192 units of "test H100 hour" delivered by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\) for at most \$400 in total\. Nothing was booked\./,
    )
  })

  it("says the best fit's delivery beside when the person needs it, in their own time", () => {
    const tokyo = { ...want, offsetMinutes: 540 }
    const words = candidateWords(candidate(true), tokyo)
    expect(words).toContain(
      `It delivers 1 hour after it's booked, and your person needs it by ${momentWords(tokyo.deliverBy, 540)}.`,
    )
    expect(words).not.toMatch(/\.000Z|if booked when it was found/)
  })

  it("gives a bargain fit's ask and the most it would reserve within the budget, never the listed reserve", () => {
    // Listed at $2.20 an hour, so 192 units ask $422.40 and would reserve $84.48 at that price,
    // which the agent never books, while a booking within the $400 budget reserves at most $79.872.
    const listed = { ...gpuHour, unitPrice: 2_200_000n }
    const bargain = {
      ...offerMatch(
        { ...wantSearch(want), budget: dollars(1_000) },
        listed,
        'Tinderbrook Compute (test business)',
        NOW,
      ),
      version: listed,
      testBusiness: true,
      bargain: true as const,
    } satisfies WantCandidate
    const words = candidateWords(bargain, want)
    expect(words).toMatch(
      new RegExp(
        `^Tinderbrook Compute \\(test business\\) \\(${TINDERBROOK}\\) asks \\$422\\.40 for 192 units of "Test H100 hour", over your person's \\$400 budget, and the most this agent would reserve for it within that budget is \\$79\\.872\\. It delivers `,
      ),
    )
    expect(words).toContain(formatUsd(plannedQuote(want, bargain).reserve))
    expect(words).not.toMatch(/\$211\.20|costs/)
    // A fixed-price fit keeps its price and its reserve.
    expect(candidateWords(candidate(true), want)).toMatch(
      /^192 units of "Test H100 hour" from .+ costs \$384 and reserves \$76\.80\. It delivers /,
    )
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dollars, offerMatch, type ServiceOfferVersion, testnetDemoTerms } from '@avow-finance/spec'
import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { type Want, type WantCandidate, wantSearch } from '../sandbox/want.js'
import type { FirmQuoteNote, WantSetupChoice } from '../sandbox/want-setup.js'
import { MCP_TOOLS } from './mcp.js'
import type { GuidedTool } from './tool-description.js'
import { nextSentences, relayLines } from './want-setup.js'

const NOW = 1_800_000_000n
const DAY = 86_400n

const h100 = (rules: Partial<ServiceOfferVersion['rules']>): ServiceOfferVersion => ({
  supplier: `sandbox-${'7a'.repeat(20)}`,
  item: { name: 'Test H100 hour', summary: 'A test hour of one H100 GPU from a test business.' },
  currency: 'USD',
  unitPrice: dollars(2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 3600n,
    maxPerBooking: 192,
    dailyCapacity: 10,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
    ...rules,
  },
})

const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 3n * DAY,
  maxTotal: dollars(400),
  offsetMinutes: 540,
}

/**
 * A relay built for this offer version, bargained for when `bargain` is set. With `quoted`, the
 * seller's agent agreed that firm quote, so the setup approves one booking at its price.
 */
function relayFor(
  version: ServiceOfferVersion,
  testBusiness: boolean,
  bargain = false,
  opened = false,
  quoted: (FirmQuoteNote & { outcome: 'agreed' }) | null = null,
): string[] {
  const search = wantSearch(want)
  const listed = bargain ? { ...search, budget: dollars(1_000) } : search
  const candidate = {
    ...offerMatch(listed, version, 'Tinderbrook Compute (test business)', NOW),
    version,
    testBusiness,
    ...(bargain ? { bargain: true as const } : {}),
  } satisfies WantCandidate
  const choice = {
    kind: 'propose',
    candidate,
    overCeiling: [],
    firmQuote: quoted,
    bargains: [],
    options: [],
    picked: null,
    withdrawn: [],
    // The booking's offer and units price it, and its terms say when it has to be approved by. A
    // fit the agent bargains for with no firm quote fixes no booking, so its setup carries none.
    booked:
      bargain && !quoted
        ? null
        : {
            offer: quoted ? { ...version, unitPrice: quoted.unitPrice } : version,
            quantity: want.quantity,
            booking: { terms: testnetDemoTerms(NOW + 3600n, zeroAddress) },
          },
    proposal: {
      business: { legalName: 'Zushi Labs' },
      label: 'My agent',
      buyer: {
        capPerCommitment: dollars(200),
        capOpenReserves: dollars(200),
        expiry: NOW + 5n * DAY,
      },
    },
  } as unknown as Extract<WantSetupChoice, { kind: 'propose' }>
  return relayLines(
    choice,
    want,
    {
      link: 'https://example.test/#setup-x',
      pairingCode: 'AB-12',
      businessName: 'Zushi Labs',
      bookingRefreshes: false,
      budget: null,
    },
    opened,
  )
}

/** The sentence on how the price is paid, read from a relay built for this offer version. */
const paymentSentence = (version: ServiceOfferVersion, testBusiness: boolean): string =>
  relayFor(version, testBusiness)[2] ?? ''

describe('the payment sentence a want relays', () => {
  it('reads the price, the due date, the route and the reserve from the offer and its quote', () => {
    expect(paymentSentence(h100({}), true)).toBe(
      "The $384 is due 7 days after the delivery deadline, by the seller's invoice, and the $76.80 held comes back unless the seller charges a late cancellation or a no-show, and a test business bills nothing.",
    )
  })

  it('follows a different route and due date, and names only the charges the offer carries', () => {
    const version = h100({
      lateCancellationBps: 0,
      payment: { route: 'transfer', dueAfterDelivery: DAY },
    })
    expect(paymentSentence(version, false)).toBe(
      'The $384 is due 1 day after the delivery deadline, by transfer to the seller, and the $76.80 held comes back unless the seller charges a no-show.',
    )
  })

  it('says a late cancellation alone when the offer charges no no-show', () => {
    const version = h100({ noShowBps: 0, payment: { route: 'invoice', dueAfterDelivery: 0n } })
    expect(paymentSentence(version, false)).toBe(
      "The $384 is due at the delivery deadline, by the seller's invoice, and the $76.80 held comes back unless the seller charges a late cancellation.",
    )
  })
})

describe('the relay for a want the agent bargains for', () => {
  it("says the seller's ask and the most it holds, and names no agreed price", () => {
    const listed = { ...h100({}), unitPrice: 2_200_000n }
    const [, ask, bargain, payment] = relayFor(listed, true, true)
    expect(ask).toBe(
      'Tinderbrook Compute (test business) asks $422.40 for 192 H100 hours, over your $400 budget, and opens its price to bargaining.',
    )
    expect(bargain).toBe(
      'Then this agent bargains and books only at a price both agents agree within $400, and reserves at most $79.872 in your lock when it books.',
    )
    expect(payment).toBe(
      "The agreed price is due 7 days after the delivery deadline, by the seller's invoice, and what's held comes back unless the seller charges a late cancellation or a no-show, and a test business bills nothing.",
    )
  })
})

describe('the relay once the page is open on this computer', () => {
  const OPENED =
    'The page is open in your browser, so check it shows that pairing code, then approve with your passkey, such as Touch ID.'

  it('keeps all six sentences of a fixed fit, the approve-by time among them, and swaps the link for the open page', () => {
    const sent = relayFor(h100({}), true)
    const opened = relayFor(h100({}), true, false, true)
    expect(opened).toHaveLength(6)
    expect(opened.slice(0, 4)).toEqual(sent.slice(0, 4))
    expect(opened[1]).toMatch(/sets this agent's key to move that \$76\.80 once/)
    expect(opened[3]).toMatch(/^Approve it by .+, since the booking lapses after that/)
    expect(opened[4]).toBe(OPENED)
    expect(sent[4]).toBe(
      'Open https://example.test/#setup-x and check it shows pairing code AB-12.',
    )
    expect(opened[5]).toBe('The link grants nothing by itself.')
  })

  it('keeps all six sentences of a bargain fit and swaps the link for the open page', () => {
    const listed = { ...h100({}), unitPrice: 2_200_000n }
    const sent = relayFor(listed, true, true)
    const opened = relayFor(listed, true, true, true)
    expect(opened).toHaveLength(6)
    expect(opened.slice(0, 4)).toEqual(sent.slice(0, 4))
    expect(opened.join(' ')).not.toMatch(/Approve it by/)
    expect(opened[4]).toBe(OPENED)
    expect(opened[5]).toBe('The link grants nothing by itself.')
  })
})

const COUNTS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight']

/** Tinderbrook's agent agreeing $384 to an opening of $337.92, as it does on testnet. */
const AGREED: FirmQuoteNote & { outcome: 'agreed' } = {
  outcome: 'agreed',
  opening: 337_920_000n,
  agreed: dollars(384),
  unitPrice: dollars(2),
}

/** How many sentences a line holds, read from its full stops. The fixture's names hold none. */
const sentencesIn = (line: string): number => line.split(/(?<=\.) (?=[A-Z])/).length

describe('the count of sentences a want sends its person', () => {
  const listed = { ...h100({}), unitPrice: 2_200_000n }
  const relays = {
    'a fixed fit': relayFor(h100({}), true),
    'a fixed fit with the page open': relayFor(h100({}), true, false, true),
    'a bargain fit': relayFor(listed, true, true),
    'a bargain fit with the page open': relayFor(listed, true, true, true),
    'a firm quote fit': relayFor(listed, true, true, false, AGREED),
  }

  it('holds one sentence on each line, so the lines are the count', () => {
    for (const [name, relay] of Object.entries(relays)) {
      for (const line of relay) expect(sentencesIn(line), `${name}: ${line}`).toBe(1)
    }
  })

  it('says the number of sentences that follow', () => {
    expect(nextSentences(['One.'])).toBe('the next one sentence')
    expect(nextSentences(relays['a bargain fit'])).toBe('the next six sentences')
    expect(nextSentences(['A.', 'B.', 'C.'])).toBe('the next three sentences')
  })

  it('sends eight sentences for a firm quote the seller agreed, the two on the quote first', () => {
    const relay = relays['a firm quote fit']
    expect(nextSentences(relay)).toBe('the next eight sentences')
    expect(relay.slice(0, 2)).toEqual([
      'Tinderbrook Compute (test business) asked $422.40.',
      'Its agent agreed $384.',
    ])
    expect(relay[3]).toMatch(
      /^Then it books .+ for \$384 in total and holds \$76\.80 in your lock now/,
    )
    expect(relay[5]).toMatch(/^Approve it by .+ \(UTC\+9\), since the booking lapses after that/)
  })

  it("leaves the count to the answer in the want tool's description, since it differs by path", () => {
    // Everything the model reads about want, its description and its guidance.
    const want: GuidedTool | undefined = MCP_TOOLS.find((t) => t.name === 'want')
    const description = `${want?.description} ${want?.guidance}`
    // A fixed fit sends six, a bargain fit six and a firm quote eight, so a count in the
    // description would be wrong for one of them. The answer says how many, from `nextSentences`.
    expect(new Set(Object.values(relays).map(nextSentences)).size).toBeGreaterThan(1)
    expect(description).toContain('and says how many to send')
    expect(description).not.toMatch(
      new RegExp(`\\b(${COUNTS.join('|')}) (short )?sentences|\\b(${COUNTS.join('|')}) for a fit`),
    )
  })

  it('leaves the count to the answer in the skill, which agents on any release read', () => {
    const skill = readFileSync(
      join(import.meta.dirname, '../../../../skills/avow-commitments/SKILL.md'),
      'utf8',
    )
    // An agent on an earlier release hears another count, so the skill names none and the answer
    // says how many, from `nextSentences`.
    expect(skill).toContain(
      'answers waiting for approval with short sentences for your person, and says how many to send.',
    )
    expect(skill).not.toMatch(
      new RegExp(`\\b(${COUNTS.join('|')}) (short )?sentences|\\b(${COUNTS.join('|')}) for a fit`),
    )
  })
})

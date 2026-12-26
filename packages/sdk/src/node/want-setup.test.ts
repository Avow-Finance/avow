import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dollars, offerMatch, type ServiceOfferVersion, testnetDemoTerms } from '@avow-finance/spec'
import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { type Want, type WantCandidate, wantSearch } from '../sandbox/want.js'
import type { FirmQuoteNote, WantSetupChoice } from '../sandbox/want-setup.js'
import { MCP_TOOLS } from './mcp.js'
import { usdCents } from './tool-answer.js'
import type { GuidedTool } from './tool-description.js'
import { nextSentences, relayLines, setupFactLines } from './want-setup.js'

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

/** What the lines read of the setup beside its choice. */
const SETUP = {
  link: 'https://example.test/#setup-x',
  pairingCode: 'AB-12',
  businessName: 'Zushi Labs',
  bookingRefreshes: false,
  budget: null,
  now: NOW,
}

type Proposed = Extract<WantSetupChoice, { kind: 'propose' }>

/**
 * A choice built for this offer version, bargained for when `bargain` is set. With `quoted`, the
 * seller's agent agreed that firm quote, so the setup approves one booking at its price.
 */
function choiceFor(
  version: ServiceOfferVersion,
  testBusiness: boolean,
  bargain = false,
  quoted: (FirmQuoteNote & { outcome: 'agreed' }) | null = null,
): Proposed {
  const search = wantSearch(want)
  const listed = bargain ? { ...search, budget: dollars(1_000) } : search
  const candidate = {
    ...offerMatch(listed, version, 'Tinderbrook Compute (test business)', NOW),
    version,
    testBusiness,
    ...(bargain ? { bargain: true as const } : {}),
  } satisfies WantCandidate
  const fixed = !bargain || quoted !== null
  const total = quoted?.agreed ?? candidate.quote.total
  return {
    kind: 'propose',
    candidate,
    overCeiling: [],
    firmQuote: quoted,
    bargains: [],
    options: fixed
      ? [
          {
            candidate,
            firmQuote: quoted,
            facts: {
              total,
              listedTotal: candidate.quote.total,
              bargained: quoted !== null,
              held: total / 5n,
              deliverBy: NOW + 3600n,
              freeCancelBy: NOW + 900n,
              goodUntil: NOW + 600n,
            },
          },
        ]
      : [],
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
  } as unknown as Proposed
}

/** What the person hears of `choiceFor`. */
const relayFor = (
  version: ServiceOfferVersion,
  testBusiness: boolean,
  bargain = false,
  opened = false,
  quoted: (FirmQuoteNote & { outcome: 'agreed' }) | null = null,
): string[] => relayLines(choiceFor(version, testBusiness, bargain, quoted), want, SETUP, opened)

/** Tinderbrook's agent agreeing $384 to an opening of $337.92, as it does on testnet. */
const AGREED: FirmQuoteNote & { outcome: 'agreed' } = {
  outcome: 'agreed',
  opening: 337_920_000n,
  agreed: dollars(384),
  unitPrice: dollars(2),
}

/** The sentence on how the price is paid, which the model hears for this offer version. */
const paymentSentence = (version: ServiceOfferVersion, testBusiness: boolean): string =>
  setupFactLines(choiceFor(version, testBusiness), want, SETUP)[2] ?? ''

describe('the payment sentence a want tells the model', () => {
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

describe('the lines a person reads before they open the setup page', () => {
  const listed = { ...h100({}), unitPrice: 2_200_000n }
  // One H100 SXM hour at $2.07, whose reserve is $79.488.
  const sxm = { ...h100({}), unitPrice: 2_300_000n }

  it('say an agreed deal, the link with its code and what the link does, and no more', () => {
    const relay = relayLines(
      choiceFor(listed, true, true, AGREED),
      want,
      { ...SETUP, bookingRefreshes: true },
      false,
    )
    expect(relay).toEqual([
      'Tinderbrook Compute (test business), $384 (listed $422.40), delivered by 6:00 pm today (UTC+9), $76.80 held.',
      'Approve it at https://example.test/#setup-x once it shows pairing code AB-12.',
      'The link approves nothing by itself, and a test business delivers and bills nothing.',
    ])
  })

  it('give each of two deals a line, with what is held never shown as less than it is', () => {
    const one = choiceFor(listed, true, true, AGREED)
    const agreed = { ...AGREED, agreed: 397_440_000n, unitPrice: 2_070_000n }
    const two = choiceFor(sxm, true, true, agreed)
    const relay = relayLines(
      { ...one, options: [...one.options, ...two.options] } as Proposed,
      want,
      SETUP,
    )
    expect(relay).toEqual([
      'Tinderbrook Compute (test business), $384 (listed $422.40), delivered by 6:00 pm today (UTC+9), $76.80 held.',
      'Tinderbrook Compute (test business), $397.44 (listed $441.60), delivered by 6:00 pm today (UTC+9), $79.49 held.',
      'Pick one at https://example.test/#setup-x once it shows pairing code AB-12.',
      'The link approves nothing by itself, and test businesses deliver and bill nothing.',
    ])
    expect(usdCents(79_480_001n)).toBe('$79.49')
    expect(usdCents(79_480_000n)).toBe('$79.48')
  })

  it('say what an agent that still bargains may then do by itself, and name no agreed price', () => {
    const [ask, grant] = relayFor(listed, true, true)
    expect(ask).toBe(
      'Tinderbrook Compute (test business) asks $422.40, over your $400 budget, and opens its price to bargaining.',
    )
    expect(grant).toMatch(
      /^Once you approve, this agent bargains and books by itself, only with that seller and at \$400 or less, holding at most \$200 at once, until .+ \(UTC\+9\)\.$/,
    )
  })

  it('say when a booking nothing can refresh lapses', () => {
    expect(relayFor(h100({}), true)[1]).toMatch(
      /^This deal lapses at .+, and this agent has to ask again after that\.$/,
    )
  })

  it('call no seller a test business that Avow lists as none', () => {
    const relay = relayFor(h100({}), false)
    expect(relay[0]).toContain('which no check has verified')
    expect(relay.at(-1)).toBe('The link approves nothing by itself.')
  })

  it('swap the link for the open page and keep the rest', () => {
    for (const bargain of [false, true]) {
      const sent = relayFor(bargain ? listed : h100({}), true, bargain)
      const opened = relayFor(bargain ? listed : h100({}), true, bargain, true)
      expect(opened).toHaveLength(sent.length)
      expect(opened.at(-2)).toMatch(
        /^Approve .+ on the page now open on your computer, or at https:\S+, once it shows/,
      )
      expect(opened.filter((_, i) => i !== opened.length - 2)).toEqual(
        sent.filter((_, i) => i !== sent.length - 2),
      )
    }
  })
})

describe('what the model hears beside those lines', () => {
  const listed = { ...h100({}), unitPrice: 2_200_000n }

  it('holds every term a person no longer reads in the chat, in exact amounts', () => {
    const facts = setupFactLines(choiceFor(listed, true, true, AGREED), want, SETUP).join(' ')
    for (const term of [
      '192 units of "Test H100 hour"',
      'for $384, agreed down from $422.40',
      'free to cancel until',
      'good until',
      'sets up "Zushi Labs"',
      "sets this agent's key to move that reserve once",
      'The $384 is due 7 days after the delivery deadline',
      'comes back unless the seller charges a late cancellation or a no-show',
      'a firm quote the seller',
    ]) {
      expect(facts).toContain(term)
    }
  })

  it("says the key's daily limit and the most a bargain reserves", () => {
    const facts = setupFactLines(choiceFor(listed, true, true), want, SETUP).join(' ')
    expect(facts).toContain('$79.872')
    expect(facts).toContain('move at most $1,000 a day')
    expect(facts).toContain('The agreed price is due 7 days after the delivery deadline')
  })

  it('names no business where the person chooses the name on the setup page', () => {
    const unnamed = { ...SETUP, businessName: null }
    const facts = setupFactLines(choiceFor(listed, true, true), want, unnamed).join(' ')
    expect(facts).toContain('sets up a new business and lets')
  })
})

const COUNTS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight']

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
    expect(nextSentences(relays['a bargain fit'])).toBe('the next four sentences')
    expect(nextSentences(['A.', 'B.', 'C.'])).toBe('the next three sentences')
  })

  it("leaves the count to the answer in the want tool's description, since it differs by path", () => {
    // Everything the model reads about want, its description and its guidance.
    const want: GuidedTool | undefined = MCP_TOOLS.find((t) => t.name === 'want')
    const description = `${want?.description} ${want?.guidance}`
    // One deal, several deals and a bargain differ, so a count in the description would be wrong for
    // one of them. The answer says how many, from `nextSentences`.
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

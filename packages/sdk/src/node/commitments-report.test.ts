import { dollars, type RailState } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { SandboxCommitmentRecord } from '../sandbox/agent.js'
import { cancellationStanding } from '../sandbox/cancellation.js'
import { type OffsetAt, offsetsOf } from '../sandbox/time-words.js'
import { businessNamer } from './business-words.js'
import { type Allowance, type CommitmentsAsked, commitmentsReport } from './commitments-report.js'

/** Tue 22 Dec 2026, 16:00 UTC, which is already Wed 23 Dec, 1:00 am in Tokyo. */
const NOW = BigInt(Date.parse('2026-12-22T16:00:00Z') / 1000)
const at = (iso: string) => BigInt(Date.parse(iso) / 1000)
const TOKYO = offsetsOf('Asia/Tokyo')
const UTC: OffsetAt = () => 0
const DANA = 'sandbox-dana'
const STOP = 'https://testnet.avow.finance/#agent-0xa6e47'
const COVERS = /covers this agent alone/

const OPEN: Allowance = {
  at: 'open',
  until: at('2027-01-01T00:00:00Z'),
  atOnce: 500,
  left: 310,
  dailyLeft: null,
  oneTimeLeft: null,
  period: null,
  asksFirst: false,
}

let made = 0
/** One record as the agent reads it, reserving $190 at a $380 price unless a test says other. */
function record(
  item: string,
  state: RailState | 'unread',
  o: Partial<SandboxCommitmentRecord> & { due?: bigint; freeUntil?: bigint } = {},
): SandboxCommitmentRecord {
  const { due = at('2026-12-26T08:00:00Z'), freeUntil = NOW - 60n, ...rest } = o
  made += 1
  const over = ['released', 'charged', 'resolved', 'none'].includes(state)
  const read = state !== 'unread' && state !== 'none'
  return {
    reference: {
      kind: 'commitment',
      chainId: 42431,
      lock: '0x00000000000000000000000000000000000010c4',
      commitmentId: `0x${made.toString(16).padStart(64, '0')}`,
      side: 'buyer',
      termsHash: `0x${'11'.repeat(32)}`,
    },
    link: `https://sandbox.avow.finance/#verify=${made}`,
    receipt: `https://sandbox.avow.finance/#receipt=${made}`,
    amount: 190,
    supplier: DANA,
    madeAt: NOW - 3600n + BigInt(made),
    state,
    reported: state === 'unread' ? null : state === 'charge_pending' || state === 'paused',
    held: state === 'unread' ? null : over ? 0 : 190,
    acceptBy: read ? NOW + 300n : null,
    bought: { said: `2 units of "${item}"`, name: item, quantity: 2, due, dueIs: 'delivery' },
    price: 380,
    chosen: null,
    current: true,
    releaseDate: read ? due + 86_400n : null,
    cancellation: read
      ? cancellationStanding(
          {
            state: state as RailState,
            hasReport: state === 'charge_pending' || state === 'paused',
            amount: dollars(190),
            freeCancelBy: freeUntil,
            chargeDeadline: due + 3600n,
            releaseDate: due + 86_400n,
            contestWindow: 600n,
            charges: [{ kind: 'noShow', most: dollars(95), earliest: due }],
          },
          NOW,
        )
      : null,
    ...rest,
  }
}

const answer = (records: SandboxCommitmentRecord[], o: Partial<CommitmentsAsked> = {}) => {
  const told = commitmentsReport({
    records,
    unreadable: 0,
    sales: [],
    allowance: OPEN,
    now: NOW,
    offsetAt: TOKYO,
    zoneKnown: true,
    named: businessNamer(new Map([[DANA, 'Dana Compute (test business)']])),
    stop: STOP,
    ...o,
  })
  const s = told.structured as unknown as {
    answers: Record<'committed' | 'dueTomorrow' | 'cancelFree' | 'heldAndLeft', string>
    held: { amount: number | null; complete: boolean }
    commitments: Record<string, unknown>[]
  }
  return { ...told, ...s }
}

describe('what an agent committed its person to', () => {
  it('counts what is open, and tells apart every state the lock can hold', () => {
    const states: (RailState | 'unread')[] = [
      'reserved',
      'accepted',
      'charge_pending',
      'paused',
      'released',
      'charged',
      'resolved',
      'none',
      'unread',
    ]
    const a = answer(states.map((s) => record(s, s)))
    expect(a.answers.committed).toMatch(/^This agent has committed you to 4 bookings still open, /)
    expect(a.answers.committed).toContain(' and 1 more.')
    expect(a.answers.committed).toContain('3 earlier ones have ended.')
    expect(a.answers.committed).toContain(
      "I couldn't read 1 more on the lock just now, so I don't know where it stands.",
    )
    expect(a.answers.committed).toContain('The lock holds nothing for 1 this agent recorded')
    expect(a.commitments.map((c) => [c.state, c.open])).toEqual(
      expect.arrayContaining([
        ['reserved', true],
        ['paused', true],
        ['released', false],
        ['none', false],
        ['unread', null],
      ]),
    )
    // Four hold $190 each. The one that wasn't read is never counted as holding nothing.
    expect(a.held).toEqual({ amount: 760, complete: false, from: 'lock' })
    expect(a.answers.heldAndLeft).toMatch(
      /^Your lock holds at least \$760 for this agent's bookings, and I couldn't read 1 more\./,
    )
    for (const said of [
      "it's reserved, and its seller hasn't accepted yet",
      "it's accepted by its seller",
      "it's charge pending",
      "it's paused",
      "it's released, and its reserve went back",
      "it's charged",
      "it's resolved",
    ]) {
      expect(a.text).toContain(said)
    }
  })

  it("says what's booked in one sentence, with the test business labelled", () => {
    const a = answer([record('H100 hour', 'reserved')])
    expect(a.answers.committed).toBe(
      `This agent has committed you to 1 booking still open, 2 units of "H100 hour" from Dana Compute (test business) for $380, which its seller hasn't accepted yet.`,
    )
    expect(a.text).toMatch(COVERS)
    expect(a.commitments[0]).toMatchObject({ testBusiness: true, supplier: DANA })
  })

  it('counts a booking its seller let lapse as going back, never as open or free to cancel', () => {
    const a = answer([record('Late', 'reserved', { acceptBy: NOW - 1n, freeUntil: NOW + 3600n })])
    expect(a.answers.committed).toBe(
      "Nothing this agent booked is still open. 1 wasn't accepted in time, so what's reserved for it goes back to your business.",
    )
    expect(a.answers.cancelFree).toBe('Nothing this agent booked can still be cancelled for free.')
    expect(a.answers.heldAndLeft).toContain('Your lock holds $190')
  })

  it('answers an empty account plainly', () => {
    const a = answer([])
    expect(a.answers.committed).toBe("This agent hasn't committed you to anything.")
    expect(a.answers.dueTomorrow).toBe(
      'Nothing this agent booked is due tomorrow, Thu 24 Dec (UTC+9).',
    )
    expect(a.answers.cancelFree).toBe('Nothing this agent booked can still be cancelled for free.')
    expect(a.answers.heldAndLeft).toBe(
      "Your lock holds nothing for this agent's bookings. This agent can reserve up to $310 more right now, and hold at most $500 at once.",
    )
    expect(a.text).toMatch(COVERS)
  })
})

describe("what's due tomorrow", () => {
  // Due Thu 24 Dec, 5:00 pm in Tokyo, which is Thursday in UTC too, and Wednesday is UTC's tomorrow.
  const thursday = () => record('Thursday', 'accepted', { due: at('2026-12-24T08:00:00Z') })
  // Due Wed 23 Dec at 20:00 UTC, which is already Thursday in Tokyo.
  const across = () => record('Across', 'accepted', { due: at('2026-12-23T20:00:00Z') })

  it("reads tomorrow as the person's day, not UTC's", () => {
    const tokyo = answer([thursday(), across()])
    expect(tokyo.answers.dueTomorrow).toMatch(
      /^2 bookings are due tomorrow, Thu 24 Dec \(UTC\+9\), /,
    )
    expect(tokyo.answers.dueTomorrow).toContain('due by Thu 24 Dec, 5:00 am (UTC+9)')
    expect(tokyo.commitments.map((c) => (c.bought as { dueInDays: number }).dueInDays)).toEqual([
      1, 1,
    ])
    const utc = answer([thursday(), across()], { offsetAt: UTC, zoneKnown: false })
    expect(utc.answers.dueTomorrow).toMatch(/^1 booking is due tomorrow, Wed 23 Dec \(UTC\), /)
    expect(utc.answers.dueTomorrow).not.toContain('Thursday')
    expect(utc.text).toContain('Call commitments again with timeZone')
    expect(tokyo.text).not.toContain('Call commitments again with timeZone')
  })

  it("reads each moment at its own offset where a zone's summer time ends in between", () => {
    const now = at('2026-10-31T16:00:00Z')
    const a = answer([record('Clock', 'accepted', { due: at('2026-11-01T17:00:00Z') })], {
      now,
      offsetAt: offsetsOf('America/New_York'),
    })
    expect(a.answers.dueTomorrow).toContain('due tomorrow, Sun 1 Nov (UTC-4)')
    expect(a.answers.dueTomorrow).toContain('Sun 1 Nov, 12:00 pm (UTC-5)')
  })

  it('names the next one when nothing is due, and says what it could not tell', () => {
    const a = answer([
      record('Friday', 'accepted'),
      record('Unread', 'unread', { due: at('2026-12-24T03:00:00Z') }),
      record('Old', 'accepted', { bought: null }),
    ])
    expect(a.answers.dueTomorrow).toMatch(/^I know of nothing due tomorrow/)
    expect(a.answers.dueTomorrow).toContain('Next is 2 units of "Friday"')
    expect(a.answers.dueTomorrow).toContain("so I don't know whether it's due then")
    expect(a.answers.dueTomorrow).toContain('holds no delivery time for 1')
  })

  it('leaves out what ended and what a charge was reported on', () => {
    const due = at('2026-12-24T03:00:00Z')
    const a = answer([
      record('A', 'released', { due }),
      record('B', 'charge_pending', { due }),
      // A report Avow hasn't answered leaves the lock's state at accepted.
      record('C', 'accepted', { due, reported: true }),
    ])
    expect(a.text).toContain("it's accepted, with a charge its seller reported")
    expect(a.answers.dueTomorrow).toMatch(/^Nothing this agent booked is due tomorrow/)
  })

  it("counts what the business sold and owes, as the folder's own record", () => {
    const sale = { orderId: '1', item: 'Audit', units: 1, price: dollars(20) }
    const a = answer([], { sales: [{ ...sale, deliverBy: at('2026-12-24T03:00:00Z') }] })
    expect(a.answers.committed).toContain("By this agent's own records your business also sold 1")
    expect(a.answers.dueTomorrow).toContain('1 of its own sales to deliver that day')
    expect(answer([], { sales: null }).answers.committed).toContain("I don't know what you owe")
  })
})

describe('what can still be cancelled free, held and left', () => {
  it("names each with its time in the person's zone, and who cancels", () => {
    const a = answer([
      record('Free', 'accepted', { freeUntil: at('2026-12-22T18:30:00Z') }),
      record('Late', 'accepted'),
    ])
    expect(a.answers.cancelFree).toBe(
      `You can still cancel 1 booking for free, 2 units of "Free" from Dana Compute (test business) until Wed 23 Dec, 3:30 am (UTC+9), and the whole reserve comes back. An agent can't cancel. You do it in Avow's console with your passkey, which offers it today once you've stopped this agent.`,
    )
    // The sentence is said aloud, so the link comes beside it.
    expect(a.text).toContain(`can stop this agent at ${STOP}`)
  })

  it('says it does not know where the lock was not read', () => {
    const a = answer([record('A', 'unread')])
    expect(a.answers.committed).toMatch(/^I can confirm no open booking by this agent\. I couldn't/)
    expect(a.answers.cancelFree).toMatch(/^I know of nothing.*I don't know whether it can be\.$/)
    expect(a.answers.heldAndLeft).toMatch(/^I couldn't read what your lock holds.*I don't know\./)
    expect(a.held).toMatchObject({ amount: null, complete: false })
  })

  it('gives what is left under whichever limit leaves the least', () => {
    const left = (o: object) => answer([], { allowance: { ...OPEN, ...o } }).answers.heldAndLeft
    expect(left({ dailyLeft: 40 })).toContain('$40 more right now, which is all its key can still')
    // A key put on for one booking moves nothing more once it's spent, though the mandate has room.
    expect(left({ oneTimeLeft: 0 })).toContain('can reserve nothing more right now')
    expect(
      left({ period: { limit: 600, periodSeconds: 604_800n, committed: 380 }, asksFirst: true }),
    ).toMatch(/Of the \$600 .* \$220 is left by its own count\. Its limits also send/)
    expect(answer([], { allowance: { at: 'unread' } }).answers.heldAndLeft).toContain(
      "I don't know how much of your budget is left",
    )
    expect(answer([], { allowance: { at: 'stopped' } }).answers.heldAndLeft).toContain(
      'was stopped, so it can reserve nothing more, and what it already committed stays in force',
    )
    expect(
      answer([], { allowance: { at: 'ended', until: NOW - 60n } }).answers.heldAndLeft,
    ).toContain('authority ended at Wed 23 Dec, 12:59 am (UTC+9)')
  })
})

describe('why the agent chose a seller', () => {
  it('repeats the words kept when it ordered, and says so when it kept none', () => {
    const chosen = 'This agent picked the cheapest, as you asked.'
    const a = answer([record('A', 'accepted', { chosen }), record('B', 'accepted')])
    expect(a.text).toContain(chosen)
    expect(a.text).toContain("holds no reason for choosing this seller, so I don't know why")
    expect(a.commitments.map((c) => c.whyThisSeller).sort()).toEqual([chosen, null].sort())
  })
})

it('sends facts JSON can carry, and says nothing the rules leave out', () => {
  const a = answer([record('A', 'accepted'), record('B', 'reserved')], { unreadable: 1 })
  expect(() => JSON.stringify(a.structured)).not.toThrow()
  expect(a.answers.committed).toContain("so I don't know whether there's another commitment")
  expect(a.text).not.toMatch(/—|\bbond\b|\bcoverage\b|\bpremium\b|\bclaim\b|\bguarantee\b/)
})

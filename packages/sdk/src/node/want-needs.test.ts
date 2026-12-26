import { dollars, type Mandate, setupBookingMandateProblem } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { chooseForWant, type Want, type WantChoice } from '../sandbox/want.js'
import {
  AGENT_KEY,
  BRAMBLECOTE,
  budgetMandate,
  demoMandate,
  h100,
  h100Want,
  mandateDeps,
  NOW,
  oneBookingMandate,
  RESERVE,
  TINDERBROOK,
  TOKEN,
  want,
} from '../test/want-mandate.js'
import { unsentLines, wantFacts, wantRefusal } from './want.js'

/**
 * What a person's agent hears when its limits refuse the best fit, in every way they can. Each
 * answer opens with one or two sentences for the person and the way past the refusal, and names
 * every change the booking needs.
 */

const DAY = 86_400n
const PAGE = `https://testnet.avow.finance/#agent-${AGENT_KEY}`
const tinderbrook = [
  { businessId: TINDERBROOK, name: 'Tinderbrook Compute (test business)', offers: [h100] },
]
const refused = "This agent's limits don't allow this booking, so nothing was booked."

type Unsent = Extract<WantChoice, { kind: 'needs_approval' | 'refused' }>

async function asked(o: Parameters<typeof mandateDeps>[0], w: Want = want) {
  const choice = (await chooseForWant(mandateDeps(o).deps, w)) as Unsent
  return { choice, lines: unsentLines(choice, w), facts: wantFacts(choice, null, NOW) }
}

describe('an agent whose person approved one booking, asked for another', () => {
  const opens =
    'You approved one booking, and this would be another, so nothing was booked. To book it, connect a new agent to your business and approve that one with your passkey.'

  it('is tested against the mandate a setup lands for one booking', () => {
    const booking = { reserve: RESERVE } as Parameters<typeof setupBookingMandateProblem>[1]
    expect(setupBookingMandateProblem(oneBookingMandate, booking, TOKEN)).toBeNull()
  })

  it.each([
    ['its reserve still held', RESERVE, h100Want, 'mandate.over_open_reserves_cap'],
    ['its reserve back', 0n, h100Want, 'approval.human_required'],
    ['another seller', RESERVE, want, 'mandate.supplier_not_allowed'],
  ])('says so first and names no limit to raise, with %s', async (_, open, w, code) => {
    const sellers = w === h100Want ? { sellers: tinderbrook } : {}
    const { choice, lines, facts } = await asked(
      { mandate: oneBookingMandate, open, ...sellers },
      w,
    )
    expect(lines[0]).toBe(opens)
    expect(lines[1]).toMatch(
      /^The new agent is one made with npx avow-sandbox init .+, and its connect tool gets the link you approve it on\.$/,
    )
    expect(lines[2]).toMatch(
      /^Its limits have to allow .+ held in reserve and a price of .+, for services from /,
    )
    expect(lines[3]).toContain("Raising this agent's limits can't help")
    expect(lines.join(' ')).not.toMatch(/Raise the most|payment limit|come back/)
    // A first figure comes only after the two sentences and the next step.
    expect(lines.slice(0, 2).join(' ')).not.toContain('$')
    expect(facts).toMatchObject({ status: 'refused', oneBooking: true, blocked: null })
    expect(choice.best.change).toBeNull()
    // The code the check gave is kept as it is, and its own next step, for another agent, isn't said.
    expect(lines.join(' ')).toContain(code)
    expect(wantRefusal(choice)).toBeNull()
  })

  it("says how this agent's host gets another agent", async () => {
    const { choice } = await asked({ mandate: oneBookingMandate, open: RESERVE })
    expect(unsentLines(choice, want, 'one you add as another connection')[1]).toMatch(
      /^The new agent is one you add as another connection, and its connect tool /,
    )
  })
})

describe('an agent whose limits refuse a booking the business can allow', () => {
  it('opens the same way for one change, a used-up weekly budget', async () => {
    const { lines, facts } = await asked(
      { mandate: budgetMandate, open: 0n, committed: dollars(1152), sellers: tinderbrook },
      h100Want,
    )
    expect(lines.slice(0, 4)).toEqual([
      `${refused} Your business can allow it by approving one change with its passkey.`,
      "Raise the most its bookings may cost in any 7 days to $1,551.36, a limit the SDK's check and Avow's API hold it to.",
      'Never split a booking to fit under a limit.',
      'It may also pass later, once enough of what this agent booked is more than 7 days old.',
    ])
    expect(facts).toMatchObject({ request: { kind: 'change' } })
  })

  it('names the most it may hold at once, and says when it frees up by itself', async () => {
    const open = { mandate: demoMandate, open: RESERVE, sellers: tinderbrook }
    expect((await asked(open, h100Want)).lines.slice(1, 4)).toEqual([
      'Raise the most it may hold in reserve at once to $160.',
      'Never split a booking to fit under a limit.',
      'It may also pass later, once enough of what this agent holds comes back.',
    ])
    // A booking larger than the whole limit never passes by waiting, and neither does one with
    // another change to make.
    const small = { ...demoMandate, capPerCommitment: dollars(20), capOpenReserves: dollars(20) }
    for (const mandate of [small, demoMandate]) {
      expect((await asked({ mandate, open: RESERVE })).lines.join(' ')).not.toContain('pass later')
    }
  })

  it('names a seller it may not book with', async () => {
    const { lines } = await asked({ mandate: demoMandate, open: 0n })
    expect(lines.slice(0, 2)).toEqual([
      `${refused} Your business can allow it by approving one change with its passkey.`,
      "Let it book with Bramblecote Data (test business). That names the seller on your business's lock too.",
    ])
  })

  it('names a limit too low, with the one it takes along', async () => {
    const mandate = { ...demoMandate, suppliers: [BRAMBLECOTE] }
    const low = { ...mandate, capPerCommitment: dollars(20), capOpenReserves: dollars(25) }
    expect((await asked({ mandate: low, open: 0n })).lines.slice(0, 3)).toEqual([
      `${refused} Your business can allow it by approving 2 changes together with its passkey.`,
      'Raise the most one booking may reserve to $30.',
      'Raise the most it may hold in reserve at once to $30.',
    ])
  })
})

describe('an agent whose booking needs a change no request carries', () => {
  const low = (m: Partial<Mandate>): Mandate => ({
    ...budgetMandate,
    suppliers: [TINDERBROOK],
    ...m,
  })
  const daily = (amount: bigint) => [{ token: TOKEN.token, amount, period: DAY }]

  it('links the page that makes them, and names every one, whichever refused first', async () => {
    const { choice, lines, facts } = await asked({
      mandate: low({
        paymentLimits: daily(dollars(20)),
        priceCapPerCommitment: dollars(50),
      }),
      committed: dollars(1_180),
      open: 0n,
    })
    expect(lines.slice(0, 8)).toEqual([
      `${refused} Your business can allow it by making 4 changes on this agent's page, with its passkey.`,
      `Open the page: ${PAGE}`,
      "Let it book with Bramblecote Data (test business). That names the seller on your business's lock too.",
      'Raise the most its key may move in a day to $30.',
      "Raise the price limit for one booking to $60, a limit the SDK's check and Avow's API hold it to.",
      "Raise the most its bookings may cost in any 7 days to $1,240, a limit the SDK's check and Avow's API hold it to.",
      'Never split a booking to fit under a limit.',
      "Nothing was asked, since request_change can't carry all of this.",
    ])
    expect(facts).toMatchObject({ status: 'needs_approval', request: null })
    expect(wantRefusal(choice)).toBeNull()
  })

  it('raises the daily limit past what the key moved today', async () => {
    const { lines } = await asked({
      mandate: low({ suppliers: [BRAMBLECOTE], paymentLimits: daily(dollars(20)) }),
      open: 0n,
      dailyLeft: dollars(5),
    })
    expect(lines[2]).toBe('Raise the most its key may move in a day to $45.')
  })

  it('raises the limit over a period to match a price limit it could not hold', async () => {
    const { lines } = await asked({
      mandate: low({
        suppliers: [BRAMBLECOTE],
        priceCapPerCommitment: dollars(20),
        pricePeriodLimit: { amount: dollars(40), period: 7n * DAY },
      }),
      open: 0n,
    })
    expect(lines.slice(2, 4)).toEqual([
      expect.stringMatching(/^Raise the price limit for one booking to \$60, /),
      expect.stringMatching(/^Raise the most its bookings may cost in any 7 days to \$60, /),
    ])
  })

  const soon = { ...budgetMandate, expiry: NOW + 3600n }
  const PAST_KEY =
    "This agent's approval ends before this booking would, and its key can't last longer, so nothing was booked. To book it, connect a new agent to your business and approve that one with your passkey."

  it("takes a new agent past its key's end, with limits for this booking alone", async () => {
    // What this agent held, spent and moved would each raise a limit of its own.
    const { lines, facts } = await asked({
      mandate: { ...soon, capOpenReserves: dollars(400), paymentLimits: daily(dollars(20)) },
      open: dollars(390),
      committed: dollars(1_190),
      dailyLeft: 0n,
    })
    expect(lines[0]).toBe(PAST_KEY)
    expect(lines[1]).toMatch(/^The new agent is one made with npx avow-sandbox init/)
    expect(lines[2]).toMatch(
      /^Its limits have to allow \$30 held in reserve and a price of \$60, for services from Bramblecote Data \(test business\), and last until at least /,
    )
    expect(lines.join(' ')).not.toMatch(/Raise|1,250|420/)
    expect(facts).toMatchObject({ newAgent: true, changes: [{ kind: 'extend_mandate' }] })
  })

  it('moves a shortened end back on the page, up to when its key ends', async () => {
    const { lines, facts } = await asked({ mandate: soon, open: 0n, keyEnds: NOW + 30n * DAY })
    expect(lines.slice(0, 3)).toEqual([
      `${refused} Your business can allow it by making one change on this agent's page, with its passkey.`,
      `Open the page: ${PAGE}`,
      expect.stringMatching(/^Let it run until at least /),
    ])
    expect(lines.join(' ')).not.toContain('new agent')
    expect(facts).not.toHaveProperty('newAgent')
    // A key that ends an hour later is still too short for the booking.
    const short = await asked({ mandate: soon, open: 0n, keyEnds: NOW + 7200n })
    expect(short.lines[0]).toBe(PAST_KEY)
  })

  it('asks for services apart from the changes the page makes', async () => {
    const { lines, facts } = await asked({
      mandate: low({
        suppliers: [BRAMBLECOTE],
        categories: ['compute'],
        priceCapPerCommitment: dollars(50),
      }),
      open: 0n,
    })
    expect(lines.slice(0, 2)).toEqual([
      `${refused} Your business can allow it with its passkey, by making one change on this agent's page and approving one request that adds services.`,
      `Open the page: ${PAGE}`,
    ])
    expect(lines[2]).toMatch(/^Raise the price limit for one booking to \$60, /)
    const ask = lines.find((l) => l.startsWith('Nothing was asked yet. To ask for services, '))
    expect(ask).toContain('"categories":["compute","service"]')
    expect(facts).toMatchObject({
      request: null,
      services: { kind: 'change', categories: ['compute', 'service'] },
    })
  })
})

describe('never splitting a booking', () => {
  const split = 'Never split a booking to fit under a limit.'
  const suppliers = [BRAMBLECOTE]

  it.each([
    ['the most for one', { ...demoMandate, suppliers, capPerCommitment: dollars(20) }],
    ['a price limit', { ...budgetMandate, priceCapPerCommitment: dollars(50) }],
    [
      'a daily limit',
      {
        ...demoMandate,
        suppliers,
        paymentLimits: [{ token: TOKEN.token, amount: dollars(20), period: DAY }],
      },
    ],
  ])('is said for %s', async (_, mandate) => {
    expect((await asked({ mandate, open: 0n })).lines).toContain(split)
  })

  it('is left out where only the seller is new', async () => {
    expect((await asked({ mandate: demoMandate, open: 0n })).lines).not.toContain(split)
  })
})

describe('an agent whose booking no change lets through', () => {
  it('says it can not go ahead now, the changes that are not enough and what stops it', async () => {
    const { choice, lines } = await asked({
      mandate: demoMandate,
      open: 0n,
      dailyLeft: dollars(10),
    })
    expect(lines.slice(0, 3)).toEqual([
      "This booking can't go ahead now, so nothing was booked.",
      'It would need this change.',
      "Let it book with Bramblecote Data (test business). That names the seller on your business's lock too.",
    ])
    expect(lines[3]).toMatch(/^Even then your agent's check would still refuse it with keychain\./)
    // The next step added is for what's left, never for the change that wouldn't be enough.
    expect(wantRefusal(choice)).toBe('keychain.over_daily_limit')
  })

  it("says it didn't finish when Avow can't be read after a change", async () => {
    const { choice, lines } = await asked({ mandate: demoMandate, open: 0n, unreadFrom: 2 })
    expect(lines.slice(0, 4)).toEqual([
      "This booking can't go ahead now, so nothing was booked.",
      'It would need this change.',
      "Let it book with Bramblecote Data (test business). That names the seller on your business's lock too.",
      "Avow couldn't be read after that, so this agent didn't finish checking, and the booking may need more.",
    ])
    expect(lines.join(' ')).not.toMatch(/would still refuse|no request/)
    expect(wantRefusal(choice)).toBe('service.unavailable')
  })
})

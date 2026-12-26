import { dollars, NO_SETUP_CEILINGS } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { changeInputArgs, readChangeInput } from '../node/change-input.js'
import { unsentLines, wantFacts } from '../node/want.js'
import {
  BRAMBLECOTE,
  demoMandate,
  extract,
  h100,
  h100Want,
  mandateDeps,
  NOW,
  TINDERBROOK,
  want,
} from '../test/want-mandate.js'
import { mandateChangeAsk, namedChange } from './requests.js'
import { chooseForWant, WANT_CHANGE_STEPS, type WantDeps } from './want.js'

describe('every change a want needs, in one request', () => {
  it('names the supplier and raises what is held at once, after $76.80 is held under an $80 cap', async () => {
    const { deps, assumed } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.best.candidate.quote.reserve).toBe(dollars(30))
    expect(choice.best.refusal.code).toBe('mandate.supplier_not_allowed')
    // $76.80 held and $30 for this booking is $106.80, rounded up to $110 as a setup rounds.
    expect(choice.lift.changes).toEqual([
      { kind: 'name_supplier', supplier: BRAMBLECOTE },
      { kind: 'raise_limit', limit: 'open_reserves', to: 110 },
    ])
    // No category change, since the mandate already commits to services.
    expect(choice.lift.request).toEqual({
      suppliers: { add: [BRAMBLECOTE], remove: [] },
      capOpenReserves: dollars(110),
      reasons: {
        suppliers:
          "This booking is with Bramblecote Data (test business), which the mandate doesn't name",
        capOpenReserves:
          '$76.80 is already held and this booking holds $30, $106.80 in all, rounded up to $110',
      },
    })
    // The first check, the one under the supplier named, and the one under both, which passes.
    expect(assumed).toHaveLength(3)
    expect(assumed[0]).toBeUndefined()

    // The arguments want gives request_change read back as the same change, and build one
    // request with both changes, which the booking passes once applied.
    const request = choice.lift.request
    if (!request) throw new Error('a request')
    const read = readChangeInput(changeInputArgs(request))
    expect(read).toEqual(request)
    const ask = mandateChangeAsk(demoMandate, namedChange(read, null), {
      now: NOW,
      ceilings: NO_SETUP_CEILINGS,
    })
    if (ask.kind !== 'mandate_change') throw new Error('a mandate change')
    expect(ask.terms).toMatchObject({
      suppliers: { add: [BRAMBLECOTE], remove: [] },
      capOpenReserves: { from: dollars(80), to: dollars(110) },
    })
    expect(ask.terms.categories).toBeUndefined()
    const after = await deps.check({ offer: extract, quantity: 1, builtAt: NOW, assume: ask.terms })
    expect(after.passes).toBe(true)
  })

  it('says every change in plain words with one reason each, and how to ask for both at once', async () => {
    const { deps } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    const text = unsentLines(choice, want).join(' ')
    expect(text).toMatch(
      /^This agent's limits don't allow this booking, so nothing was booked\. Your business can allow it by approving 2 changes together with its passkey\. Let it book with Bramblecote Data \(test business\)\./,
    )
    expect(text).toContain('Raise the most it may hold in reserve at once to $110.')
    // Each reason goes with the arguments, for the page the administrator approves on.
    expect(text).toContain('$76.80 is already held and this booking holds $30')
    expect(text).toContain('call request_change with these arguments')
    expect(text).not.toMatch(/verified|—/)
    expect(wantFacts(choice, null, 0n)).toMatchObject({
      status: 'needs_approval',
      changes: [
        { kind: 'name_supplier', supplier: BRAMBLECOTE },
        { kind: 'raise_limit', limit: 'open_reserves', to: 110 },
      ],
      request: { kind: 'change', add_suppliers: [BRAMBLECOTE], at_once: 110 },
    })
  })

  it('stops at a refusal no change lifts, and asks for nothing', async () => {
    // Naming the supplier would leave the key's daily limit refusing, which no request lifts.
    const { deps, assumed } = mandateDeps({
      mandate: demoMandate,
      open: 0n,
      dailyLeft: dollars(10),
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked).toMatchObject({
      changes: [{ kind: 'name_supplier', supplier: BRAMBLECOTE }],
      stop: { kind: 'refusal', refusal: { code: 'keychain.over_daily_limit' } },
    })
    expect(assumed).toHaveLength(2)
    const text = unsentLines(choice, want).join(' ')
    expect(text).toMatch(/would still refuse it with keychain\.over_daily_limit/)
    expect(text).not.toMatch(/call request_change/)
  })

  it('stops at a change past the setup ceilings, and proposes nothing above them', async () => {
    const { deps } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      ceilings: { ...NO_SETUP_CEILINGS, capOpenReserves: dollars(100) },
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked?.stop).toMatchObject({
      kind: 'over_ceiling',
      detail: expect.stringContaining('$100'),
    })
  })

  it('holds a limit at the ceiling when only the rounding would pass it', async () => {
    const { deps } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      ceilings: { ...NO_SETUP_CEILINGS, capOpenReserves: dollars(108) },
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.request?.capOpenReserves).toBe(dollars(108))
    expect(choice.lift.request?.reasons.capOpenReserves).toMatch(
      /rounded up to the \$108 setup ceiling$/,
    )
  })

  it('raises what is held at once beside the most for one commitment, since one cannot pass the other', async () => {
    const { deps } = mandateDeps({
      mandate: {
        ...demoMandate,
        suppliers: [BRAMBLECOTE],
        capPerCommitment: dollars(20),
        capOpenReserves: dollars(25),
      },
      open: 0n,
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.changes).toEqual([
      { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
      { kind: 'raise_limit', limit: 'open_reserves', to: 30 },
    ])
  })

  it('names each limit once, at the figure the request holds, when a later step raises it again', async () => {
    // Raising the most for one commitment to $30 raises what is held at once to $30, and $15 is
    // already held, so the next check raises what is held at once to $45.
    const { deps } = mandateDeps({
      mandate: {
        ...demoMandate,
        suppliers: [BRAMBLECOTE],
        capPerCommitment: dollars(20),
        capOpenReserves: dollars(25),
      },
      open: dollars(15),
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error('it needs approval')
    expect(choice.lift.changes).toEqual([
      { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
      { kind: 'raise_limit', limit: 'open_reserves', to: 45 },
    ])
    expect(choice.lift.request).toMatchObject({
      capPerCommitment: dollars(30),
      capOpenReserves: dollars(45),
    })
    const text = unsentLines(choice, want).join(' ')
    expect(text).toContain('approving 2 changes together')
    expect(wantFacts(choice, null, 0n)).toMatchObject({
      changes: [
        { kind: 'raise_limit', limit: 'per_commitment', to: 30 },
        { kind: 'raise_limit', limit: 'open_reserves', to: 45 },
      ],
    })
  })

  it(`looks for at most ${WANT_CHANGE_STEPS} changes`, async () => {
    // A check that keeps refusing for the same liftable reason never ends the loop by itself.
    const { deps } = mandateDeps({ mandate: demoMandate, open: 76_800_000n })
    const stuck: WantDeps = {
      ...deps,
      check: async ({ assume: _ignored, ...o }) => {
        const checked = await deps.check(o)
        return checked.passes ? checked : { ...checked, code: 'mandate.over_open_reserves_cap' }
      },
    }
    const choice = await chooseForWant(stuck, want)
    if (choice.kind !== 'refused') throw new Error(`it is refused, not ${choice.kind}`)
    expect(choice.blocked?.stop).toEqual({ kind: 'steps' })
  })
})

describe('the changes for a fit the agent bargains for', () => {
  it('sizes the raise for the most the agent agrees within the budget, never for its opening', async () => {
    const { deps, prices } = mandateDeps({
      mandate: demoMandate,
      open: 76_800_000n,
      sellers: [
        { businessId: TINDERBROOK, name: 'Tinderbrook Compute (test business)', offers: [h100] },
      ],
    })
    const choice = await chooseForWant(deps, h100Want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.best.candidate.bargain).toBe(true)
    // The opening is at most $1.66 a unit, $318.72 for 192, which reserves $63.744. A raise sized for
    // it would be $76.80 + $63.744 = $140.544, rounded up to $150, under the $153.60 an agreed $384
    // needs.
    expect(choice.best.refusal.amounts?.needed).toBeLessThanOrEqual(63_744_000n)
    // The most within $400 is $2.08 a unit, $399.36, which reserves $79.872. With $76.80 held
    // that's $156.672, rounded up to $160.
    expect(choice.lift.changes).toEqual([{ kind: 'raise_limit', limit: 'open_reserves', to: 160 }])
    expect(choice.lift.request).toEqual({
      capOpenReserves: dollars(160),
      reasons: {
        capOpenReserves:
          '$76.80 is already held and this booking holds at most $79.872, $156.672 in all, rounded up to $160',
      },
    })
    // An agreed $384 reserves $76.80, and $76.80 already held makes $153.60, which the raise covers.
    expect(choice.lift.request?.capOpenReserves).toBeGreaterThanOrEqual(2n * 76_800_000n)
    // The opening first, then the budget's price, alone and under the change.
    expect(prices.slice(1)).toEqual([2_080_000n, 2_080_000n])
    expect(prices[0]).toBeLessThanOrEqual(1_660_000n)
  })
})

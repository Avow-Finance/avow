import { dollars, type Mandate } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import {
  BRAMBLECOTE,
  budgetMandate,
  demoMandate,
  extract,
  mandateDeps,
  oneBookingMandate,
  TINDERBROOK,
  want,
} from '../test/want-mandate.js'
import { chooseForWant } from './want.js'

/** Books by itself while a booking reserves at most `amount`, and asks a person above it. */
const asksAbove = (amount: bigint, change: Partial<Mandate> = {}): Mandate => ({
  ...budgetMandate,
  approvalRule: { kind: 'above', amount },
  ...change,
})

const seller = (businessId: string, name: string, change: Partial<typeof extract> = {}) => ({
  businessId,
  name: `${name} (test business)`,
  offers: [{ ...extract, supplier: businessId, ...change }],
})

describe('a want whose booking a person decides', () => {
  it('goes on to the fit every limit passes, saying a person decides it', async () => {
    const { deps } = mandateDeps({ mandate: asksAbove(dollars(20)), open: 0n })
    const choice = await chooseForWant(deps, want)
    expect(choice).toMatchObject({ kind: 'book', needsAdministrator: true, passedOver: [] })
  })

  it('books by itself when a fit needs nobody, even one that costs more', async () => {
    // The cheaper seller's no-show charge takes a $30 reserve, and the dearer one's takes $7.
    const { deps } = mandateDeps({
      mandate: asksAbove(dollars(20)),
      open: 0n,
      sellers: [
        seller(BRAMBLECOTE, 'Bramblecote Data'),
        seller(TINDERBROOK, 'Tinderbrook Compute', {
          unitPrice: dollars(70),
          rules: { ...extract.rules, lateCancellationBps: 1_000, noShowBps: 1_000 },
        }),
      ],
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.needsAdministrator).toBeUndefined()
    expect(choice.candidate.version.supplier).toBe(TINDERBROOK)
    expect(choice.passedOver.map((p) => p.refusal.code)).toEqual(['approval.human_required'])
  })

  it('never asks past a limit, which only a change to the mandate lifts', async () => {
    const { deps } = mandateDeps({
      mandate: asksAbove(dollars(10), { capPerCommitment: dollars(20) }),
      open: 0n,
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.best.refusal.code).toBe('mandate.over_commitment_cap')
  })

  it('names a new seller as the one change, though a person then decides the booking too', async () => {
    const { deps } = mandateDeps({
      mandate: asksAbove(dollars(20), { suppliers: [TINDERBROOK] }),
      open: 0n,
    })
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'needs_approval') throw new Error(`it needs approval, not ${choice.kind}`)
    expect(choice.lift.changes).toEqual([{ kind: 'name_supplier', supplier: BRAMBLECOTE }])
  })

  it('asks for nothing more with a key set up for the one booking its person approved', async () => {
    const { deps } = mandateDeps({
      mandate: {
        ...oneBookingMandate,
        suppliers: [BRAMBLECOTE],
      },
      open: 0n,
    })
    const choice = await chooseForWant(deps, want)
    expect(choice).toMatchObject({ kind: 'refused', oneBooking: true })
  })

  it('asks when the mandate hands every booking to a person', async () => {
    const { deps } = mandateDeps({
      mandate: {
        ...demoMandate,
        suppliers: [BRAMBLECOTE],
        approvalRule: { kind: 'always' },
      },
      open: 0n,
    })
    expect(await chooseForWant(deps, want)).toMatchObject({
      kind: 'book',
      needsAdministrator: true,
    })
  })
})

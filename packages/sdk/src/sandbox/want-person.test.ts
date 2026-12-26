import { dollars, type Mandate } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { passedOverWords } from '../node/want.js'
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
import { passedPrice, wantChosenWords } from './choice-words.js'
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

  /** The $60 fit takes a $30 reserve, which a person decides, and the $70 one takes $7. */
  const cheaperNeedsYes = {
    mandate: asksAbove(dollars(20)),
    open: 0n,
    sellers: [
      seller(BRAMBLECOTE, 'Bramblecote Data'),
      seller(TINDERBROOK, 'Tinderbrook Compute', {
        unitPrice: dollars(70),
        rules: {
          ...extract.rules,
          leadTime: extract.rules.leadTime / 2n,
          lateCancellationBps: 1_000,
          noShowBps: 1_000,
        },
      }),
    ],
  }

  it('asks about the cheapest when the person said cheapest, and never books a dearer one', async () => {
    const { deps } = mandateDeps(cheaperNeedsYes)
    const choice = await chooseForWant(deps, { ...want, pick: 'cheapest' })
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.needsAdministrator).toBe(true)
    expect(choice.candidate.version.supplier).toBe(BRAMBLECOTE)
    expect(choice.picked?.behind.map((c) => c.version.supplier)).toEqual([TINDERBROOK])
    expect(choice.passedOver).toEqual([])
  })

  it('books by itself when the one their words pick needs nobody', async () => {
    const { deps } = mandateDeps(cheaperNeedsYes)
    const choice = await chooseForWant(deps, { ...want, pick: 'soonest' })
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.needsAdministrator).toBeUndefined()
    expect(choice.candidate.version.supplier).toBe(TINDERBROOK)
    // The cheaper one is named once, as a fit the pick ranked behind.
    expect(choice.picked?.behind.map((c) => c.version.supplier)).toEqual([BRAMBLECOTE])
    expect(choice.passedOver).toEqual([])
  })

  it('says what it passed over and its price when the person said nothing of how to pick', async () => {
    const { deps } = mandateDeps(cheaperNeedsYes)
    const choice = await chooseForWant(deps, want)
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.candidate.version.supplier).toBe(TINDERBROOK)
    const said = passedOverWords(choice.passedOver).join(' ')
    expect(said).toBe(
      `This agent passed over Bramblecote Data (test business) (${BRAMBLECOTE}) at $60, which only your person can approve.`,
    )
    // The reason kept for the receipt says so too, and claims no limit refused it.
    expect(wantChosenWords(choice, want)).toBe(
      'This agent took the best offer it may book by itself, by lowest total price and then earliest delivery. It passed over "Bramblecote Data" (test business) at $60, which only you can approve.',
    )
  })

  it('asks nobody under a weekly budget with no way to pick set, when another fit needs nobody', async () => {
    const { deps } = mandateDeps(cheaperNeedsYes)
    const choice = await chooseForWant({ ...deps, beganAsBudget: async () => true }, want)
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.needsAdministrator).toBeUndefined()
    expect(choice.candidate.version.supplier).toBe(TINDERBROOK)
    expect(choice.passedOver.map((p) => p.candidate.version.supplier)).toEqual([BRAMBLECOTE])
  })

  it('asks under a weekly budget once their kept way to pick chooses the one they decide', async () => {
    const { deps } = mandateDeps(cheaperNeedsYes)
    const kept = {
      ...deps,
      beganAsBudget: async () => true,
      preference: async () => 'cheapest' as const,
    }
    expect(await chooseForWant(kept, want)).toMatchObject({
      kind: 'book',
      needsAdministrator: true,
      picked: { by: 'preference' },
    })
  })

  /** Two fits at $60, the first by the usual ranking needing a yes and the second needing nobody. */
  const evenOnPrice = (sooner: boolean) => ({
    mandate: asksAbove(dollars(20)),
    open: 0n,
    sellers: [
      seller(BRAMBLECOTE, 'Bramblecote Data', {
        rules: {
          ...extract.rules,
          leadTime: sooner ? extract.rules.leadTime / 2n : extract.rules.leadTime,
        },
      }),
      seller(TINDERBROOK, 'Tinderbrook Compute', {
        rules: { ...extract.rules, lateCancellationBps: 1_000, noShowBps: 1_000 },
      }),
    ],
  })

  it.each(['cheapest', 'soonest'] as const)(
    'takes the one that needs nobody for the %s when both cost and deliver the same',
    async (pick) => {
      // Whichever way the offers' ids fall, the seller that needs a yes never wins a tie.
      for (const flip of [false, true]) {
        const even = evenOnPrice(false)
        const { deps } = mandateDeps({
          ...even,
          sellers: flip
            ? [
                seller(TINDERBROOK, 'Tinderbrook Compute'),
                seller(BRAMBLECOTE, 'Bramblecote Data', {
                  rules: { ...extract.rules, lateCancellationBps: 1_000, noShowBps: 1_000 },
                }),
              ]
            : even.sellers,
        })
        const choice = await chooseForWant(deps, { ...want, pick })
        if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
        expect(choice.needsAdministrator).toBeUndefined()
      }
    },
  )

  it('still asks about the cheapest that arrives sooner at the same price', async () => {
    const { deps } = mandateDeps(evenOnPrice(true))
    const choice = await chooseForWant(deps, { ...want, pick: 'cheapest' })
    if (choice.kind !== 'book') throw new Error(`it books, not ${choice.kind}`)
    expect(choice.needsAdministrator).toBe(true)
    expect(choice.candidate.version.supplier).toBe(BRAMBLECOTE)
  })

  it('says a fit it would have bargained for by its listed price', () => {
    const c = { quote: { total: dollars(110) }, bargain: true } as Parameters<typeof passedPrice>[0]
    expect(passedPrice(c)).toBe('listed at $110')
    expect(passedPrice({ quote: c.quote })).toBe('at $110')
  })

  it('asks about the seller the person named, though another needs nobody', async () => {
    const named = {
      ...want,
      seller: 'Bramblecote Data',
      words: `${want.quantity} units from Bramblecote Data`,
    }
    const free = seller(TINDERBROOK, 'Tinderbrook Compute', {
      unitPrice: dollars(70),
      rules: { ...extract.rules, lateCancellationBps: 1_000, noShowBps: 1_000 },
    })
    const asks = { mandate: asksAbove(dollars(20)), open: 0n }
    const booked = mandateDeps({
      ...asks,
      sellers: [seller(BRAMBLECOTE, 'Bramblecote Data'), free],
    })
    expect(await chooseForWant(booked.deps, named)).toMatchObject({
      kind: 'book',
      needsAdministrator: true,
      candidate: { version: { supplier: BRAMBLECOTE } },
      passedOver: [],
    })
    // The same under a weekly budget, where a fit that needs nobody otherwise goes first.
    const weekly = { ...booked.deps, beganAsBudget: async () => true }
    expect(await chooseForWant(weekly, named)).toMatchObject({
      needsAdministrator: true,
      candidate: { version: { supplier: BRAMBLECOTE } },
    })
    // The same holds when the seller lists over the budget and is bargained with.
    const over = mandateDeps({
      ...asks,
      sellers: [
        seller(BRAMBLECOTE, 'Bramblecote Data', {
          unitPrice: want.maxTotal * 2n,
          negotiation: { open: ['unitPrice'], leadTime: null },
        }),
        free,
      ],
    })
    expect(await chooseForWant(over.deps, named)).toMatchObject({
      kind: 'bargain',
      needsAdministrator: true,
      candidate: { version: { supplier: BRAMBLECOTE } },
    })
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

import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { ANSWER_FLAGS, readAnswers } from './answers.js'

const NOW = 1_900_000_000n
const ITEM = 'test fine-tuning'
const ALL = {
  '--sells': 'item',
  '--lowest-price': '40',
  '--most-outstanding': '200',
  '--horizon-hours': '2',
  '--ends': '2030-12-31',
  '--buyers': 'any',
  '--decides': 'agent',
}
const args = (o: Record<string, string>) => Object.entries(o).flat()

describe("a person's answers for the seller's mandate", () => {
  it('reads every answer and fills in none of its own', () => {
    const read = readAnswers(args(ALL), NOW, ITEM)
    expect(read).toEqual({
      ok: true,
      answers: {
        item: ITEM,
        minUnitPrice: dollars(40),
        maxOutstanding: dollars(200),
        maxDeliveryHorizon: 7200n,
        expiry: BigInt(Date.UTC(2030, 11, 31) / 1000) + 86_399n,
        buyers: [],
        approvalRule: { kind: 'never' },
        negotiable: [],
      },
    })
  })

  it('names every missing answer and asks for nothing', () => {
    expect(readAnswers([], NOW, ITEM)).toEqual({ ok: false, missing: Object.keys(ANSWER_FLAGS) })
    const { '--lowest-price': _, ...rest } = ALL
    expect(readAnswers(args(rest), NOW, ITEM)).toEqual({ ok: false, missing: ['--lowest-price'] })
  })

  it("refuses a person deciding each sale, since no person can approve a job's sale yet", () => {
    const read = readAnswers(args({ ...ALL, '--decides': 'person' }), NOW, ITEM)
    expect(read.ok === false && 'error' in read && read.error).toMatch(/No person can approve/)
  })

  it('refuses answers that do not read', () => {
    for (const [flag, value] of [
      ['--sells', 'all'],
      ['--lowest-price', '4.5'],
      ['--ends', '2030-02-30'],
      ['--ends', '2000-01-01'],
      ['--horizon-hours', '0'],
      ['--buyers', ','],
    ] as const) {
      const read = readAnswers(args({ ...ALL, [flag]: value }), NOW, ITEM)
      expect(read.ok, `${flag} ${value}`).toBe(false)
    }
    expect(readAnswers(['--price', '40'], NOW, ITEM)).toEqual({
      ok: false,
      error: "mandate doesn't take --price",
    })
  })

  it('names the buyers a person lists', () => {
    const read = readAnswers(args({ ...ALL, '--buyers': 'b-one, b-two' }), NOW, ITEM)
    expect(read.ok && read.answers.buyers).toEqual(['b-one', 'b-two'])
  })
})

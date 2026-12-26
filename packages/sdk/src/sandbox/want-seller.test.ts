import { describe, expect, it } from 'vitest'
import {
  type SeenSeller,
  sellerNamed,
  sellerSaidIn,
  sellerWordsProblem,
  settledSentence,
} from './want-seller.js'

const seller = (businessId: string, name: string, testBusiness = false): SeenSeller => ({
  businessId,
  name,
  testBusiness,
  offers: [],
})
const practice = seller('sandbox-01', 'Practice GPU Co')
const other = seller('sandbox-02', 'Harbour Compute')
const tinderbrook = seller('sandbox-03', 'Tinderbrook Compute (test business)', true)

/** The seller settled on, the ones a question would list, or none. */
const found = (said: string, ...sellers: SeenSeller[]) => {
  const n = sellerNamed(said, sellers, null)
  if (n.kind === 'one') return n.seller.businessId
  return n.kind === 'none' ? 'none' : n.couldBe.map((s) => s.businessId)
}

describe('the seller a person named', () => {
  it('is the one with that name, but for case, spacing, commas, full stops and apostrophes', () => {
    for (const said of [
      'Practice GPU Co',
      'practice gpu co',
      'Practice  GPU Co.',
      ' PRACTICE GPU CO ',
    ]) {
      expect(found(said, practice, other), said).toBe('sandbox-01')
    }
  })

  it('is asked about when two sellers share the name', () => {
    const twin = seller('sandbox-09', 'practice GPU co.')
    expect(found('Practice GPU Co', practice, twin, other)).toEqual(['sandbox-01', 'sandbox-09'])
  })

  it.each([
    ['a Cyrillic letter', 'Practiсe GPU Co'],
    ['fullwidth letters', 'Ｐractice GPU Co'],
    ['an accent', 'Practicé GPU Co'],
    ['a digit for a letter', 'Pract1ce GPU Co'],
    ['a hyphen', 'Practice-GPU Co'],
    ['no spaces', 'PracticeGPU Co'],
    ['a letter changed', 'Practise GPU Co'],
    ['two letters swapped', 'Pratcice GPU Co'],
    ['another kind of company', 'Practice GPU Ltd'],
    ['a word added', 'Practice GPU Co Official'],
    ['a mark that hides, as Avow shows it', 'Practice GPU Co [U+200B]'],
  ])('is asked about when another seller imitates it with %s', (_, name) => {
    const imitator = seller('sandbox-09', name)
    expect(found('Practice GPU Co', practice, imitator)).toEqual(['sandbox-01', 'sandbox-09'])
    // Alone, the imitator is never taken for the seller the person named.
    expect(found('Practice GPU Co', imitator, other)).toEqual(['sandbox-09'])
  })

  it('is never guessed from part of a name, or from a name that says less', () => {
    expect(found('Practice GPU', practice, other)).toEqual(['sandbox-01'])
    expect(found('Practice', practice, other)).toEqual(['sandbox-01'])
    expect(found('Practice GPU Co Japan', practice, other)).toEqual(['sandbox-01'])
  })

  it('is settled by an exact name beside one that only says less', () => {
    expect(found('Practice GPU Co', practice, seller('sandbox-09', 'Practice'))).toBe('sandbox-01')
  })

  it('is settled by a business ID, whatever name another business takes', () => {
    const twin = seller('sandbox-09', 'Practice GPU Co')
    const posing = seller('sandbox-10', 'sandbox-09')
    expect(found('sandbox-09', practice, posing, twin)).toBe('sandbox-09')
  })

  it('takes a test business without its label, and never another business that wears one', () => {
    expect(found('Tinderbrook Compute', tinderbrook, other)).toBe('sandbox-03')
    expect(found('Tinderbrook Compute (test business)', tinderbrook, other)).toBe('sandbox-03')
    const posing = seller('sandbox-09', 'Tinderbrook Compute (test business)')
    expect(found('Tinderbrook Compute', tinderbrook, posing)).toEqual(['sandbox-03', 'sandbox-09'])
  })

  it('reads names in other scripts', () => {
    const sakura = seller('sandbox-20', '株式会社さくら計算')
    expect(found('株式会社さくら計算', sakura, practice)).toBe('sandbox-20')
    expect(found('さくら計算', sakura, practice)).toEqual(['sandbox-20'])
  })

  it('is nobody when no name comes close, and an ending such as Co matches nothing alone', () => {
    expect(found('Northwind', practice, other, tinderbrook)).toBe('none')
    expect(found('Co', practice, other)).toBe('none')
    expect(found('...', practice, other)).toBe('none')
  })
})

describe("a name the agent's rules settle", () => {
  const twin = seller('sandbox-09', 'practice gpu co')
  const lookalike = seller('sandbox-10', 'Practiсe GPU Co')
  const all = [lookalike, twin, practice, other]
  const named = (...rules: string[]) => sellerNamed('Practice GPU Co', all, rules)

  it('is the one of them the rules name, however many copies they do not', () => {
    expect(named('sandbox-01', 'sandbox-02')).toEqual({ kind: 'one', seller: practice, copies: 2 })
  })

  it('is asked about when the rules name none of them, or more than one', () => {
    for (const rules of [
      ['sandbox-02'],
      ['sandbox-01', 'sandbox-09'],
      ['sandbox-01', 'sandbox-10'],
    ]) {
      expect(named(...rules).kind, rules.join()).toBe('unclear')
    }
  })

  it('never takes a seller whose name only comes close, even one the rules name', () => {
    expect(named('sandbox-10').kind).toBe('unclear')
    expect(sellerNamed('Practice GPU Co', [lookalike, other], ['sandbox-10']).kind).toBe('unclear')
  })

  it('says which business it took by its name and part of its ID', () => {
    const businessId = `sandbox-${'7a'.repeat(18)}b3c4`
    const settled = { businessId, name: 'Practice GPU Co', testBusiness: false }
    expect(settledSentence({ ...settled, copies: 1 })).toBe(
      'The seller is "Practice GPU Co", business ID sandbox-7a7a7a…b3c4, which your rules name. 1 other business goes by that name or one like it, and your rules don\'t name it.',
    )
    expect(settledSentence({ ...settled, copies: 2 })).toContain(
      '2 other businesses go by that name or one like it, and your rules name none of them.',
    )
  })
})

describe("a seller held to the person's words", () => {
  it('reads who a request says it buys from', () => {
    for (const [words, said] of [
      ['8 H100s for 24 hours from Practice GPU Co', 'Practice GPU Co'],
      ['8 H100s from practice gpu co tomorrow under $350', 'practice gpu co'],
      ['from Tinderbrook, 8 H100s for 24 hours', 'Tinderbrook'],
      ['192 H100 hours from sandbox-01 by Friday', 'sandbox-01'],
    ]) {
      expect(sellerSaidIn(words as string), words).toBe(said)
    }
  })

  it('reads no seller where from says a time, a place to a place or anyone at all', () => {
    for (const words of [
      '8 H100s for 24 hours from tomorrow',
      '8 H100s from Monday for a day',
      '8 H100s from 9am',
      '8 H100s for 24 hours from anyone',
      '8 H100s from the cheapest seller',
      "8 H100s from Avow's test sellers",
      'translate 12 pages from English to Japanese',
      '8 H100s for 24 hours by Friday, no more than $400',
    ]) {
      expect(sellerSaidIn(words), words).toBeNull()
    }
  })

  it('refuses a seller the words never say, and words that say one the want leaves out', () => {
    const words = '8 H100s for 24 hours from Practice GPU Co'
    const code = (want: Parameters<typeof sellerWordsProblem>[0]) =>
      sellerWordsProblem(want)?.code ?? null
    expect(code({ seller: 'Practice GPU Co', words })).toBeNull()
    expect(code({ seller: 'Harbour Compute', words })).toBe('want.seller_unsaid')
    expect(code({ words })).toBe('want.seller_unsaid')
    expect(code({ seller: 'Harbour Compute', words: '8 H100s for 24 hours' })).toBe(
      'want.seller_unsaid',
    )
    // From code with no words there's nothing to hold it to.
    expect(code({ seller: 'Harbour Compute' })).toBeNull()
  })
})

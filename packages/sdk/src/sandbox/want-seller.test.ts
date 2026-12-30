import { describe, expect, it } from 'vitest'
import { WantWordsRefused } from './want-quantity.js'
import {
  alsoNamed,
  alsoNamedSentence,
  type SeenSeller,
  seenSellerProblem,
  sellerNamed,
  sellerSaidIn,
  sellerWordsProblem,
  settledSentence,
  settleSeller,
  wordsMeaning,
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

describe('a short name', () => {
  const refusal = (said: string, sellers: SeenSeller[], rules: string[] | null, unseen = false) => {
    try {
      const cut = unseen ? ({ kind: 'cut' } as const) : null
      return { settled: settleSeller(said, sellers, rules, cut).seller.businessId }
    } catch (error) {
      if (!(error instanceof WantWordsRefused)) throw error
      return { code: error.problem.code, meant: error.problem.meant?.businessId ?? null }
    }
  }
  const asks = (meant: string | null) => ({ code: 'want.seller_unclear', meant })

  it('never settles a seller, and has one question where it fits the one the rules name', () => {
    const seen = [tinderbrook, other]
    for (const said of ['Tinderbrook', ' tinderbrook ', 'Tinderbrook (test business)']) {
      expect(refusal(said, seen, ['sandbox-03']), said).toEqual(asks('sandbox-03'))
    }
    // Outside the rules, under rules that name nobody, with none read or a list cut short.
    expect(refusal('Tinderbrook', seen, ['sandbox-02'])).toEqual(asks(null))
    expect(refusal('Tinderbrook', seen, [])).toEqual(asks(null))
    expect(refusal('Tinderbrook', seen, null)).toEqual(asks(null))
    expect(refusal('Tinderbrook', seen, ['sandbox-03'], true)).toEqual(asks(null))
    // Part of a name that isn't its start, or a letter out.
    for (const said of ['Compute', 'Tinderbr0ok Compute', 'Tinderbrook Compute Japan']) {
      expect(refusal(said, seen, ['sandbox-03']), said).not.toMatchObject({ meant: 'sandbox-03' })
      expect(refusal(said, seen, ['sandbox-03']), said).not.toHaveProperty('settled')
    }
  })

  it('is written as the business ID in the words of the call to make on a yes', () => {
    const meant = { businessId: 'sandbox-03', name: 'x', testBusiness: true, said: 'Tinderbrook' }
    const said = (words: string) => wordsMeaning({ what: 'H100 hour', words }, meant)
    expect(said('8 H100s from tinderbrook by Friday')).toBe('8 H100s from sandbox-03 by Friday')
    expect(said("8 of Tinderbrook's H100s")).toBe("8 of sandbox-03's H100s")
    expect(said('8 H100s from Tinderbrooks')).toBeNull()
    expect(said('8 H100s')).toBeNull()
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
      'The seller is the sandbox business "Practice GPU Co", which no check has verified, business ID sandbox-7a7a7a…b3c4, which your rules name. 1 other business goes by that name or one like it, and your rules don\'t name it.',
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
      // Each of these passed with no seller given before.
      ['8 H100s from the Practice GPU Co', 'Practice GPU Co'],
      ['8 H100s from: Practice GPU Co', 'Practice GPU Co'],
      ['8 H100s from Sun Compute', 'Sun Compute'],
      ['8 H100s from 1st Choice GPU', '1st Choice GPU'],
      ['8 H100s from Test GPU Co', 'Test GPU Co'],
      ['8 H100s from One Compute under $350', 'One Compute'],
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
      '8 H100s from Sun 9am',
      '8 H100s from 9am Monday Tokyo time',
      '8 H100s from Monday morning',
      '8 H100s from the cheapest GPU provider',
      '8 H100s from any GPU seller',
      'a summary from the archive',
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

  it('refuses part of the name the words say, from either end', () => {
    const code = (seller: string, words: string) => sellerWordsProblem({ seller, words })?.code
    for (const part of ['GPU Co', 'GPU', 'Practice', 'Practice GPU']) {
      expect(code(part, '8 H100s from Practice GPU Co under $350'), part).toBe('want.seller_unsaid')
    }
    for (const words of [
      '8 H100s from the Practice GPU Co',
      '8 H100s from Practice GPU Co Friday',
      '8 H100s from Practice GPU Co, under $350',
      'a transcript from Zoom from Practice GPU Co',
    ]) {
      expect(code('Practice GPU Co', words), words).toBeUndefined()
    }
  })
})

describe('a seller the words name, told once the sellers were seen', () => {
  const what = 'H100 hour'
  const short = seller('sandbox-05', 'GPU Co')
  const seen = [practice, other, short, tinderbrook]
  /** What the backstop refuses a want with these words for, or null. */
  const problem = (words: string, rules: string[] | null = null, named?: string) => {
    const want = { what, words, ...(named === undefined ? {} : { seller: named }) }
    return (sellerWordsProblem(want) ?? seenSellerProblem(want, seen, rules))?.code ?? null
  }

  it('refuses a want that leaves out one the rules name, however the words say it', () => {
    for (const words of [
      '8 H100s with Practice GPU Co',
      'ask Practice GPU Co for 8 H100s',
      "Practice GPU Co's H100s, 8 for 24 hours",
      '8 H100s for 24 hours, practice gpu co please',
      '8 H100s from my usual, Practice GPU Co',
    ]) {
      expect(problem(words, ['sandbox-01']), words).toBe('want.seller_unsaid')
      expect(problem(words, ['sandbox-02']), words).toBeNull()
    }
    expect(problem('8 H100s for 24 hours under $350', ['sandbox-01'])).toBeNull()
  })

  it.each(['Most', 'Least', 'Delivery', 'Free Cancellation', 'Under', 'Any Region', 'Your'])(
    "isn't stopped by a seller called %s, ticked or not, and says nothing of it",
    (name) => {
      const named = seller('sandbox-09', name)
      const words =
        '8 H100s for 24 hours in any region for at most $350, at least by noon, with delivery tomorrow, free cancellation, under your limits'
      for (const rules of [['sandbox-02'], ['sandbox-09']]) {
        expect(seenSellerProblem({ what, words }, [named, other], rules)).toBeNull()
      }
      expect(alsoNamed({ what, words }, [named, other], ['sandbox-02'], null)).toBeNull()
      // It's still bought from when the person names it and the want says so.
      expect(problem(`8 H100s from ${name}`, null, name)).toBeNull()
    },
  )

  it("isn't stopped by a stranger named after the rest of a request that names a seller", () => {
    const words = '8 H100s from Practice GPU Co for 24 hours under $350'
    for (const name of [
      'Practice GPU Co for 24',
      'from Practice GPU Co',
      'H100s from Practice GPU Co',
    ]) {
      const stranger = seller('sandbox-09', name)
      const want = { what, words, seller: 'Practice GPU Co' }
      expect(seenSellerProblem(want, [practice, stranger], null), name).toBeNull()
    }
  })

  it('refuses part of a longer listed name, whatever word comes before it', () => {
    for (const before of ['from', 'with', 'ask', 'by', 'use', 'on']) {
      const words = `8 H100s ${before} Practice GPU Co under $350`
      expect(problem(words, null, 'GPU Co'), before).toBe('want.seller_unsaid')
      expect(problem(words.toLowerCase(), null, 'gpu co'), before).toBe('want.seller_unsaid')
      expect(problem(words, null, 'Practice GPU Co'), before).toBeNull()
    }
  })

  it.each([
    ['Practice GPU Co as', '8 H100s from Practice GPU Co as soon as possible'],
    ['Practice GPU Co starting', '8 H100s from Practice GPU Co starting tomorrow'],
    ['Practice GPU Co only', '8 H100s from Practice GPU Co only'],
    ['Practice GPU Co for training', '8 H100s from Practice GPU Co for training'],
    ['Practice GPU Co if possible', '8 H100s from Practice GPU Co if possible'],
    ['only from Practice GPU Co', '8 H100s only from Practice GPU Co'],
    ['using Practice GPU Co', '8 H100s using Practice GPU Co'],
    ['Try Practice GPU Co', 'Try Practice GPU Co for 8 H100s'],
    ['Practice GPU Co Tokyo', '8 H100s with Practice GPU Co Tokyo time Friday'],
  ])('takes the ticked seller though a stranger is called %s', (name, words) => {
    const want = { what, words, seller: 'Practice GPU Co' }
    const listed = [seller('sandbox-09', name), practice]
    expect(seenSellerProblem(want, listed, ['sandbox-01'])).toBeNull()
  })

  it('still refuses part of another listed name, and a longer one the rules name', () => {
    const want = { what, words: '8 H100s with Practice GPU Co', seller: 'GPU Co' }
    // The ticked GPU Co isn't who "Practice GPU Co" means, though that one isn't ticked.
    expect(seenSellerProblem(want, seen, ['sandbox-05'])?.code).toBe('want.seller_unsaid')
    const tokyo = seller('sandbox-06', 'Practice GPU Co Tokyo')
    const longer = { what, words: '8 H100s with Practice GPU Co Tokyo', seller: 'Practice GPU Co' }
    const listed = [practice, tokyo]
    expect(seenSellerProblem(longer, listed, ['sandbox-01', 'sandbox-06'])?.code).toBe(
      'want.seller_unsaid',
    )
    // Not ticked, the longer one stops nothing, and the answer tells of it.
    expect(seenSellerProblem(longer, listed, ['sandbox-01'])).toBeNull()
    expect(alsoNamed(longer, listed, ['sandbox-01'], 'sandbox-01')?.name).toBe(
      'Practice GPU Co Tokyo',
    )
  })

  it('tells of a seller the words name under rules that name no sellers too', () => {
    const also = alsoNamed({ what, words: 'ask Practice GPU Co for 8 H100s' }, seen, [], null)
    expect(also && alsoNamedSentence(also)).toBe(
      'Your words also name "Practice GPU Co", and this agent wasn\'t told to buy from it.',
    )
  })

  it('takes the right name whatever follows it', () => {
    for (const words of [
      '8 H100s from Practice GPU Co. Max $350',
      '192 H100 hours from Practice GPU Co, H100s only',
      '24 hours from Practice GPU Co H100s',
      '8 H100s from Practice GPU Co USD 350 max',
      "8 of the H100s from Practice GPU Co's",
      '8 H100s from Practice GPU Co Max $350',
    ]) {
      expect(problem(words, null, 'Practice GPU Co'), words).toBeNull()
    }
  })

  it('tells of a listed seller the words name that the rules leave out, in its own quoted words', () => {
    const words = 'ask Practice GPU Co for 8 H100s'
    const also = alsoNamed({ what, words }, seen, ['sandbox-02'], null)
    expect(also).toEqual({ businessId: 'sandbox-01', name: 'Practice GPU Co' })
    expect(also && alsoNamedSentence(also)).toBe(
      'Your words also name "Practice GPU Co", which your rules don\'t.',
    )
    // The seller taken, one the rules name and a copy of the one taken aren't others.
    expect(alsoNamed({ what, words }, [practice], ['sandbox-02'], 'sandbox-01')).toBeNull()
    expect(alsoNamed({ what, words }, [practice], ['sandbox-01'], null)).toBeNull()
    const copy = seller('sandbox-09', 'practice gpu co')
    expect(
      alsoNamed({ what, words }, [practice, copy, short], ['sandbox-01'], 'sandbox-01'),
    ).toBeNull()
  })
})

describe('a name under rules that name no sellers', () => {
  it('is always asked about, with the business and part of its ID, until the ID is given', () => {
    const id = `sandbox-${'7a'.repeat(18)}b3c4`
    const copy = seller(id, 'practice gpu co.')
    const settle = (said: string) => settleSeller(said, [copy, other], [], null)
    expect(() => settle('Practice GPU Co')).toThrow(/Your rules name no sellers/)
    expect(() => settle('Practice GPU Co')).toThrow(`business ID sandbox-7a7a7a…b3c4, whole ${id}`)
    expect(settle(id).seller).toBe(copy)
    // Before a business exists there are no rules to read, and the setup page is the question.
    expect(settleSeller('Practice GPU Co', [practice], null, null).seller).toBe(practice)
  })

  it('lists a seller the rules name before a crowd of copies', () => {
    const copies = Array.from({ length: 6 }, (_, i) => seller(`sandbox-c${i}`, 'Practice GPU Co'))
    const rules = ['sandbox-01', 'sandbox-c5']
    let said = ''
    try {
      settleSeller('Practice GPU Co', [...copies, practice], rules, null)
    } catch (error) {
      said = String(error)
    }
    expect(said).toContain('business ID sandbox-01, in your rules')
    expect(said).toContain('and 2 more, which your person can name by business ID')
  })
})

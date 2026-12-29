import { describe, expect, it } from 'vitest'
import { signOnlyMandateProblem } from './sign-only-mandate.js'

describe('the mandate of a key that only signs', () => {
  const fits = { approvalRule: { kind: 'always' }, actions: ['reserve'] } as const

  it('hands every booking to a person and lets the key ask for a reserve alone', () => {
    expect(signOnlyMandateProblem(fits)).toBeNull()
  })

  it.each([{ kind: 'never' }, { kind: 'above', amount: 0n }] as const)(
    'is refused when a reserve could pass without a person, $kind',
    (approvalRule) => {
      expect(signOnlyMandateProblem({ ...fits, approvalRule })).toMatch(/every booking to a person/)
    },
  )

  it.each([[['reserve', 'cancel']], [['reserve', 'start']], [['cancel']], [[]]] as const)(
    'is refused when the key could cancel or start, or could ask for no reserve: %j',
    (actions) => {
      expect(signOnlyMandateProblem({ ...fits, actions })).toMatch(/neither cancel nor start/)
    },
  )
})

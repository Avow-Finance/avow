import { REASON_CODES, REASON_GUIDE, type ReasonCode, reasonUrl } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import { BidderCooldown } from '../sandbox/auctions.js'
import { MandateChangeRefused } from '../sandbox/requests.js'
import { SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { nextStepFacts, refusalCodeOf, refusedAnswer, withNextStep } from './next-step.js'
import type { ToolAnswer } from './tool-answer.js'

const CAP = 'mandate.over_commitment_cap' satisfies ReasonCode
const STEP = `What to do next. ${REASON_GUIDE[CAP].next} More on ${CAP} at ${reasonUrl(CAP)}`

describe("a refusal's next step", () => {
  it('follows the refusal on a line of its own, with what to do and where the docs say more', () => {
    expect(withNextStep('Refused.', CAP)).toBe(`Refused.\n\n${STEP}`)
    expect(STEP).toContain("Ask the business's administrator")
    expect(STEP).toContain('/docs/reference/refusal-codes#mandateover_commitment_cap')
  })

  it('is added once, however many layers pass the words on', () => {
    const once = withNextStep('Refused.', CAP)
    expect(withNextStep(once, CAP)).toBe(once)
  })

  it("gives the link to the budget's page where only the person can lift the refusal", () => {
    const over = 'business.over_budget' satisfies ReasonCode
    const link = 'https://testnet.avow.finance/#budget'
    const said = withNextStep('Refused.', over)
    expect(said).toMatch(
      /passkey\. The link grants nothing\. https:\/\/testnet\.avow\.finance\/#budget$/,
    )
    expect(withNextStep(said, over)).toBe(said)
    expect(nextStepFacts(over)).toMatchObject({ code: over, personsPage: link })
    expect(nextStepFacts(CAP)).not.toHaveProperty('personsPage')
  })

  it('adds nothing for no code, for approved and for a code the spec does not list', () => {
    for (const code of [null, undefined, '', 'approved', 'listen.not_seller', 'order.expired']) {
      expect(withNextStep('Stopped.', code)).toBe('Stopped.')
    }
  })

  it('has a step for every reason code that refuses something', () => {
    for (const code of Object.keys(REASON_CODES)) {
      const said = withNextStep('Refused.', code)
      expect(said === 'Refused.', code).toBe(code === 'approved')
    }
  })
})

describe('the reason code of a thrown refusal', () => {
  it("reads Avow's reason from an API error, and the code from a refusal the SDK made", () => {
    const fromAvow = new AvowApiError('The faucet is empty', {
      status: 409,
      reason: 'sandbox.pool_empty',
      requestId: `0x${'ab'.repeat(32)}`,
      definite: true,
    })
    expect(refusalCodeOf(fromAvow)).toBe('sandbox.pool_empty')
    expect(refusalCodeOf(new SellerMandateRefusal('seller_mandate.missing', 'missing'))).toBe(
      'seller_mandate.missing',
    )
    expect(
      refusalCodeOf(
        new MandateChangeRefused({ code: 'mandate_change.over_ceiling', detail: 'Over' }),
      ),
    ).toBe('mandate_change.over_ceiling')
    expect(refusalCodeOf(new BidderCooldown(1_800_000_000n))).toBe('auction.bidder_cooldown')
    expect(refusalCodeOf(Object.assign(new Error('Refused'), { code: CAP }))).toBe(CAP)
  })

  it('reads it from what caused the error, when the error itself names none', () => {
    const cause = Object.assign(new Error('Refused'), { reason: 'sandbox.limit_reached' })
    expect(refusalCodeOf(new Error('Setup stopped', { cause }))).toBe('sandbox.limit_reached')
  })

  it('reads none from an error that is no refusal', () => {
    expect(refusalCodeOf(new RangeError('The booking needs a reserve in dollars'))).toBeNull()
    expect(refusalCodeOf(Object.assign(new Error('No file'), { code: 'ENOENT' }))).toBeNull()
    expect(refusalCodeOf(Object.assign(new Error('Fine'), { reason: 'approved' }))).toBeNull()
    expect(refusalCodeOf('mandate.over_commitment_cap')).toBeNull()
    expect(refusalCodeOf(null)).toBeNull()
  })
})

describe("a tool's answer to a refusal", () => {
  const refused: ToolAnswer = {
    text: 'Refused by the SDK, with reason code mandate.over_commitment_cap.',
    structured: { status: 'refused', code: CAP, layer: 'sdk' },
    isError: false,
  }

  it('says the next step in its text and carries it beside its facts, and changes nothing else', () => {
    const answer = refusedAnswer(refused, CAP)
    expect(answer.text).toBe(`${refused.text}\n\n${STEP}`)
    expect(answer.structured).toEqual({
      status: 'refused',
      code: CAP,
      layer: 'sdk',
      nextStep: { code: CAP, whatToDo: REASON_GUIDE[CAP].next, docs: reasonUrl(CAP) },
    })
    expect(answer.structured.nextStep).toEqual(nextStepFacts(CAP))
    expect(answer.isError).toBe(false)
  })

  it('comes back as it was for no code or a code that is not a reason code', () => {
    expect(refusedAnswer(refused, null)).toBe(refused)
    expect(refusedAnswer(refused, 'order.expired')).toBe(refused)
    expect(refusedAnswer(refused, 'approved')).toBe(refused)
  })
})

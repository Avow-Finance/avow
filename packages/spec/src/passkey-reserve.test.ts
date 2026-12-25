import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Approval } from './eip712.js'
import { mandateHash } from './eip712.js'
import { firmQuoteFundedJson } from './firm-quote-ask.js'
import {
  connectorMandateProblem,
  followsPasskeyFunding,
  PASSKEY_FUNDING_KEY,
  PASSKEY_FUNDS_READ,
  passkeyBookingJson,
  passkeyReserveAskJson,
  passkeyReserveProblem,
} from './passkey-reserve.js'
import { SANDBOX_PATHS } from './sandbox.js'
import { setupBookingAnswerJson } from './setup-approval.js'
import { lockTerms, termsHash } from './terms.js'
import {
  DOMAIN,
  demoMandate,
  demoRequest,
  id,
  NOW,
  newKey,
  PAYEE,
  SALT,
  TOKEN,
} from './test-helpers.js'
import { toWire } from './wire.js'

const agent = newKey()
const account = newKey()
const supplier = {
  account: newKey().address,
  signingKey: newKey().address,
  payee: PAYEE,
}
const request = demoRequest(agent.address)
const mandate = demoMandate(account.address, agent.address)
const MANDATE_HASH = mandateHash(mandate, DOMAIN)
const booking = {
  commitmentId: request.commitmentId,
  terms: request.terms,
  termsHash: termsHash(request.terms, SALT),
  payee: PAYEE,
}
const token = { token: TOKEN.token, decimals: TOKEN.decimals }
/** When the page's transaction stops being good, half a minute on. */
const GOOD_UNTIL = NOW + 30n
const at = { mandateHash: MANDATE_HASH, supplier, token, goodUntil: GOOD_UNTIL }

/** Avow's approval of the booking for the account's root key, good for two minutes. */
const approval: Approval = {
  commitmentId: booking.commitmentId,
  token: TOKEN.token,
  ...lockTerms(booking.terms, TOKEN.decimals),
  supplier: supplier.account,
  supplierSigner: supplier.signingKey,
  payee: PAYEE,
  termsHash: booking.termsHash,
  mandateHash: MANDATE_HASH,
  capPerCommitment: mandate.capPerCommitment,
  capOpenReserves: mandate.capOpenReserves,
  fundingKey: PASSKEY_FUNDING_KEY,
  nonce: 7n,
  expiry: NOW + 120n,
}
const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))

describe("Avow's approval of a reserve the passkey funds", () => {
  it('names the root key as the zero address, as the lock reads it', () => {
    expect(PASSKEY_FUNDING_KEY).toBe(zeroAddress)
  })

  it('passes for exactly the booking shown, under its mandate, to its supplier', () => {
    expect(passkeyReserveProblem(approval, booking, at)).toBeNull()
  })

  it("is refused when an agent's key could fund it, so no agent can use what the page was given", () => {
    const forAgent = { ...approval, fundingKey: agent.address }
    expect(passkeyReserveProblem(forAgent, booking, at)).toMatch(/other than the account's own/)
  })

  it.each([
    ['another commitment', { commitmentId: id('another') }, /another commitment/],
    ['another mandate', { mandateHash: id('another mandate') }, /another mandate/],
    ['another supplier account', { supplier: newKey().address }, /another supplier/],
    ["another supplier's signing key", { supplierSigner: newKey().address }, /another supplier/],
    ['another payee', { payee: newKey().address }, /another supplier/],
    ['another token', { token: newKey().address }, /another token/],
    ['other terms', { termsHash: id('other terms') }, /other terms/],
    ['a larger reserve', { amount: approval.amount + 1n }, /other terms/],
    ['a later acceptance', { acceptBy: approval.acceptBy + 1n }, /other terms/],
    ['another arbiter', { arbiter: newKey().address }, /other terms/],
  ] as const)('is refused for %s', (_what, change, words) => {
    expect(passkeyReserveProblem({ ...approval, ...change }, booking, at)).toMatch(words)
  })

  it('is refused when it ends before the transaction does, since the lock would turn it away', () => {
    const ending = { ...approval, expiry: GOOD_UNTIL }
    expect(passkeyReserveProblem(ending, booking, at)).toMatch(/ends before/)
    expect(passkeyReserveProblem({ ...ending, expiry: GOOD_UNTIL + 1n }, booking, at)).toBeNull()
  })
})

describe('what a page asks with', () => {
  const setup = {
    kind: 'setup',
    account: account.address,
    lock: DOMAIN.verifyingContract,
    commitmentId: booking.commitmentId,
    mandate: wire(mandate),
  }

  it("names a setup's booking by its commitment id, with the account, its lock and the mandate", () => {
    const read = passkeyReserveAskJson.safeParse(setup)
    expect(read.success).toBe(true)
    expect(read.data).toMatchObject({ kind: 'setup', commitmentId: booking.commitmentId })
  })

  it("carries no terms of its own, so a page can't swap the booking Avow holds", () => {
    for (const extra of [{ terms: wire(request.terms) }, { reserve: '1' }, { payee: PAYEE }]) {
      expect(passkeyReserveAskJson.safeParse({ ...setup, ...extra }).success).toBe(false)
    }
    const { commitmentId: _none, ...unnamed } = setup
    expect(passkeyReserveAskJson.safeParse(unnamed).success).toBe(false)
  })

  it('sends nothing more for a booking request, which already holds its terms', () => {
    expect(passkeyReserveAskJson.safeParse({ kind: 'booking' }).success).toBe(true)
    expect(
      passkeyReserveAskJson.safeParse({ kind: 'booking', account: account.address }).success,
    ).toBe(false)
    expect(passkeyReserveAskJson.safeParse({ kind: 'sale' }).success).toBe(false)
  })

  it('sends a funded booking as its transaction alone, with no approval beside it', () => {
    expect(passkeyBookingJson.safeParse({ transaction: '0x76aa' }).success).toBe(true)
    expect(passkeyBookingJson.safeParse({ transaction: '0x76aa', humanApproval: {} }).success).toBe(
      false,
    )
    expect(passkeyBookingJson.safeParse({}).success).toBe(false)
  })

  it('goes to paths that name the request', () => {
    const request = 'ab'.repeat(16)
    expect(SANDBOX_PATHS.passkeyReserve(request)).toBe(
      `/v1/sandbox/approval-requests/${request}/passkey-reserve`,
    )
    expect(SANDBOX_PATHS.passkeyBooking(request)).toBe(
      `/v1/sandbox/approval-requests/${request}/passkey-booking`,
    )
    expect(() => SANDBOX_PATHS.passkeyReserve('../businesses')).toThrow()
  })
})

describe('an agent that follows a booking the passkey funded', () => {
  it('says so with one header value, and nothing else reads as it', () => {
    expect(followsPasskeyFunding(PASSKEY_FUNDS_READ)).toBe(true)
    for (const other of [undefined, '', 'true', 'reason']) {
      expect(followsPasskeyFunding(other)).toBe(false)
    }
  })

  it('reads the transaction the reserve landed in beside its booking, or none', () => {
    const funded = setupBookingAnswerJson.safeParse({ booking: null, fundedIn: id('funded') })
    expect(funded.success && funded.data.fundedIn).toBe(id('funded'))
    const plain = setupBookingAnswerJson.safeParse({ booking: null })
    expect(plain.success && plain.data.fundedIn).toBeUndefined()
    expect(setupBookingAnswerJson.safeParse({ booking: null, fundedIn: '0x12' }).success).toBe(
      false,
    )
  })

  it("lets a seller read the quotes whose reserve landed, each by its ask's id", () => {
    expect(firmQuoteFundedJson.safeParse({ funded: [] }).success).toBe(true)
    expect(firmQuoteFundedJson.safeParse({ funded: [{ id: 'ab'.repeat(16) }] }).success).toBe(false)
    expect(SANDBOX_PATHS.firmQuoteFunded).toBe('/v1/sandbox/firm-quote-inbox/funded')
  })
})

describe("a hosted connector's mandate", () => {
  const fits = { approvalRule: { kind: 'always' }, actions: ['reserve'] } as const

  it('hands every booking to a person and lets the key ask for a reserve alone', () => {
    expect(connectorMandateProblem(fits)).toBeNull()
  })

  it.each([{ kind: 'never' }, { kind: 'above', amount: 0n }] as const)(
    'is refused when a reserve could pass without a person, $kind',
    (approvalRule) => {
      expect(connectorMandateProblem({ ...fits, approvalRule })).toMatch(
        /every booking to a person/,
      )
    },
  )

  it.each([[['reserve', 'cancel']], [['reserve', 'start']], [['cancel']], [[]]] as const)(
    'is refused when the key could cancel or start, or could ask for no reserve: %j',
    (actions) => {
      expect(connectorMandateProblem({ ...fits, actions })).toMatch(/neither cancel nor start/)
    },
  )
})

import { zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { approvalTermsHash } from './approval-request.js'
import { type SetupApproval, type SetupRequest, setupApprovalDigest } from './setup-approval.js'
import type { SetupBooking } from './setup-booking.js'
import {
  SETUP_LIFETIME,
  type SetupApproved,
  type SetupTerms,
  setupApprovedHash,
} from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import { DOMAIN, demoRequest, id, NOW, SALT } from './test-helpers.js'

/**
 * Fixed values, written down once, for a setup that carries no budget and an approval that binds
 * no booking. A field that joined later is optional, so leaving it out has to keep every one of
 * these where it was, or an approval a person already signed would stop matching.
 */

const AGENT = '0x00000000000000000000000000000000000a9e17' as const
const ACCOUNT = '0x0000000000000000000000000000000000acc017' as const
const DAY = 86_400n

const reserve = demoRequest(AGENT)
const booking: SetupBooking = {
  supplier: reserve.supplier,
  payee: reserve.payee,
  category: reserve.category,
  commitmentId: reserve.commitmentId,
  salt: SALT,
  terms: reserve.terms,
  termsHash: termsHash(reserve.terms, SALT),
  reserve: enforceableTerms(reserve.terms).reserve,
}
const buyer = {
  suppliers: [booking.supplier],
  capPerCommitment: booking.reserve,
  capOpenReserves: booking.reserve,
  pricePeriodLimit: null,
  expiry: NOW + 30n * DAY,
}
const business = { legalName: 'Acme Robotics', country: 'JP' }
const terms: SetupTerms = {
  business,
  label: 'Research agent',
  chainId: 42431,
  buyer,
  seller: null,
  reasons: {
    buyer: {
      suppliers: 'The task books GPUs from the demo supplier',
      capPerCommitment: 'One run',
      capOpenReserves: 'One run at once',
      expiry: 'The project ends within the month',
    },
    seller: null,
  },
  booking,
}
const request = (t: SetupTerms): SetupRequest => ({
  id: 'cd'.repeat(16),
  kind: 'setup',
  businessId: null,
  agentKey: AGENT,
  terms: t,
  reason: 'new_business',
  basis: { mandate: null },
  requestedAt: NOW,
  expiresAt: NOW + SETUP_LIFETIME,
  status: { state: 'waiting' },
})
const { booking: _, ...plainTerms } = terms
const approved: SetupApproved = { business, buyer, seller: null, booking }
const approval: SetupApproval = {
  requestId: `0x${'cd'.repeat(16)}`,
  agentKey: AGENT,
  account: ACCOUNT,
  legalName: 'Acme Robotics',
  country: 'JP',
  proposal: id('proposal'),
  basis: id('basis'),
  approved: id('approved'),
  buyerMandate: id('buyer mandate'),
  sellerMandate: zeroHash,
  challenge: id('challenge'),
  session: id('session'),
  expiry: NOW + 600n,
}

describe('an approval that binds its booking', () => {
  it('keeps its version 2 digest where it is, so no later change moves what a passkey signed', () => {
    const bound = { ...approval, bookingApproval: id('booking approval') }
    expect(setupApprovalDigest(bound, DOMAIN)).toMatchInlineSnapshot(
      `"0x400d0f0491c4ac97cda7e8ef9b81c6b3a17e6469522a3278b25b81e7e5a53af9"`,
    )
  })
})

describe('setups from before budgets and bound bookings', () => {
  it("keep their proposal's hash", () => {
    expect(approvalTermsHash(request(plainTerms))).toMatchInlineSnapshot(
      `"0x328b03a1883b00c73c660897f08a6f6a81ac2bcc61050e37fd46edb16e919068"`,
    )
    expect(approvalTermsHash(request(terms))).toMatchInlineSnapshot(
      `"0xf4031992738b7e00747c51c00dcea22ee205532aee41621be82f4ddc23c85445"`,
    )
  })

  it('keep the hash of what the person approved', () => {
    const { booking: __, ...plain } = approved
    expect(setupApprovedHash(plain)).toMatchInlineSnapshot(
      `"0x5579e6ba2106259c11cec7951c2c2503d3ba035885499820af2ed576c5be89ab"`,
    )
    expect(setupApprovedHash(approved)).toMatchInlineSnapshot(
      `"0x8992d6243d8627db60e06f3f14c7919b3db831111c17092e4560b40135c93e3d"`,
    )
  })

  it("keep their approval's digest", () => {
    expect(setupApprovalDigest(approval, DOMAIN)).toMatchInlineSnapshot(
      `"0xe4e012e216a76096df3a66283c09988457f9bd4ecec6d48e909855ea9fdf9f70"`,
    )
  })
})

describe('setups that offer one booking, once several could be offered', () => {
  it('keep every hash where it was when alternatives are left out', () => {
    const none = { ...terms, alternatives: undefined }
    expect(approvalTermsHash(request(none))).toBe(approvalTermsHash(request(terms)))
    expect(approvalTermsHash(request(none))).toBe(
      '0xf4031992738b7e00747c51c00dcea22ee205532aee41621be82f4ddc23c85445',
    )
  })

  it('pin the hash of a proposal that carries an alternative, and of the pick, apart from it', () => {
    const other = { ...booking, supplier: 'sandbox-other', commitmentId: id('other commitment') }
    const offered: SetupTerms = {
      ...terms,
      alternatives: [
        {
          booking: other,
          buyer: { ...buyer, suppliers: [other.supplier] },
          reasons: terms.reasons.buyer as NonNullable<SetupTerms['reasons']['buyer']>,
        },
      ],
    }
    expect(approvalTermsHash(request(offered))).toMatchInlineSnapshot(
      `"0xd1cbe33aedcf6e9a57908076001f8ec05982c0f8dd4cc5390a9dcdb47a10d54e"`,
    )
    // The pick is what the person approved, so picking the setup's own booking hashes as before.
    expect(setupApprovedHash(approved)).toBe(
      '0x8992d6243d8627db60e06f3f14c7919b3db831111c17092e4560b40135c93e3d',
    )
  })
})

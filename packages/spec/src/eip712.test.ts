import { type Hex, hashTypedData } from 'viem'
import { describe, expect, it } from 'vitest'
import { type ApprovalRequest, approvalDecisionTypedData } from './approval-request.js'
import { type AuctionAward, auctionAwardTypedData } from './auction-award.js'
import { auctionNoticeTypedData, tenderNoticeTypedData } from './auction-notice.js'
import { testnetDemoTerms } from './demo.js'
import {
  type Acceptance,
  type ApiRequest,
  type Approval,
  type AvowTypedData,
  acceptanceTypedData,
  apiRequestTypedData,
  approvalDigest,
  approvalTypedData,
  businessActionTypedData,
  type ChargeReport,
  checkEnvelope,
  commitmentKey,
  contestAction,
  digestOf,
  domain,
  evidenceTypedData,
  type HumanApproval,
  humanApprovalTypedData,
  isSignedBy,
  type MessageType,
  mandateHash,
  mandateTypedData,
  messageKey,
  type NegotiationMove,
  negotiationMoveTypedData,
  type ReleaseConsent,
  releaseConsentTypedData,
  reportTypedData,
  type StartReceipt,
  type SupplierAction,
  type SupplierAuthorization,
  type SupplierEvidence,
  startReceiptTypedData,
  supplierActionTypedData,
  supplierAuthorizationTypedData,
  TERMS_AGREEMENT_TYPES,
  type TermsAgreement,
  type Timestamp,
  termsAgreementTypedData,
  termsAgreementVersion,
  timestampTypedData,
} from './eip712.js'
import { type FirmQuote, firmQuoteTypedData } from './firm-quote.js'
import { type FirmQuoteOptIn, firmQuoteOptInTypedData } from './firm-quote-opt-in.js'
import { type SealedBid, sealedBidTypedData } from './sealed-bid.js'
import { type SellerKeyRevocation, sellerKeyRevocationTypedData } from './seller-key-revocation.js'
import { sellerMandateTypedData } from './seller-mandate.js'
import { type SetupApproval, setupApprovalTypedData } from './setup-approval.js'
import { type SetupJoin, setupJoinTypedData } from './setup-join.js'
import { setupSigningKeyTypedData } from './setup-request.js'
import {
  type Slice,
  type SliceRevocation,
  sliceRevocationTypedData,
  sliceTypedData,
} from './slice.js'
import { lockTerms, termsHash } from './terms.js'
import {
  ARBITER,
  CHAIN_ID,
  DOMAIN,
  demoAuction,
  demoGpuHours,
  demoMandate,
  demoSellerMandate,
  demoSlice,
  demoTender,
  id,
  LOCK,
  NOW,
  newKey,
  OTHER_LOCK,
  PAYEE,
  START,
  TOKEN,
} from './test-helpers.js'
import { isSupportedMessageVersion, TERMS_AGREEMENT_SELLER_VERSION } from './version.js'

const SALT = `0x${'22'.repeat(32)}` as const
const admin = newKey()
const agent = newKey()
const mandate = demoMandate(admin.address, agent.address)
const sellerMandate = demoSellerMandate(admin.address, agent.address)
const revocation: SellerKeyRevocation = {
  businessId: sellerMandate.businessId,
  account: sellerMandate.account,
  signingKey: sellerMandate.signingKey,
}
// Every field set, the optional ones included, so the sample's keys are the table's.
const slice: Slice = {
  ...demoSlice(mandate, id('mandate'), newKey().address),
  priceCapPerCommitment: 250_000_000n,
  pricePeriodLimit: { amount: 1_000_000_000n, period: 86_400n },
  replaces: id('earlier slice'),
}
const sliceRevocation: SliceRevocation = {
  businessId: slice.businessId,
  account: slice.account,
  agentId: slice.agentId,
  subKey: slice.subKey,
  by: slice.account,
}
const terms = testnetDemoTerms(START, ARBITER)
const lock = lockTerms(terms, TOKEN.decimals)
const hash = termsHash(terms, SALT)
const mHash = mandateHash(mandate, DOMAIN)

const agreement: TermsAgreement = {
  commitmentId: id('commitment-1'),
  termsHash: hash,
  category: 'compute',
  buyerBusinessId: 'biz_buyer',
  supplierBusinessId: 'biz_supplier',
  mandateHash: mHash,
  nonce: 7n,
  expiry: NOW + 600n,
}

const supplierAccount = newKey()
const supplierSigner = newKey()

const approval: Approval = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  token: TOKEN.token,
  amount: lock.amount,
  supplier: supplierAccount.address,
  supplierSigner: supplierSigner.address,
  payee: PAYEE,
  freeCancelBy: lock.freeCancelBy,
  acceptBy: lock.acceptBy,
  chargeDeadline: lock.chargeDeadline,
  releaseDate: lock.releaseDate,
  contestWindow: lock.contestWindow,
  charges: lock.charges,
  day90SupplierShareBps: 5000,
  arbiter: ARBITER,
  termsHash: hash,
  mandateHash: mHash,
  capPerCommitment: mandate.capPerCommitment,
  capOpenReserves: mandate.capOpenReserves,
  fundingKey: agent.address,
  nonce: 8n,
  expiry: NOW + 300n,
}

const acceptance: Acceptance = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  approvalHash: approvalDigest(approval, DOMAIN),
  termsHash: hash,
  amount: lock.amount,
  token: TOKEN.token,
  acceptBy: lock.acceptBy,
  nonce: 12n,
  expiry: NOW + 600n,
}

const chargeReport: ChargeReport = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  kind: 'lateCancellation',
  amount: 250_000_000n,
  evidenceHash: id('late cancellation evidence'),
  nonce: 13n,
  expiry: NOW + 600n,
}

const consent: ReleaseConsent = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  reportCount: 0,
  reason: 'kept',
  evidenceHash: id('kept'),
  nonce: 14n,
  expiry: NOW + 600n,
}

const supplierEvidence: SupplierEvidence = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  number: 2,
  evidenceHash: id('supplier evidence'),
  nonce: 15n,
  expiry: NOW + 600n,
}

const contest = contestAction({
  commitmentId: id('commitment-1'),
  reportNumber: 1,
  reasonCode: 3,
  statementHash: id('contest statement'),
  nonce: 16n,
  expiry: NOW + 600n,
})

const withdrawal: SupplierAction = {
  supplier: supplierAccount.address,
  action: 'withdrawReport',
  commitmentId: id('commitment-1'),
  side: 'buyer',
  reportNumber: 1,
  nonce: 17n,
  expiry: NOW + 600n,
}

const authorization: SupplierAuthorization = {
  commitmentId: id('commitment-1'),
  termsHash: hash,
  salt: SALT,
  amount: lock.amount,
  token: TOKEN.token,
  buyerBusinessId: 'biz_buyer',
  kybReference: 'mock-kyb-1',
  kybTestData: true,
  agentKey: agent.address,
  agentKeyAuthorizedIn: id('key authorization tx'),
  mandateHash: mHash,
  payee: PAYEE,
  acceptBy: lock.acceptBy,
  chargeDeadline: lock.chargeDeadline,
  releaseDate: lock.releaseDate,
  nonce: 9n,
  expiry: NOW + 300n,
}

const human: HumanApproval = {
  mandateHash: mHash,
  commitmentId: id('commitment-1'),
  termsHash: hash,
  supplier: 'biz_supplier',
  payee: PAYEE,
  amount: lock.amount,
  nonce: 10n,
  expiry: NOW + 900n,
}

const receipt: StartReceipt = {
  commitmentId: id('commitment-1'),
  side: 'buyer',
  startRequestHash: id('start-request'),
  startedAt: START + 30n,
  nonce: 11n,
  expiry: START + 3600n,
}

const apiRequest: ApiRequest = {
  audience: 'https://api.testnet.avow.finance',
  method: 'POST',
  path: '/v1/reserve-approvals',
  bodyHash: id('body'),
  signer: agent.address,
  requestId: id('request-1'),
  expiry: NOW + 120n,
}

const stamp: Timestamp = {
  requestHash: id('start-request'),
  receivedAt: START + 12n,
}

const OTHER_DOMAIN = { chainId: CHAIN_ID, verifyingContract: OTHER_LOCK }

const move: NegotiationMove = {
  thread: id('thread-1'),
  commitmentId: id('commitment-1'),
  seq: 1,
  previous: id('move-0'),
  side: 'supplier',
  kind: 'accept',
  baseOffer: id('offer version'),
  quantity: 2,
  unitPrice: 50_000_000n,
  leadTime: 86_400n,
  builtAt: 1_800_000_000n,
  termsHash: id('terms'),
  reason: '',
  retryAt: 0n,
  available: 0,
  currentOffer: `0x${'00'.repeat(32)}`,
  expiry: 1_800_000_300n,
}

const decided: ApprovalRequest = {
  id: 'ab'.repeat(16),
  kind: 'open_mode',
  businessId: 'sandbox-test',
  agentKey: `0x${'11'.repeat(20)}`,
  terms: { cap: 500_000_000n },
  reason: 'listed_suppliers',
  basis: { openCap: 0n, openCapChanges: 0n },
  requestedAt: 1_800_000_000n,
  expiresAt: 1_800_086_400n,
  status: { state: 'waiting' },
}

const setupJoin: SetupJoin = {
  requestId: `0x${'ab'.repeat(16)}`,
  agentKey: agent.address,
  account: admin.address,
  businessId: 'sandbox-acme',
  legalName: 'Acme Robotics',
  proposal: id('proposal'),
  approved: id('approved'),
  buyerMandate: id('buyer mandate'),
  bookingApproval: id('booking approval'),
  supplier: agent.address,
  supplierChanges: 1n,
  restoresSupplier: false,
  boughtBefore: `0x${'0'.repeat(32)}`,
  session: id('session'),
  expiry: NOW + 240n,
}

const setupApproval: SetupApproval = {
  requestId: `0x${'ab'.repeat(16)}`,
  agentKey: agent.address,
  account: admin.address,
  legalName: 'Acme Robotics',
  country: 'JP',
  proposal: id('proposal'),
  basis: id('basis'),
  approved: id('approved'),
  buyerMandate: id('buyer mandate'),
  sellerMandate: id('seller mandate'),
  challenge: id('challenge'),
  session: id('session'),
  expiry: NOW + 600n,
}
const setupKeys = { agentKey: agent.address, signingKey: admin.address }

const tender = demoTender(agent.address)
const auction = demoAuction(admin.address, demoGpuHours('biz_supplier', 40_000_000n))
const bid: SealedBid = {
  noticeHash: id('notice'),
  bidder: 'biz_supplier',
  signer: admin.address.toLowerCase() as SealedBid['signer'],
  offer: id('offer'),
  unitPrice: 40_000_000n,
  salt: id('salt'),
  expiry: tender.horizon,
}
const auctionAward: AuctionAward = {
  noticeHash: id('notice'),
  round: 0,
  bidHash: id('bid'),
  buyer: 'biz_buyer',
  buyerKey: tender.agentKey,
  supplier: 'biz_supplier',
  clearingOffer: id('offer'),
  quantity: 8,
  unitPrice: 40_000_000n,
  passedOver: [id('better bid')],
  awardedAt: tender.closesAt,
  expiresAt: tender.closesAt + 600n,
}

const firmQuote: FirmQuote = {
  seller: 'biz_supplier',
  signingKey: tender.agentKey,
  baseOffer: id('offer'),
  buyerKey: tender.agentKey,
  quantity: 192,
  unitPrice: 2_000_000n,
  leadTime: 3_600n,
  builtAt: tender.closesAt,
  commitmentId: id('commitment'),
  salt: id('salt'),
  termsHash: id('terms'),
  sellerMandate: id('seller mandate'),
  expiry: tender.closesAt + 600n,
}

const firmQuoteOptIn: FirmQuoteOptIn = {
  businessId: 'biz_supplier',
  signingKey: tender.agentKey,
  answers: true,
  signedAt: tender.closesAt,
}

const builders = {
  award: (d = DOMAIN) => auctionAwardTypedData(auctionAward, d),
  firmQuote: (d = DOMAIN) => firmQuoteTypedData(firmQuote, d),
  firmQuoteOptIn: (d = DOMAIN) => firmQuoteOptInTypedData(firmQuoteOptIn, d),
  tender: (d = DOMAIN) => tenderNoticeTypedData(tender, d),
  auction: (d = DOMAIN) => auctionNoticeTypedData(auction, d),
  bid: (d = DOMAIN) => sealedBidTypedData(bid, d),
  setupApproval: (d = DOMAIN) => setupApprovalTypedData(setupApproval, d),
  setupJoin: (d = DOMAIN) => setupJoinTypedData(setupJoin, d),
  setupSigningKey: (d = DOMAIN) => setupSigningKeyTypedData(setupKeys, d),
  decision: (d = DOMAIN) =>
    approvalDecisionTypedData(decided, { businessId: 'sandbox-test', decision: 'approve' }, d),
  mandate: (d = DOMAIN) => mandateTypedData(mandate, d),
  sellerMandate: (d = DOMAIN) => sellerMandateTypedData(sellerMandate, d),
  revocation: (d = DOMAIN) => sellerKeyRevocationTypedData(revocation, d),
  slice: (d = DOMAIN) => sliceTypedData(slice, d),
  sliceRevocation: (d = DOMAIN) => sliceRevocationTypedData(sliceRevocation, d),
  agreement: (d = DOMAIN) => termsAgreementTypedData(agreement, d),
  approval: (d = DOMAIN) => approvalTypedData(approval, d),
  authorization: (d = DOMAIN) => supplierAuthorizationTypedData(authorization, d),
  human: (d = DOMAIN) => humanApprovalTypedData(human, d),
  receipt: (d = DOMAIN) => startReceiptTypedData(receipt, d),
  move: (d = DOMAIN) => negotiationMoveTypedData(move, d),
  request: (d = DOMAIN) => apiRequestTypedData(apiRequest, d),
  timestamp: (d = DOMAIN) => timestampTypedData(stamp, d),
  acceptance: (d = DOMAIN) => acceptanceTypedData(acceptance, d),
  report: (d = DOMAIN) => reportTypedData(chargeReport, d),
  consent: (d = DOMAIN) => releaseConsentTypedData(consent, d),
  evidence: (d = DOMAIN) => evidenceTypedData(supplierEvidence, d),
  contest: (d = DOMAIN) => businessActionTypedData(contest, d),
  withdrawal: (d = DOMAIN) => supplierActionTypedData(withdrawal, d),
}

/** Signs the EIP-712 digest, which is what signTypedData signs. A test below checks they match. */
function sign(td: AvowTypedData): Promise<Hex> {
  return admin.sign({ hash: digestOf(td) })
}

describe('signed messages', () => {
  it("signs the same bytes as viem's signTypedData", async () => {
    const td = approvalTypedData(approval, DOMAIN)
    expect(await sign(td)).toBe(await admin.signTypedData(td))
  })

  for (const [name, build] of Object.entries(builders)) {
    it(`${name}: verifies for its signer and nobody else`, async () => {
      const td = build()
      const sig = await sign(td)
      expect(await isSignedBy(td, sig, admin.address)).toBe(true)
      expect(await isSignedBy(td, sig, agent.address)).toBe(false)
    })

    it(`${name}: fails on another chain, lock or schema version`, async () => {
      const sig = await sign(build())
      const otherChain = build({ chainId: CHAIN_ID + 1, verifyingContract: LOCK })
      const otherLock = build({ chainId: CHAIN_ID, verifyingContract: OTHER_LOCK })
      const otherVersion = { ...build(), domain: domain(DOMAIN, '2') }
      expect(await isSignedBy(otherChain, sig, admin.address)).toBe(false)
      expect(await isSignedBy(otherLock, sig, admin.address)).toBe(false)
      expect(await isSignedBy(otherVersion, sig, admin.address)).toBe(false)
    })

    it(`${name}: digest matches viem's EIP-712 hash`, () => {
      const td = build()
      expect(digestOf(td)).toBe(hashTypedData(td as Parameters<typeof hashTypedData>[0]))
    })
  }

  describe('the fields each message signs', () => {
    // One message of each type with the value it was built from, keyed by type, so a new type
    // without a sample fails the type check. Each value is typed as its interface, which has no
    // optional fields, so its keys are the interface's keys.
    const samples: { [T in MessageType]: { typedData: AvowTypedData; from: object } } = {
      ApprovalDecision: { typedData: builders.decision(), from: builders.decision().message },
      SetupApproval: { typedData: builders.setupApproval(), from: setupApproval },
      SetupJoin: { typedData: builders.setupJoin(), from: setupJoin },
      TenderNotice: { typedData: builders.tender(), from: tender },
      AuctionNotice: { typedData: builders.auction(), from: auction },
      SealedBid: { typedData: builders.bid(), from: bid },
      AuctionAward: { typedData: builders.award(), from: auctionAward },
      FirmQuote: { typedData: builders.firmQuote(), from: firmQuote },
      FirmQuoteOptIn: { typedData: builders.firmQuoteOptIn(), from: firmQuoteOptIn },
      SetupSigningKey: { typedData: builders.setupSigningKey(), from: setupKeys },
      Mandate: { typedData: builders.mandate(), from: mandate },
      SellerMandate: { typedData: builders.sellerMandate(), from: sellerMandate },
      SellerKeyRevocation: { typedData: builders.revocation(), from: revocation },
      Slice: { typedData: builders.slice(), from: slice },
      SliceRevocation: { typedData: builders.sliceRevocation(), from: sliceRevocation },
      TermsAgreement: { typedData: builders.agreement(), from: agreement },
      Approval: { typedData: builders.approval(), from: approval },
      SupplierAuthorization: { typedData: builders.authorization(), from: authorization },
      HumanApproval: { typedData: builders.human(), from: human },
      StartReceipt: { typedData: builders.receipt(), from: receipt },
      NegotiationMove: { typedData: builders.move(), from: move },
      ApiRequest: { typedData: builders.request(), from: apiRequest },
      Timestamp: { typedData: builders.timestamp(), from: stamp },
      Acceptance: { typedData: builders.acceptance(), from: acceptance },
      Report: { typedData: builders.report(), from: chargeReport },
      ReleaseConsent: { typedData: builders.consent(), from: consent },
      Evidence: { typedData: builders.evidence(), from: supplierEvidence },
      BusinessAction: { typedData: builders.contest(), from: contest },
      SupplierAction: { typedData: builders.withdrawal(), from: withdrawal },
    }
    /** The field names one struct of a message's table lists, sorted. */
    const names = (td: AvowTypedData, struct: string) =>
      ((td.types as Record<string, readonly { name: string }[]>)[struct] ?? [])
        .map((f) => f.name)
        .sort()
    const keys = (value: object | undefined) => Object.keys(value ?? {}).sort()

    for (const [type, { typedData, from }] of Object.entries(samples)) {
      it(`${type}: its table lists every field its interface holds, and the message carries each`, () => {
        expect(typedData.primaryType).toBe(type)
        const table = names(typedData, type)
        expect(table.length).toBeGreaterThan(0)
        // A mandate's approval rule is written as two fields, its kind and an above rule's amount.
        const twoFields = type === 'Mandate' || type === 'SellerMandate' || type === 'Slice'
        const fields = Object.keys(from).concat(twoFields ? ['approvalAbove'] : [])
        expect(fields.sort()).toEqual(table)
        expect(keys(typedData.message)).toEqual(table)
      })
    }

    it('lists every field of the structs a message nests', () => {
      const m = builders.mandate()
      expect(keys(mandate.paymentLimits[0])).toEqual(names(m, 'PaymentLimit'))
      expect(keys(m.message.paymentLimits[0])).toEqual(names(m, 'PaymentLimit'))
      const s = builders.sellerMandate()
      expect(keys(sellerMandate.limits[0])).toEqual(names(s, 'SellingLimit'))
      expect(keys(s.message.limits[0])).toEqual(names(s, 'SellingLimit'))
      const a = builders.approval()
      expect(keys(approval.charges[0])).toEqual(names(a, 'Charge'))
      expect(keys(a.message.charges[0])).toEqual(names(a, 'Charge'))
    })
  })

  it("fails when any field of the supplier's authorization changes (acceptance test 8)", async () => {
    const td = supplierAuthorizationTypedData(authorization, DOMAIN)
    const sig = await admin.signTypedData(td)
    const changed: Partial<SupplierAuthorization>[] = [
      { commitmentId: id('commitment-2') },
      { termsHash: id('other terms') },
      { salt: `0x${'33'.repeat(32)}` },
      { amount: authorization.amount - 1n },
      { token: '0x20c0000000000000000000000000000000000002' },
      { buyerBusinessId: 'biz_other' },
      { kybReference: 'mock-kyb-2' },
      { kybTestData: false },
      { agentKey: admin.address },
      { agentKeyAuthorizedIn: id('another tx') },
      { mandateHash: id('other mandate') },
      { payee: '0x000000000000000000000000000000000000dead' },
      { acceptBy: authorization.acceptBy + 1n },
      { chargeDeadline: authorization.chargeDeadline + 1n },
      { releaseDate: authorization.releaseDate + 1n },
      { nonce: authorization.nonce + 1n },
      { expiry: authorization.expiry + 1n },
    ]
    for (const change of changed) {
      const altered = supplierAuthorizationTypedData({ ...authorization, ...change }, DOMAIN)
      expect(await isSignedBy(altered, sig, admin.address)).toBe(false)
    }
  })

  it('returns false for a message EIP-712 cannot encode', async () => {
    const td = supplierAuthorizationTypedData({ ...authorization, expiry: 2n ** 64n }, DOMAIN)
    const sig = await sign(supplierAuthorizationTypedData(authorization, DOMAIN))
    expect(await isSignedBy(td, sig, admin.address)).toBe(false)
  })

  it('returns false for a malformed signature', async () => {
    expect(await isSignedBy(builders.approval(), '0x1234' as Hex, admin.address)).toBe(false)
  })

  it('hands the digest to a custom check, for passkey and admin-key signatures', async () => {
    const td = builders.approval()
    let seen: Hex | undefined
    const ok = await isSignedBy(td, '0xabcd', admin.address, async ({ digest }) => {
      seen = digest
      return true
    })
    expect(ok).toBe(true)
    expect(seen).toBe(digestOf(td))
  })
})

describe("what the supplier's acceptance and consent bind", () => {
  const [late, noShow] = approval.charges
  if (!late || !noShow) throw new Error('the approval fixture has two charges')
  // Every field of the approval, changed to another valid value.
  const changes: Partial<Approval>[] = [
    { commitmentId: id('commitment-2') },
    { side: 'supplier' },
    { token: '0x20c0000000000000000000000000000000000002' },
    { amount: approval.amount + 1n },
    { supplier: PAYEE },
    { supplierSigner: PAYEE },
    { payee: ARBITER },
    { freeCancelBy: approval.freeCancelBy + 1n },
    { acceptBy: approval.acceptBy + 1n },
    { chargeDeadline: approval.chargeDeadline + 1n },
    { releaseDate: approval.releaseDate + 1n },
    { contestWindow: approval.contestWindow + 1n },
    { charges: [{ ...late, most: late.most - 1n }, noShow] },
    { charges: [late, { ...noShow, earliest: noShow.earliest + 1n }] },
    { charges: [late] },
    { day90SupplierShareBps: 5001 },
    { arbiter: PAYEE },
    { termsHash: id('other terms') },
    { mandateHash: id('other mandate') },
    { capPerCommitment: approval.capPerCommitment + 1n },
    { capOpenReserves: approval.capOpenReserves + 1n },
    { fundingKey: PAYEE },
    { nonce: approval.nonce + 1n },
    { expiry: approval.expiry + 1n },
  ]

  it('the approval digest changes with every term, the chain and the lock', () => {
    const digest = approvalDigest(approval, DOMAIN)
    expect(Object.keys(approval)).toHaveLength(22)
    const seen = new Set([digest])
    for (const change of changes) seen.add(approvalDigest({ ...approval, ...change }, DOMAIN))
    seen.add(approvalDigest(approval, OTHER_DOMAIN))
    seen.add(approvalDigest(approval, { chainId: CHAIN_ID + 1, verifyingContract: LOCK }))
    expect(seen.size).toBe(changes.length + 3)
  })

  it('an acceptance signed for one approval fails for any other', async () => {
    const signature = await sign(acceptanceTypedData(acceptance, DOMAIN))
    for (const change of changes) {
      const other = {
        ...acceptance,
        approvalHash: approvalDigest({ ...approval, ...change }, DOMAIN),
      }
      expect(await isSignedBy(acceptanceTypedData(other, DOMAIN), signature, admin.address)).toBe(
        false,
      )
    }
  })

  it('a consent signed for one report count fails for any other', async () => {
    const signature = await sign(releaseConsentTypedData(consent, DOMAIN))
    for (const reportCount of [1, 2, 255]) {
      const later = releaseConsentTypedData({ ...consent, reportCount }, DOMAIN)
      expect(await isSignedBy(later, signature, admin.address)).toBe(false)
    }
  })
})

describe('mandateHash', () => {
  it('binds the mandate to its chain and lock', () => {
    expect(mandateHash(mandate, { chainId: CHAIN_ID + 1, verifyingContract: LOCK })).not.toBe(mHash)
    expect(mandateHash(mandate, { chainId: CHAIN_ID, verifyingContract: OTHER_LOCK })).not.toBe(
      mHash,
    )
  })

  it('changes when the limits change', () => {
    expect(mandateHash({ ...mandate, capPerCommitment: 1n }, DOMAIN)).not.toBe(mHash)
    expect(mandateHash({ ...mandate, suppliers: ['biz_other'] }, DOMAIN)).not.toBe(mHash)
    expect(mandateHash({ ...mandate, approvalRule: { kind: 'never' } }, DOMAIN)).not.toBe(mHash)
    expect(
      mandateHash({ ...mandate, approvalRule: { kind: 'above', amount: 1n } }, DOMAIN),
    ).not.toBe(mHash)
  })
})

describe('checkEnvelope', () => {
  const env = { type: 'Approval', schemaVersion: '1', chainId: CHAIN_ID, lock: LOCK } as const

  it('passes a known version, type, chain and lock', () => {
    expect(checkEnvelope(env, { type: 'Approval', chainId: CHAIN_ID, lock: LOCK })).toBeNull()
  })

  it('refuses an unknown schema version (acceptance test 5)', () => {
    expect(
      checkEnvelope({ ...env, schemaVersion: '2' }, { type: 'Approval', chainId: CHAIN_ID }),
    ).toBe('message.schema_unknown')
  })

  it('refuses a type named after something every object inherits, without throwing', () => {
    for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const sent = { ...env, type: type as 'Approval' }
      expect(checkEnvelope(sent, { type: 'Approval', chainId: CHAIN_ID }), type).toBe(
        'message.schema_unknown',
      )
      expect(isSupportedMessageVersion(type, '1'), type).toBe(false)
    }
    expect(isSupportedMessageVersion('Approval', '1')).toBe(true)
  })

  it('refuses another message type, chain or lock', () => {
    expect(checkEnvelope(env, { type: 'SupplierAuthorization', chainId: CHAIN_ID })).toBe(
      'message.schema_unknown',
    )
    expect(checkEnvelope(env, { type: 'Approval', chainId: 1 })).toBe('message.wrong_chain')
    expect(checkEnvelope(env, { type: 'Approval', chainId: CHAIN_ID, lock: OTHER_LOCK })).toBe(
      'message.wrong_contract',
    )
  })
})

describe('replay keys', () => {
  it('give two messages two keys, whatever nonce their signers chose', () => {
    const a = messageKey(supplierAuthorizationTypedData(authorization, DOMAIN))
    const b = messageKey(
      supplierAuthorizationTypedData(
        { ...authorization, commitmentId: id('commitment-2') },
        DOMAIN,
      ),
    )
    expect(a).not.toBe(b)
    expect(a).toBe(messageKey(supplierAuthorizationTypedData(authorization, DOMAIN)))
    expect(
      messageKey(supplierAuthorizationTypedData(authorization, { ...DOMAIN, chainId: 1 })),
    ).not.toBe(a)
  })

  it('give one commitment one key per message type, whatever the case of its hex', () => {
    const k = commitmentKey('SupplierAuthorization', DOMAIN, id('commitment-1'))
    expect(
      commitmentKey(
        'SupplierAuthorization',
        { ...DOMAIN, verifyingContract: LOCK.toUpperCase().replace('0X', '0x') as Hex },
        id('commitment-1').toUpperCase().replace('0X', '0x') as Hex,
      ),
    ).toBe(k)
    expect(commitmentKey('StartReceipt', DOMAIN, id('commitment-1'))).not.toBe(k)
    expect(commitmentKey('SupplierAuthorization', OTHER_DOMAIN, id('commitment-1'))).not.toBe(k)
  })
})

describe("a terms agreement that names a seller's mandate", () => {
  const sellerMandate = `0x${'5a'.repeat(32)}` as const
  const named = { ...agreement, sellerMandate }

  it('signs at version 2 with the mandate as its last field, and leaves version 1 as it was', () => {
    const plain = termsAgreementTypedData(agreement, DOMAIN)
    const withMandate = termsAgreementTypedData(named, DOMAIN)
    expect(plain.domain.version).toBe('1')
    expect(plain.types).toBe(TERMS_AGREEMENT_TYPES)
    expect('sellerMandate' in plain.message).toBe(false)
    expect(withMandate.domain.version).toBe(TERMS_AGREEMENT_SELLER_VERSION)
    expect(withMandate.types.TermsAgreement.at(-1)).toEqual({
      name: 'sellerMandate',
      type: 'bytes32',
    })
    expect(withMandate.types.TermsAgreement.slice(0, -1)).toEqual(
      TERMS_AGREEMENT_TYPES.TermsAgreement,
    )
    expect(termsAgreementVersion(agreement)).toBe('1')
    expect(termsAgreementVersion(named)).toBe('2')
  })

  it('has a digest of its own, which changes with the mandate it names', () => {
    const plain = digestOf(termsAgreementTypedData(agreement, DOMAIN))
    const withMandate = digestOf(termsAgreementTypedData(named, DOMAIN))
    const other = { ...agreement, sellerMandate: `0x${'5b'.repeat(32)}` as const }
    expect(withMandate).not.toBe(plain)
    expect(digestOf(termsAgreementTypedData(other, DOMAIN))).not.toBe(withMandate)
    // A signature over an agreement that names no mandate never stands for one that names one.
    const { sellerMandate: _, ...without } = named
    expect(digestOf(termsAgreementTypedData(without, DOMAIN))).toBe(plain)
  })

  it('keeps both digests where they are, so no later change moves what a key already signed', () => {
    const fixed = {
      commitmentId: `0x${'11'.repeat(32)}`,
      termsHash: `0x${'22'.repeat(32)}`,
      category: 'gpu',
      buyerBusinessId: 'biz_buyer',
      supplierBusinessId: 'biz_supplier',
      mandateHash: `0x${'33'.repeat(32)}`,
      nonce: 7n,
      expiry: 1_900_000_000n,
    } as const
    const under = { chainId: 42431, verifyingContract: `0x${'ab'.repeat(20)}` } as const
    // Version 1, as agreements signed before a seller's mandate could be named.
    expect(digestOf(termsAgreementTypedData(fixed, under))).toBe(
      '0x5b57f9a077331003f35c4512c92da311f9326f6193680671de6c9a044fbeffe6',
    )
    expect(digestOf(termsAgreementTypedData({ ...fixed, sellerMandate }, under))).toBe(
      '0xdac78e5529c163f89c60661b2cc1dd8de25ce0dceb1887cd0d418988e31a38ab',
    )
  })

  it("refuses a hash no seller's mandate has, so nothing signs as a mandate nobody holds", () => {
    for (const hash of [`0x${'00'.repeat(32)}`, `0x${'5A'.repeat(32)}`, '0x5a', 'biz_supplier']) {
      expect(() =>
        termsAgreementTypedData({ ...agreement, sellerMandate: hash as never }, DOMAIN),
      ).toThrow(RangeError)
    }
  })
})

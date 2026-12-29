import {
  type Address,
  type Hex,
  hashTypedData,
  isAddressEqual,
  recoverAddress,
  type TypedDataDomain,
} from 'viem'
import type { APPROVAL_DECISION_TYPES, approvalDecisionTypedData } from './approval-request.js'
import type { AUCTION_AWARD_TYPES, AuctionAward, auctionAwardTypedData } from './auction-award.js'
import type {
  AUCTION_NOTICE_TYPES,
  AuctionNotice,
  auctionNoticeTypedData,
  TENDER_NOTICE_TYPES,
  TenderNotice,
  tenderNoticeTypedData,
} from './auction-notice.js'
import type { FIRM_QUOTE_TYPES, FirmQuote, firmQuoteTypedData } from './firm-quote.js'
import type {
  FIRM_QUOTE_OPT_IN_TYPES,
  FirmQuoteOptIn,
  firmQuoteOptInTypedData,
} from './firm-quote-opt-in.js'
import type { ReasonCode } from './reasons.js'
import type { SEALED_BID_TYPES, SealedBid, sealedBidTypedData } from './sealed-bid.js'
import type {
  SELLER_KEY_REVOCATION_TYPES,
  SellerKeyRevocation,
  sellerKeyRevocationTypedData,
} from './seller-key-revocation.js'
import type {
  SELLER_MANDATE_TYPES,
  SellerMandate,
  SellingLimit,
  sellerMandateTypedData,
} from './seller-mandate.js'
import type {
  SETUP_APPROVAL_BOOKING_TYPES,
  SetupApproval,
  SetupApprovalTypedData,
  setupApprovalTypedData,
} from './setup-approval.js'
import type { SETUP_JOIN_TYPES, SetupJoin, setupJoinTypedData } from './setup-join.js'
import type { SETUP_SIGNING_KEY_TYPES, setupSigningKeyTypedData } from './setup-request.js'
import type {
  SLICE_REVOCATION_TYPES,
  SLICE_TYPES,
  Slice,
  SliceRevocation,
  sliceRevocationTypedData,
  sliceTypedData,
} from './slice.js'
import type {
  ApprovalRule,
  Mandate,
  MandateFields,
  PaymentLimit,
  PricePeriodLimit,
  ReplacementMandate,
  Side,
} from './types.js'
import {
  DOMAIN_NAME,
  isSupportedMessageVersion,
  MANDATE_ASK_PRICE_VERSION,
  MANDATE_PERIOD_VERSION,
  MANDATE_PRICE_VERSION,
  MANDATE_REPLACEMENT_VERSION,
  MESSAGE_VERSIONS,
  TERMS_AGREEMENT_SELLER_VERSION,
} from './version.js'

/**
 * Every signed message is EIP-712 typed data. The domain names the message type's version, the
 * chain and the buyer's lock, and each message carries a nonce and an expiry, so it can't be
 * replayed on another chain or lock or changed without breaking the signature.
 */
export interface AvowDomain {
  chainId: number
  /** The buyer's lock, which every message for its commitments names. */
  verifyingContract: Address
}

export function domain(d: AvowDomain, version: string): TypedDataDomain & { version: string } {
  return {
    name: DOMAIN_NAME,
    version,
    chainId: d.chainId,
    verifyingContract: d.verifyingContract,
  }
}

/** Each side of a commitment by the code the lock stores, takes in calls and logs in its events. */
export const SIDE_CODES = { buyer: 0, supplier: 1 } as const satisfies Record<Side, number>

/** An approval rule's kind by the code a signed mandate carries, on either side of a deal. */
export const APPROVAL_RULE_CODES = { never: 0, above: 1, always: 2 } as const satisfies Record<
  ApprovalRule['kind'],
  number
>

/**
 * The kinds of charge a lock can hold, by the code the lock stores. A commitment's terms carry up
 * to four kinds, and the demo terms use these two.
 */
export const CHARGE_KINDS = { lateCancellation: 0, noShow: 1 } as const
export type ChargeKind = keyof typeof CHARGE_KINDS

/** The most reports a lock takes for one commitment, one at a time. */
export const MAX_REPORTS = 2

/** Why the supplier account consents to give a reserve back. */
export const RELEASE_REASONS = { kept: 1, supplierFailed: 2 } as const
export type ReleaseReason = keyof typeof RELEASE_REASONS

/** What a business signs as a `BusinessAction`, by the code the lock reads. */
export const BUSINESS_ACTIONS = {
  contest: 0,
  evidence: 1,
  approveSupplier: 2,
  removeSupplier: 3,
} as const
export type BusinessActionKind = keyof typeof BUSINESS_ACTIONS

/** What a supplier account signs as a `SupplierAction`. The demo lock takes only a withdrawal. */
export const SUPPLIER_ACTIONS = { withdrawReport: 0 } as const
export type SupplierActionKind = keyof typeof SUPPLIER_ACTIONS

/**
 * Both sides sign the same agreement, which moves a commitment from draft to agreed. The buyer's
 * agent key signs under its mandate, and the supplier's signing key signs for the supplier.
 */
export interface TermsAgreement {
  commitmentId: Hex
  termsHash: Hex
  category: string
  buyerBusinessId: string
  supplierBusinessId: string
  mandateHash: Hex
  nonce: bigint
  /** When the offer lapses. */
  expiry: bigint
  /**
   * The hash of the seller's mandate the supplier's agent agreed under, so the record of a sale
   * says whose authority it was made on. Left out for a sale made under none. Naming one is a
   * statement both sides signed, and whoever relies on it checks the mandate itself.
   */
  sellerMandate?: Hex
}

/** One kind of charge in a commitment's terms: the most it can take, and when it can first be reported. */
export interface Charge {
  kind: ChargeKind
  /** Base units of the token, never more than the reserve. */
  most: bigint
  /** From `freeCancelBy` and before `chargeDeadline`. */
  earliest: bigint
}

/**
 * Avow's approval of the mandate check, which the lock requires before it takes a reserve. It
 * carries every field the lock stores for the commitment, in the lock's order. Amounts are the
 * token's base units, since the lock enforces them. In the demo factory, which has no supplier
 * directory, it also names the supplier's account, signing key and payout.
 */
export interface Approval {
  commitmentId: Hex
  side: Side
  token: Address
  amount: bigint
  /** The supplier's account, on the business's approved list, which consents to releases. */
  supplier: Address
  /** The supplier's signing key, which accepts reserves and reports charges. */
  supplierSigner: Address
  /** Where any charge is paid, copied into the commitment. */
  payee: Address
  freeCancelBy: bigint
  acceptBy: bigint
  chargeDeadline: bigint
  releaseDate: bigint
  contestWindow: bigint
  charges: readonly Charge[]
  /** The supplier's share of a confirmed charge still unruled at day 90, in basis points. */
  day90SupplierShareBps: number
  /** The fallback arbiter from the agreed terms, who can rule from day 30 to day 90. */
  arbiter: Address
  termsHash: Hex
  mandateHash: Hex
  capPerCommitment: bigint
  capOpenReserves: bigint
  /**
   * The key the reserve must come from, so the lock can check which key signed (rule 4). The
   * zero address means the account's root key, the administrator's passkey.
   */
  fundingKey: Address
  nonce: bigint
  expiry: bigint
}

/**
 * The supplier's acceptance of a funded reserve, signed by its signing key. It names the digest of
 * Avow's approval that funded the reserve, which covers every term that approval sets for the
 * commitment, and the lock's own settings through the lock's address in its domain. Any change to
 * the approval gives another digest, and the lock refuses the acceptance. The supplier is bound by
 * everything the approval says, so it gets an acceptance to sign from the verifier's
 * `prepareAcceptance`, which checks the approval against the supplier's own terms and the lock
 * first. The lock checks only the signature and the digest, so it takes a correctly signed
 * acceptance however it was built.
 */
export interface Acceptance {
  commitmentId: Hex
  side: Side
  /** `approvalDigest` of the approval the lock took, which the lock stores and emits as `approvalHash`. */
  approvalHash: Hex
  termsHash: Hex
  /** Base units of the token. */
  amount: bigint
  token: Address
  acceptBy: bigint
  nonce: bigint
  expiry: bigint
}

/** The supplier's report of a charge, signed by its signing key. Avow confirms it or refers it. */
export interface ChargeReport {
  commitmentId: Hex
  side: Side
  kind: ChargeKind
  /** Base units of the token, within the kind's most. */
  amount: bigint
  evidenceHash: Hex
  nonce: bigint
  expiry: bigint
}

/**
 * The supplier account's consent to give a reserve back, signed by its root key or an admin key. It
 * names a report count, and the lock takes it only while the commitment's count is that number, so
 * a report filed after the supplier signed for the current count voids it. A consent that names a
 * later count than the commitment has becomes valid once reports reach that count, which is
 * preauthorization, so the verifier's `prepareReleaseConsent` makes the signer confirm it.
 */
export interface ReleaseConsent {
  commitmentId: Hex
  side: Side
  /** The lock's `reportCount` for the commitment, which counts every report ever filed. */
  reportCount: number
  reason: ReleaseReason
  evidenceHash: Hex
  nonce: bigint
  expiry: bigint
}

/** One piece of the supplier's evidence on a paused charge, signed by its signing key. */
export interface SupplierEvidence {
  commitmentId: Hex
  side: Side
  /**
   * The supplier's next evidence number on this commitment. Each side numbers its own evidence,
   * so the business's filings never void the supplier's signed evidence.
   */
  number: number
  evidenceHash: Hex
  nonce: bigint
  expiry: bigint
}

/**
 * An action the business signs with its root key or an admin key, which any account can send to
 * the lock. Each action reads only its own fields, and the rest are zero. For a change to the
 * approved suppliers, the nonce is the supplier's change count on the lock when the business
 * signs, so a change signed before a later one can't land after it.
 */
export interface BusinessAction {
  action: BusinessActionKind
  commitmentId: Hex
  side: Side
  /** A contest names the report it contests. */
  reportNumber: number
  /** A contest's reason code. */
  reasonCode: number
  /** The business's next evidence number on the commitment. */
  evidenceNumber: number
  /** A contest's statement hash, or evidence's hash. */
  dataHash: Hex
  /** The supplier account to approve or remove. */
  supplier: Address
  nonce: bigint
  expiry: bigint
}

/** An action the supplier account signs with its root key or an admin key. */
export interface SupplierAction {
  supplier: Address
  action: SupplierActionKind
  commitmentId: Hex
  side: Side
  reportNumber: number
  nonce: bigint
  expiry: bigint
}

/** What a supplier receives before it grants capacity, valid for five minutes. */
export interface SupplierAuthorization {
  commitmentId: Hex
  termsHash: Hex
  salt: Hex
  /** Base units of the token. */
  amount: bigint
  token: Address
  buyerBusinessId: string
  kybReference: string
  kybTestData: boolean
  agentKey: Address
  /** The transaction that authorized the agent's key, where Tempo logged the mandate's hash. */
  agentKeyAuthorizedIn: Hex
  mandateHash: Hex
  payee: Address
  acceptBy: bigint
  chargeDeadline: bigint
  releaseDate: bigint
  nonce: bigint
  expiry: bigint
}

/**
 * The administrator's approval of one reserve. It approves only the commitment, terms, amount
 * and supplier it names. The amount is micros of the terms' currency.
 */
export interface HumanApproval {
  mandateHash: Hex
  commitmentId: Hex
  termsHash: Hex
  supplier: string
  payee: Address
  amount: bigint
  nonce: bigint
  expiry: bigint
}

/** The supplier's receipt for a start request Avow timestamped. */
export interface StartReceipt {
  commitmentId: Hex
  side: Side
  startRequestHash: Hex
  startedAt: bigint
  nonce: bigint
  expiry: bigint
}

/** Each kind of move in a negotiation thread, by the code its signature covers. */
export const MOVE_KINDS = { propose: 0, counter: 1, accept: 2, decline: 3 } as const
export type MoveKind = keyof typeof MOVE_KINDS

/**
 * One move in a negotiation thread, signed by the key that makes it: the buyer's agent key, or
 * the supplier's signing key. A thread is about one prospective commitment in the buyer's lock.
 * The domain names the chain and that lock, and the thread's id with the digest of the move before
 * tie a move to one place in one thread.
 *
 * Moves are numbered from zero, and each names the digest of the move before it, so a copy of a
 * thread can't be reordered. A key can still sign two different moves for one number, and the two
 * signatures together prove it did. A proposing move states the whole of what it proposes: the
 * quantity, the unit price and the lead time, against one base offer that never changes. An
 * accepting move restates the proposal it accepts. A declining move leaves them at zero and gives
 * a reason code, with a time or a quantity when the code calls for one. `negotiation.ts` holds
 * what makes a move valid where it stands.
 */
export interface NegotiationMove {
  /** The thread, which its first move names and every later move repeats. */
  thread: Hex
  /** The commitment the thread is about, fixed by the first move. */
  commitmentId: Hex
  /** The move's place in the thread, from zero. */
  seq: number
  /** The digest of the move before, or zero for the first. */
  previous: Hex
  /** Which side makes the move. */
  side: Side
  kind: MoveKind
  /** The id of the offer version the thread is about, which no move changes. */
  baseOffer: Hex
  /** How many units, or zero on a decline. */
  quantity: number
  /** The price of one unit, in micros. */
  unitPrice: bigint
  /** How long after `builtAt` delivery is due, in seconds. */
  leadTime: bigint
  /** The moment the proposal's terms are built from, in unix seconds. */
  builtAt: bigint
  /**
   * The hash of the proposal's terms under the supplier's salt, on a move where the supplier
   * proposes or accepts and on a buyer's acceptance of one. Zero otherwise.
   */
  termsHash: Hex
  /** A decline's reason code, or empty. */
  reason: string
  /** On a decline, when asking again could succeed, in unix seconds, or zero. */
  retryAt: bigint
  /** On a decline, how many units could be had, or zero when the code gives none. */
  available: number
  /** On a decline for a replaced offer, the id of the version that replaced it, or zero. */
  currentOffer: Hex
  /** When the move stops standing, in unix seconds. Zero on a decline, which nothing follows. */
  expiry: bigint
}

/**
 * One request to Avow's API, signed by the key that sends it: an agent key the business enrolled,
 * or a supplier's signing key. The signature names the deployment, the method, the path and the
 * hash of the exact body bytes, so it fits no other request. The domain names the chain and the
 * lock of the business the request concerns. `requestId` names the operation. An identical repeat
 * gets the first answer without repeating anything, and the same id with any other content is
 * refused. A signed request proves who asked for what and when Avow received it, and nothing
 * about what the lock or the chain did after. `signed-requests.md` sets out every rule.
 */
export interface ApiRequest {
  /**
   * The deployment the request is for, written as the API's origin in lower case with no trailing
   * slash, such as `https://api.testnet.avow.finance`. Each deployment has its own, so a request for
   * one can't run on another, even on the same chain.
   */
  audience: string
  /** `GET` or `POST`. */
  method: string
  /** The path as sent, such as `/v1/reserve-approvals`, with no query. */
  path: string
  /** keccak256 of the body's exact bytes, or of no bytes for a request with no body. */
  bodyHash: Hex
  /** The key's own address. A passkey's signature doesn't name its signer, so the request does. */
  signer: Address
  /** 32 random bytes the signer picks for each operation. */
  requestId: Hex
  expiry: bigint
}

/**
 * Avow's timestamp on a signed request it received, such as a business asking to start a job or
 * cancelling one. It's signed with a key Avow uses for nothing else, and names the request by its
 * EIP-712 digest, so it proves when Avow received exactly that request, whoever later holds it. It
 * carries no nonce or expiry, since it states a fact and authorizes nothing.
 */
export interface Timestamp {
  /** The digest of the signed `ApiRequest` Avow received. */
  requestHash: Hex
  /** When Avow received it, in unix seconds by Avow's clock. */
  receivedAt: bigint
}

export const MANDATE_TYPES = {
  PaymentLimit: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'period', type: 'uint64' },
  ],
  Mandate: [
    { name: 'mandateId', type: 'bytes32' },
    { name: 'businessId', type: 'string' },
    { name: 'agentId', type: 'string' },
    { name: 'account', type: 'address' },
    { name: 'agentKey', type: 'address' },
    { name: 'actions', type: 'string[]' },
    { name: 'currency', type: 'string' },
    { name: 'capPerCommitment', type: 'uint256' },
    { name: 'capOpenReserves', type: 'uint256' },
    { name: 'suppliers', type: 'string[]' },
    { name: 'categories', type: 'string[]' },
    { name: 'paymentLimits', type: 'PaymentLimit[]' },
    { name: 'approvalRule', type: 'uint8' },
    { name: 'approvalAbove', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const

/** A replacement mandate's types: a first mandate's fields, then the hash of the one it replaces. */
export const MANDATE_REPLACEMENT_TYPES = {
  PaymentLimit: MANDATE_TYPES.PaymentLimit,
  Mandate: [...MANDATE_TYPES.Mandate, { name: 'replaces', type: 'bytes32' }],
} as const

/**
 * A mandate's types when it limits the price of one commitment: a first mandate's fields, the price
 * limit, then the hash of the mandate it replaces, which is the zero hash for a first mandate.
 */
export const MANDATE_PRICE_TYPES = {
  PaymentLimit: MANDATE_TYPES.PaymentLimit,
  Mandate: [
    ...MANDATE_TYPES.Mandate,
    { name: 'priceCapPerCommitment', type: 'uint256' },
    { name: 'replaces', type: 'bytes32' },
  ],
} as const

/**
 * A mandate's types when it limits what an agent commits over a period: a first mandate's fields,
 * the price limit for one commitment or zero for none, the limit over a period, then the hash of
 * the mandate it replaces, the zero hash for a first mandate.
 */
export const MANDATE_PERIOD_TYPES = {
  PaymentLimit: MANDATE_TYPES.PaymentLimit,
  PricePeriodLimit: [
    { name: 'amount', type: 'uint256' },
    { name: 'period', type: 'uint64' },
  ],
  Mandate: [
    ...MANDATE_TYPES.Mandate,
    { name: 'priceCapPerCommitment', type: 'uint256' },
    { name: 'pricePeriodLimit', type: 'PricePeriodLimit' },
    { name: 'replaces', type: 'bytes32' },
  ],
} as const

/**
 * A mandate's types when it asks a person about a booking priced above an amount: a first
 * mandate's fields, the price limit for one commitment or zero for none, the limit over a period
 * or zeros for none, the price it asks above, then the hash of the mandate it replaces, the zero
 * hash for a first mandate.
 */
export const MANDATE_ASK_PRICE_TYPES = {
  PaymentLimit: MANDATE_TYPES.PaymentLimit,
  PricePeriodLimit: MANDATE_PERIOD_TYPES.PricePeriodLimit,
  Mandate: [
    ...MANDATE_TYPES.Mandate,
    { name: 'priceCapPerCommitment', type: 'uint256' },
    { name: 'pricePeriodLimit', type: 'PricePeriodLimit' },
    { name: 'approvalAbovePrice', type: 'uint256' },
    { name: 'replaces', type: 'bytes32' },
  ],
} as const

/**
 * The domain version a mandate signs at. The price it asks above decides it first, then a limit
 * over a period, then a price limit, and `replaces` decides it for a mandate with none of them.
 */
export const mandateVersion = (
  m: Pick<
    Mandate,
    'replaces' | 'priceCapPerCommitment' | 'pricePeriodLimit' | 'approvalAbovePrice'
  >,
): string =>
  m.approvalAbovePrice !== undefined
    ? MANDATE_ASK_PRICE_VERSION
    : m.pricePeriodLimit !== undefined
      ? MANDATE_PERIOD_VERSION
      : m.priceCapPerCommitment !== undefined
        ? MANDATE_PRICE_VERSION
        : m.replaces === undefined
          ? MESSAGE_VERSIONS.Mandate
          : MANDATE_REPLACEMENT_VERSION

export const TERMS_AGREEMENT_TYPES = {
  TermsAgreement: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'category', type: 'string' },
    { name: 'buyerBusinessId', type: 'string' },
    { name: 'supplierBusinessId', type: 'string' },
    { name: 'mandateHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

/** The types of an agreement that names a seller's mandate: the same fields, then its hash. */
export const TERMS_AGREEMENT_SELLER_TYPES = {
  TermsAgreement: [
    ...TERMS_AGREEMENT_TYPES.TermsAgreement,
    { name: 'sellerMandate', type: 'bytes32' },
  ],
} as const

const CHARGE_FIELDS = [
  { name: 'kind', type: 'uint8' },
  { name: 'most', type: 'uint256' },
  { name: 'earliest', type: 'uint64' },
] as const

/** The lock's `Approval`, field for field, as the lock checks it. */
export const APPROVAL_TYPES = {
  Approval: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'supplier', type: 'address' },
    { name: 'supplierSigner', type: 'address' },
    { name: 'payee', type: 'address' },
    { name: 'freeCancelBy', type: 'uint64' },
    { name: 'acceptBy', type: 'uint64' },
    { name: 'chargeDeadline', type: 'uint64' },
    { name: 'releaseDate', type: 'uint64' },
    { name: 'contestWindow', type: 'uint64' },
    { name: 'charges', type: 'Charge[]' },
    { name: 'day90SupplierShareBps', type: 'uint16' },
    { name: 'arbiter', type: 'address' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'mandateHash', type: 'bytes32' },
    { name: 'capPerCommitment', type: 'uint256' },
    { name: 'capOpenReserves', type: 'uint256' },
    { name: 'fundingKey', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
  Charge: CHARGE_FIELDS,
} as const

export const ACCEPTANCE_TYPES = {
  Acceptance: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'approvalHash', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'token', type: 'address' },
    { name: 'acceptBy', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const REPORT_TYPES = {
  Report: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'kind', type: 'uint8' },
    { name: 'amount', type: 'uint256' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const RELEASE_CONSENT_TYPES = {
  ReleaseConsent: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'reportCount', type: 'uint8' },
    { name: 'reason', type: 'uint8' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const EVIDENCE_TYPES = {
  Evidence: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'number', type: 'uint16' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const BUSINESS_ACTION_TYPES = {
  BusinessAction: [
    { name: 'action', type: 'uint8' },
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'reportNumber', type: 'uint8' },
    { name: 'reasonCode', type: 'uint16' },
    { name: 'evidenceNumber', type: 'uint16' },
    { name: 'dataHash', type: 'bytes32' },
    { name: 'supplier', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const SUPPLIER_ACTION_TYPES = {
  SupplierAction: [
    { name: 'supplier', type: 'address' },
    { name: 'action', type: 'uint8' },
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'reportNumber', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const SUPPLIER_AUTHORIZATION_TYPES = {
  SupplierAuthorization: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'salt', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'token', type: 'address' },
    { name: 'buyerBusinessId', type: 'string' },
    { name: 'kybReference', type: 'string' },
    { name: 'kybTestData', type: 'bool' },
    { name: 'agentKey', type: 'address' },
    { name: 'agentKeyAuthorizedIn', type: 'bytes32' },
    { name: 'mandateHash', type: 'bytes32' },
    { name: 'payee', type: 'address' },
    { name: 'acceptBy', type: 'uint64' },
    { name: 'chargeDeadline', type: 'uint64' },
    { name: 'releaseDate', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const HUMAN_APPROVAL_TYPES = {
  HumanApproval: [
    { name: 'mandateHash', type: 'bytes32' },
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'supplier', type: 'string' },
    { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const START_RECEIPT_TYPES = {
  StartReceipt: [
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'startRequestHash', type: 'bytes32' },
    { name: 'startedAt', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const NEGOTIATION_MOVE_TYPES = {
  NegotiationMove: [
    { name: 'thread', type: 'bytes32' },
    { name: 'commitmentId', type: 'bytes32' },
    { name: 'seq', type: 'uint32' },
    { name: 'previous', type: 'bytes32' },
    { name: 'side', type: 'uint8' },
    { name: 'kind', type: 'uint8' },
    { name: 'baseOffer', type: 'bytes32' },
    { name: 'quantity', type: 'uint32' },
    { name: 'unitPrice', type: 'uint256' },
    { name: 'leadTime', type: 'uint64' },
    { name: 'builtAt', type: 'uint64' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'reason', type: 'string' },
    { name: 'retryAt', type: 'uint64' },
    { name: 'available', type: 'uint32' },
    { name: 'currentOffer', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const API_REQUEST_TYPES = {
  ApiRequest: [
    { name: 'audience', type: 'string' },
    { name: 'method', type: 'string' },
    { name: 'path', type: 'string' },
    { name: 'bodyHash', type: 'bytes32' },
    { name: 'signer', type: 'address' },
    { name: 'requestId', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const

export const TIMESTAMP_TYPES = {
  Timestamp: [
    { name: 'requestHash', type: 'bytes32' },
    { name: 'receivedAt', type: 'uint64' },
  ],
} as const

/**
 * A mandate's EIP-712 typed data. A mandate with no price limit signs as it did before the limit
 * existed: a first mandate at version 1 under `MANDATE_TYPES`, and a replacement at version 2 with
 * `replaces` as its last field. A mandate with a price limit signs at version 3 under
 * `MANDATE_PRICE_TYPES`, where a first mandate names the zero hash as the one it replaces. A
 * mandate with a limit over a period signs at version 4 under `MANDATE_PERIOD_TYPES`, with a price
 * limit of zero standing for none. A mandate that asks above a price signs at version 5 under
 * `MANDATE_ASK_PRICE_TYPES`, where a zero price limit and a period limit of zeros stand for none. A
 * zero in any of the three fields, or an unusable window, is refused, since it would sign as a
 * mandate without it. A replacement that names the zero hash is refused, since it would sign as a
 * first mandate.
 */
export function mandateTypedData(m: Mandate, d: AvowDomain) {
  const fields = mandateFields(m)
  if (m.replaces?.toLowerCase() === ZERO_HASH) {
    throw new RangeError('A replacement mandate names the mandate it replaces by its hash')
  }
  if (m.approvalAbovePrice !== undefined) {
    // Zero stands for none in each of these, so a zero built in code would sign as none.
    if (m.approvalAbovePrice <= 0n) {
      throw new RangeError('The price a mandate asks above is above zero, or left out')
    }
    if (m.priceCapPerCommitment === 0n) {
      throw new RangeError('A price limit for one commitment is above zero, or left out')
    }
    const period = m.pricePeriodLimit
    if (period !== undefined && (period.amount === 0n || period.period === 0n)) {
      throw new RangeError(
        'A limit over a period is an amount and a window above zero, or left out',
      )
    }
    return {
      domain: domain(d, MANDATE_ASK_PRICE_VERSION),
      types: MANDATE_ASK_PRICE_TYPES,
      primaryType: 'Mandate' as const,
      message: {
        ...fields,
        priceCapPerCommitment: m.priceCapPerCommitment ?? 0n,
        pricePeriodLimit: { amount: period?.amount ?? 0n, period: period?.period ?? 0n },
        approvalAbovePrice: m.approvalAbovePrice,
        replaces: m.replaces ?? ZERO_HASH,
      },
    }
  }
  if (m.pricePeriodLimit !== undefined) {
    // Zero stands for no price limit here, so a limit of zero would sign as none.
    if (m.priceCapPerCommitment === 0n) {
      throw new RangeError('A price limit for one commitment is above zero, or left out')
    }
    return {
      domain: domain(d, MANDATE_PERIOD_VERSION),
      types: MANDATE_PERIOD_TYPES,
      primaryType: 'Mandate' as const,
      message: {
        ...fields,
        priceCapPerCommitment: m.priceCapPerCommitment ?? 0n,
        pricePeriodLimit: { amount: m.pricePeriodLimit.amount, period: m.pricePeriodLimit.period },
        replaces: m.replaces ?? ZERO_HASH,
      },
    }
  }
  if (m.priceCapPerCommitment !== undefined) {
    return {
      domain: domain(d, MANDATE_PRICE_VERSION),
      types: MANDATE_PRICE_TYPES,
      primaryType: 'Mandate' as const,
      message: {
        ...fields,
        priceCapPerCommitment: m.priceCapPerCommitment,
        replaces: m.replaces ?? ZERO_HASH,
      },
    }
  }
  if (m.replaces === undefined) {
    return {
      domain: domain(d, MESSAGE_VERSIONS.Mandate),
      types: MANDATE_TYPES,
      primaryType: 'Mandate' as const,
      message: fields,
    }
  }
  return {
    domain: domain(d, MANDATE_REPLACEMENT_VERSION),
    types: MANDATE_REPLACEMENT_TYPES,
    primaryType: 'Mandate' as const,
    message: { ...fields, replaces: m.replaces },
  }
}

function mandateFields(m: Mandate) {
  return {
    mandateId: m.mandateId,
    businessId: m.businessId,
    agentId: m.agentId,
    account: m.account,
    agentKey: m.agentKey,
    actions: [...m.actions],
    currency: m.currency,
    capPerCommitment: m.capPerCommitment,
    capOpenReserves: m.capOpenReserves,
    suppliers: [...m.suppliers],
    categories: [...m.categories],
    paymentLimits: m.paymentLimits.map((l) => ({
      token: l.token,
      amount: l.amount,
      period: l.period,
    })),
    approvalRule: APPROVAL_RULE_CODES[m.approvalRule.kind],
    approvalAbove: m.approvalRule.kind === 'above' ? m.approvalRule.amount : 0n,
    expiry: m.expiry,
    nonce: m.nonce,
  }
}

/**
 * A terms agreement's EIP-712 typed data. One that names no seller's mandate signs at version 1
 * under `TERMS_AGREEMENT_TYPES`, exactly as before, and one that names it at version 2 with
 * `sellerMandate` as its last field. A hash that isn't a mandate's, such as the zero hash, is
 * refused, since it would sign as a mandate nobody holds.
 */
export function termsAgreementTypedData(a: TermsAgreement, d: AvowDomain) {
  const { sellerMandate, ...fields } = a
  if (sellerMandate === undefined) {
    return {
      domain: domain(d, MESSAGE_VERSIONS.TermsAgreement),
      types: TERMS_AGREEMENT_TYPES,
      primaryType: 'TermsAgreement' as const,
      message: fields,
    }
  }
  if (!/^0x[0-9a-f]{64}$/.test(sellerMandate) || sellerMandate === ZERO_HASH) {
    throw new RangeError("An agreement names a seller's mandate by its hash, in lower case")
  }
  return {
    domain: domain(d, TERMS_AGREEMENT_SELLER_VERSION),
    types: TERMS_AGREEMENT_SELLER_TYPES,
    primaryType: 'TermsAgreement' as const,
    message: { ...fields, sellerMandate },
  }
}

/** The domain version a terms agreement signs at, which `sellerMandate` decides. */
export const termsAgreementVersion = (a: Pick<TermsAgreement, 'sellerMandate'>): string =>
  a.sellerMandate === undefined ? MESSAGE_VERSIONS.TermsAgreement : TERMS_AGREEMENT_SELLER_VERSION

/** A terms agreement's typed data, under either table. */
export type TermsAgreementTypedData = ReturnType<typeof termsAgreementTypedData>

/**
 * The digest of a terms agreement's typed data under whichever table it signs with. Both branches
 * make the same call, since viem types its argument by one table, so each has to see a single one.
 */
function hashAgreementTypedData(td: TermsAgreementTypedData): Hex {
  return namesSellerMandate(td) ? hashTypedData(td) : hashTypedData(td)
}

/**
 * The digest of a setup's approval's typed data under whichever table it signs with, the one that
 * binds a booking's approval or the one from before it, the same way as an agreement's.
 */
function hashSetupApprovalTypedData(td: SetupApprovalTypedData): Hex {
  return bindsBookingApproval(td) ? hashTypedData(td) : hashTypedData(td)
}

const bindsBookingApproval = (
  td: SetupApprovalTypedData,
): td is Extract<SetupApprovalTypedData, { types: typeof SETUP_APPROVAL_BOOKING_TYPES }> =>
  'bookingApproval' in td.message

/** Whether an agreement's typed data names a seller's mandate, which says which table it is. */
const namesSellerMandate = (
  td: TermsAgreementTypedData,
): td is Extract<TermsAgreementTypedData, { types: typeof TERMS_AGREEMENT_SELLER_TYPES }> =>
  'sellerMandate' in td.message

export function approvalTypedData(a: Approval, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.Approval),
    types: APPROVAL_TYPES,
    primaryType: 'Approval' as const,
    message: {
      ...a,
      side: SIDE_CODES[a.side],
      charges: a.charges.map((c) => ({
        kind: CHARGE_KINDS[c.kind],
        most: c.most,
        earliest: c.earliest,
      })),
    },
  }
}

/**
 * The digest of an approval as the lock computes it, under the lock's domain. The lock stores it at
 * the reserve and emits it as `approvalHash`, and the supplier's acceptance names it. The
 * verifier's `prepareAcceptance` computes it, checks it against the lock's, and checks the
 * approval's terms against the supplier's own before it builds an acceptance.
 */
export function approvalDigest(a: Approval, d: AvowDomain): Hex {
  return digestOf(approvalTypedData(a, d))
}

/**
 * The EIP-712 encoding of an acceptance, with no checks. A supplier gets an acceptance to sign from
 * the verifier's `prepareAcceptance`, and signs it with `signAcceptance`.
 */
export function acceptanceTypedData(a: Acceptance, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.Acceptance),
    types: ACCEPTANCE_TYPES,
    primaryType: 'Acceptance' as const,
    message: { ...a, side: SIDE_CODES[a.side] },
  }
}

export function reportTypedData(r: ChargeReport, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.Report),
    types: REPORT_TYPES,
    primaryType: 'Report' as const,
    message: { ...r, side: SIDE_CODES[r.side], kind: CHARGE_KINDS[r.kind] },
  }
}

export function releaseConsentTypedData(c: ReleaseConsent, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.ReleaseConsent),
    types: RELEASE_CONSENT_TYPES,
    primaryType: 'ReleaseConsent' as const,
    message: { ...c, side: SIDE_CODES[c.side], reason: RELEASE_REASONS[c.reason] },
  }
}

export function evidenceTypedData(e: SupplierEvidence, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.Evidence),
    types: EVIDENCE_TYPES,
    primaryType: 'Evidence' as const,
    message: { ...e, side: SIDE_CODES[e.side] },
  }
}

export function businessActionTypedData(a: BusinessAction, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.BusinessAction),
    types: BUSINESS_ACTION_TYPES,
    primaryType: 'BusinessAction' as const,
    message: { ...a, action: BUSINESS_ACTIONS[a.action], side: SIDE_CODES[a.side] },
  }
}

export function supplierActionTypedData(a: SupplierAction, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.SupplierAction),
    types: SUPPLIER_ACTION_TYPES,
    primaryType: 'SupplierAction' as const,
    message: { ...a, action: SUPPLIER_ACTIONS[a.action], side: SIDE_CODES[a.side] },
  }
}

const ZERO_HASH: Hex = `0x${'00'.repeat(32)}`
const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000'

/** The business's contest of a report or a pending charge, as a signed action. */
export function contestAction(args: {
  commitmentId: Hex
  reportNumber: number
  reasonCode: number
  statementHash: Hex
  nonce: bigint
  expiry: bigint
}): BusinessAction {
  return {
    action: 'contest',
    commitmentId: args.commitmentId,
    side: 'buyer',
    reportNumber: args.reportNumber,
    reasonCode: args.reasonCode,
    evidenceNumber: 0,
    dataHash: args.statementHash,
    supplier: ZERO_ADDRESS,
    nonce: args.nonce,
    expiry: args.expiry,
  }
}

/** One piece of the business's evidence on a paused charge, as a signed action. */
export function evidenceAction(args: {
  commitmentId: Hex
  evidenceNumber: number
  evidenceHash: Hex
  nonce: bigint
  expiry: bigint
}): BusinessAction {
  return {
    action: 'evidence',
    commitmentId: args.commitmentId,
    side: 'buyer',
    reportNumber: 0,
    reasonCode: 0,
    evidenceNumber: args.evidenceNumber,
    dataHash: args.evidenceHash,
    supplier: ZERO_ADDRESS,
    nonce: args.nonce,
    expiry: args.expiry,
  }
}

/**
 * A change to the business's approved suppliers, as a signed action. `changeCount` is the lock's
 * `supplierChanges(supplier)` when the business signs.
 */
export function supplierListAction(args: {
  supplier: Address
  approve: boolean
  changeCount: bigint
  expiry: bigint
}): BusinessAction {
  return {
    action: args.approve ? 'approveSupplier' : 'removeSupplier',
    commitmentId: ZERO_HASH,
    side: 'buyer',
    reportNumber: 0,
    reasonCode: 0,
    evidenceNumber: 0,
    dataHash: ZERO_HASH,
    supplier: args.supplier,
    nonce: args.changeCount,
    expiry: args.expiry,
  }
}

export function supplierAuthorizationTypedData(a: SupplierAuthorization, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.SupplierAuthorization),
    types: SUPPLIER_AUTHORIZATION_TYPES,
    primaryType: 'SupplierAuthorization' as const,
    message: { ...a },
  }
}

export function humanApprovalTypedData(a: HumanApproval, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.HumanApproval),
    types: HUMAN_APPROVAL_TYPES,
    primaryType: 'HumanApproval' as const,
    message: { ...a },
  }
}

export function startReceiptTypedData(r: StartReceipt, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.StartReceipt),
    types: START_RECEIPT_TYPES,
    primaryType: 'StartReceipt' as const,
    message: { ...r, side: SIDE_CODES[r.side] },
  }
}

export function negotiationMoveTypedData(m: NegotiationMove, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.NegotiationMove),
    types: NEGOTIATION_MOVE_TYPES,
    primaryType: 'NegotiationMove' as const,
    message: { ...m, side: SIDE_CODES[m.side], kind: MOVE_KINDS[m.kind] },
  }
}

export function apiRequestTypedData(r: ApiRequest, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.ApiRequest),
    types: API_REQUEST_TYPES,
    primaryType: 'ApiRequest' as const,
    message: { ...r },
  }
}

export function timestampTypedData(t: Timestamp, d: AvowDomain) {
  return {
    domain: domain(d, MESSAGE_VERSIONS.Timestamp),
    types: TIMESTAMP_TYPES,
    primaryType: 'Timestamp' as const,
    message: { ...t },
  }
}

/**
 * The mandate's hash, bound into the agent key's authorization on Tempo as its witness. It
 * includes the domain, so a mandate for one lock or chain can't stand in for another.
 */
export function mandateHash(m: Mandate, d: AvowDomain): Hex {
  return hashMandateTypedData(mandateTypedData(m, d))
}

/** A mandate's typed data, under either table. */
export type MandateTypedData = ReturnType<typeof mandateTypedData>

/**
 * Whether a mandate's typed data is a version 2 replacement's, which carries `replaces` and no
 * price limit. A signer narrows on this and `isPriceTypedData` before signing.
 */
export const isReplacementTypedData = (
  td: MandateTypedData,
): td is Extract<MandateTypedData, { types: typeof MANDATE_REPLACEMENT_TYPES }> =>
  td.types === MANDATE_REPLACEMENT_TYPES

/** Whether a mandate's typed data is a version 3 mandate's, which carries a price limit. */
export const isPriceTypedData = (
  td: MandateTypedData,
): td is Extract<MandateTypedData, { types: typeof MANDATE_PRICE_TYPES }> =>
  td.types === MANDATE_PRICE_TYPES

/** Whether a mandate's typed data is a version 4 mandate's, which carries a limit over a period. */
export const isPeriodTypedData = (
  td: MandateTypedData,
): td is Extract<MandateTypedData, { types: typeof MANDATE_PERIOD_TYPES }> =>
  td.types === MANDATE_PERIOD_TYPES

/** Whether a mandate's typed data is a version 5 mandate's, which carries a price it asks above. */
export const isAskPriceTypedData = (
  td: MandateTypedData,
): td is Extract<MandateTypedData, { types: typeof MANDATE_ASK_PRICE_TYPES }> =>
  td.types === MANDATE_ASK_PRICE_TYPES

/**
 * The digest of a mandate's typed data under whichever table it signs with. Every branch makes
 * the same call, since viem types its argument by one table, so each has to see a single table.
 */
function hashMandateTypedData(td: MandateTypedData): Hex {
  if (isAskPriceTypedData(td)) return hashTypedData(td)
  if (isPeriodTypedData(td)) return hashTypedData(td)
  if (isPriceTypedData(td)) return hashTypedData(td)
  return isReplacementTypedData(td) ? hashTypedData(td) : hashTypedData(td)
}

export type AvowTypedData =
  | ReturnType<typeof mandateTypedData>
  | ReturnType<typeof termsAgreementTypedData>
  | ReturnType<typeof approvalTypedData>
  | ReturnType<typeof supplierAuthorizationTypedData>
  | ReturnType<typeof humanApprovalTypedData>
  | ReturnType<typeof startReceiptTypedData>
  | ReturnType<typeof negotiationMoveTypedData>
  | ReturnType<typeof apiRequestTypedData>
  | ReturnType<typeof timestampTypedData>
  | ReturnType<typeof acceptanceTypedData>
  | ReturnType<typeof reportTypedData>
  | ReturnType<typeof releaseConsentTypedData>
  | ReturnType<typeof evidenceTypedData>
  | ReturnType<typeof businessActionTypedData>
  | ReturnType<typeof supplierActionTypedData>
  | ReturnType<typeof approvalDecisionTypedData>
  | ReturnType<typeof sellerMandateTypedData>
  | ReturnType<typeof sellerKeyRevocationTypedData>
  | ReturnType<typeof sliceTypedData>
  | ReturnType<typeof sliceRevocationTypedData>
  | ReturnType<typeof setupApprovalTypedData>
  | ReturnType<typeof setupJoinTypedData>
  | ReturnType<typeof setupSigningKeyTypedData>
  | ReturnType<typeof tenderNoticeTypedData>
  | ReturnType<typeof auctionNoticeTypedData>
  | ReturnType<typeof sealedBidTypedData>
  | ReturnType<typeof auctionAwardTypedData>
  | ReturnType<typeof firmQuoteTypedData>
  | ReturnType<typeof firmQuoteOptInTypedData>

export type MessageType = AvowTypedData['primaryType']

// Every message type has a version, and no version names a type that doesn't exist.
const _everyTypeVersioned: { readonly [T in MessageType]: string } = MESSAGE_VERSIONS
const _noUnknownTypes: {
  readonly [T in keyof typeof MESSAGE_VERSIONS]: T extends MessageType ? string : never
} = MESSAGE_VERSIONS
void _everyTypeVersioned
void _noUnknownTypes

/** The field names one struct of a type table lists. */
type FieldNames<Fields extends readonly { readonly name: string }[]> = Fields[number]['name']

/**
 * `true` when an interface's keys and a table's field names are the same set. Otherwise it names
 * the fields each side lacks, so a build that fails says which field is missing where.
 */
type SameFields<Keys extends PropertyKey, Names extends PropertyKey> = [
  Exclude<Keys, Names>,
  Exclude<Names, Keys>,
] extends [never, never]
  ? true
  : { notInTable: Exclude<Keys, Names>; notInInterface: Exclude<Names, Keys> }

/**
 * Each signed message's interface against its type table, and each struct a message nests, field
 * for field in both directions. viem encodes only the fields a table lists, so a field added to an
 * interface alone would travel unsigned, and the build fails here instead. A mandate's approval
 * rule, a buyer's or a seller's, is the one field a table writes as two, its kind as `approvalRule`
 * and the amount of an `above` rule as `approvalAbove`.
 */
interface InterfacesMatchTables {
  TenderNotice: SameFields<keyof TenderNotice, FieldNames<typeof TENDER_NOTICE_TYPES.TenderNotice>>
  AuctionNotice: SameFields<
    keyof AuctionNotice,
    FieldNames<typeof AUCTION_NOTICE_TYPES.AuctionNotice>
  >
  SealedBid: SameFields<keyof SealedBid, FieldNames<typeof SEALED_BID_TYPES.SealedBid>>
  AuctionAward: SameFields<keyof AuctionAward, FieldNames<typeof AUCTION_AWARD_TYPES.AuctionAward>>
  FirmQuote: SameFields<keyof FirmQuote, FieldNames<typeof FIRM_QUOTE_TYPES.FirmQuote>>
  FirmQuoteOptIn: SameFields<
    keyof FirmQuoteOptIn,
    FieldNames<typeof FIRM_QUOTE_OPT_IN_TYPES.FirmQuoteOptIn>
  >
  SetupApproval: SameFields<
    keyof SetupApproval,
    FieldNames<typeof SETUP_APPROVAL_BOOKING_TYPES.SetupApproval>
  >
  SetupJoin: SameFields<keyof SetupJoin, FieldNames<typeof SETUP_JOIN_TYPES.SetupJoin>>
  SetupSigningKey: SameFields<
    keyof ReturnType<typeof setupSigningKeyTypedData>['message'],
    FieldNames<typeof SETUP_SIGNING_KEY_TYPES.SetupSigningKey>
  >
  ApprovalDecision: SameFields<
    keyof ReturnType<typeof approvalDecisionTypedData>['message'],
    FieldNames<typeof APPROVAL_DECISION_TYPES.ApprovalDecision>
  >
  Mandate: SameFields<
    keyof ReplacementMandate | 'approvalAbove',
    FieldNames<typeof MANDATE_ASK_PRICE_TYPES.Mandate>
  >
  PeriodMandate: SameFields<
    Exclude<keyof ReplacementMandate, 'approvalAbovePrice'> | 'approvalAbove',
    FieldNames<typeof MANDATE_PERIOD_TYPES.Mandate>
  >
  PricedMandate: SameFields<
    Exclude<keyof ReplacementMandate, 'pricePeriodLimit' | 'approvalAbovePrice'> | 'approvalAbove',
    FieldNames<typeof MANDATE_PRICE_TYPES.Mandate>
  >
  ReplacementMandate: SameFields<
    | Exclude<
        keyof ReplacementMandate,
        'priceCapPerCommitment' | 'pricePeriodLimit' | 'approvalAbovePrice'
      >
    | 'approvalAbove',
    FieldNames<typeof MANDATE_REPLACEMENT_TYPES.Mandate>
  >
  FirstMandate: SameFields<
    | Exclude<
        keyof MandateFields,
        'priceCapPerCommitment' | 'pricePeriodLimit' | 'approvalAbovePrice'
      >
    | 'approvalAbove',
    FieldNames<typeof MANDATE_TYPES.Mandate>
  >
  PricePeriodLimit: SameFields<
    keyof PricePeriodLimit,
    FieldNames<typeof MANDATE_PERIOD_TYPES.PricePeriodLimit>
  >
  PaymentLimit: SameFields<keyof PaymentLimit, FieldNames<typeof MANDATE_TYPES.PaymentLimit>>
  SellerMandate: SameFields<
    keyof SellerMandate | 'approvalAbove',
    FieldNames<typeof SELLER_MANDATE_TYPES.SellerMandate>
  >
  SellingLimit: SameFields<keyof SellingLimit, FieldNames<typeof SELLER_MANDATE_TYPES.SellingLimit>>
  SellerKeyRevocation: SameFields<
    keyof SellerKeyRevocation,
    FieldNames<typeof SELLER_KEY_REVOCATION_TYPES.SellerKeyRevocation>
  >
  Slice: SameFields<keyof Slice | 'approvalAbove', FieldNames<typeof SLICE_TYPES.Slice>>
  SlicePaymentLimit: SameFields<keyof PaymentLimit, FieldNames<typeof SLICE_TYPES.PaymentLimit>>
  SlicePricePeriodLimit: SameFields<
    keyof PricePeriodLimit,
    FieldNames<typeof SLICE_TYPES.PricePeriodLimit>
  >
  SliceRevocation: SameFields<
    keyof SliceRevocation,
    FieldNames<typeof SLICE_REVOCATION_TYPES.SliceRevocation>
  >
  TermsAgreement: SameFields<
    keyof TermsAgreement,
    FieldNames<typeof TERMS_AGREEMENT_SELLER_TYPES.TermsAgreement>
  >
  Approval: SameFields<keyof Approval, FieldNames<typeof APPROVAL_TYPES.Approval>>
  Charge: SameFields<keyof Charge, FieldNames<typeof APPROVAL_TYPES.Charge>>
  SupplierAuthorization: SameFields<
    keyof SupplierAuthorization,
    FieldNames<typeof SUPPLIER_AUTHORIZATION_TYPES.SupplierAuthorization>
  >
  HumanApproval: SameFields<
    keyof HumanApproval,
    FieldNames<typeof HUMAN_APPROVAL_TYPES.HumanApproval>
  >
  StartReceipt: SameFields<keyof StartReceipt, FieldNames<typeof START_RECEIPT_TYPES.StartReceipt>>
  NegotiationMove: SameFields<
    keyof NegotiationMove,
    FieldNames<typeof NEGOTIATION_MOVE_TYPES.NegotiationMove>
  >
  ApiRequest: SameFields<keyof ApiRequest, FieldNames<typeof API_REQUEST_TYPES.ApiRequest>>
  Timestamp: SameFields<keyof Timestamp, FieldNames<typeof TIMESTAMP_TYPES.Timestamp>>
  Acceptance: SameFields<keyof Acceptance, FieldNames<typeof ACCEPTANCE_TYPES.Acceptance>>
  Report: SameFields<keyof ChargeReport, FieldNames<typeof REPORT_TYPES.Report>>
  ReleaseConsent: SameFields<
    keyof ReleaseConsent,
    FieldNames<typeof RELEASE_CONSENT_TYPES.ReleaseConsent>
  >
  Evidence: SameFields<keyof SupplierEvidence, FieldNames<typeof EVIDENCE_TYPES.Evidence>>
  BusinessAction: SameFields<
    keyof BusinessAction,
    FieldNames<typeof BUSINESS_ACTION_TYPES.BusinessAction>
  >
  SupplierAction: SameFields<
    keyof SupplierAction,
    FieldNames<typeof SUPPLIER_ACTION_TYPES.SupplierAction>
  >
}
const _interfacesMatchTables: InterfacesMatchTables = {
  TenderNotice: true,
  AuctionNotice: true,
  SealedBid: true,
  AuctionAward: true,
  FirmQuote: true,
  FirmQuoteOptIn: true,
  SetupApproval: true,
  SetupJoin: true,
  SetupSigningKey: true,
  ApprovalDecision: true,
  Mandate: true,
  PeriodMandate: true,
  PricedMandate: true,
  ReplacementMandate: true,
  PricePeriodLimit: true,
  FirstMandate: true,
  PaymentLimit: true,
  SellerMandate: true,
  SellingLimit: true,
  SellerKeyRevocation: true,
  Slice: true,
  SlicePaymentLimit: true,
  SlicePricePeriodLimit: true,
  SliceRevocation: true,
  TermsAgreement: true,
  Approval: true,
  Charge: true,
  SupplierAuthorization: true,
  HumanApproval: true,
  StartReceipt: true,
  NegotiationMove: true,
  ApiRequest: true,
  Timestamp: true,
  Acceptance: true,
  Report: true,
  ReleaseConsent: true,
  Evidence: true,
  BusinessAction: true,
  SupplierAction: true,
}
// No message type goes unchecked, so a new one needs its line above.
const _everyMessageChecked: [Exclude<MessageType, keyof InterfacesMatchTables>] extends [never]
  ? true
  : Exclude<MessageType, keyof InterfacesMatchTables> = true
void _interfacesMatchTables
void _everyMessageChecked

/** The EIP-712 digest a signer signs. */
export function digestOf(td: AvowTypedData): Hex {
  switch (td.primaryType) {
    case 'Mandate':
      return hashMandateTypedData(td)
    case 'TermsAgreement':
      return hashAgreementTypedData(td)
    case 'Approval':
      return hashTypedData(td)
    case 'SupplierAuthorization':
      return hashTypedData(td)
    case 'HumanApproval':
      return hashTypedData(td)
    case 'StartReceipt':
      return hashTypedData(td)
    case 'NegotiationMove':
      return hashTypedData(td)
    case 'ApiRequest':
      return hashTypedData(td)
    case 'Timestamp':
      return hashTypedData(td)
    case 'Acceptance':
      return hashTypedData(td)
    case 'Report':
      return hashTypedData(td)
    case 'ReleaseConsent':
      return hashTypedData(td)
    case 'Evidence':
      return hashTypedData(td)
    case 'BusinessAction':
      return hashTypedData(td)
    case 'SupplierAction':
      return hashTypedData(td)
    case 'ApprovalDecision':
      return hashTypedData(td)
    case 'SellerMandate':
      return hashTypedData(td)
    case 'SellerKeyRevocation':
      return hashTypedData(td)
    case 'Slice':
      return hashTypedData(td)
    case 'SliceRevocation':
      return hashTypedData(td)
    case 'SetupApproval':
      return hashSetupApprovalTypedData(td)
    case 'SetupJoin':
      return hashTypedData(td)
    case 'SetupSigningKey':
      return hashTypedData(td)
    case 'TenderNotice':
      return hashTypedData(td)
    case 'AuctionNotice':
      return hashTypedData(td)
    case 'SealedBid':
      return hashTypedData(td)
    case 'AuctionAward':
      return hashTypedData(td)
    case 'FirmQuote':
      return hashTypedData(td)
    case 'FirmQuoteOptIn':
      return hashTypedData(td)
  }
}

/**
 * Checks a signature over a digest. The default recovers a secp256k1 signer. A passkey or an
 * admin key signing for a Tempo account goes through the keychain's verifier instead, so callers
 * that accept those pass their own check.
 */
export type SignatureCheck = (args: {
  signer: Address
  digest: Hex
  signature: Hex
}) => Promise<boolean>

export async function isSignedBy(
  typedData: AvowTypedData,
  signature: Hex,
  signer: Address,
  check?: SignatureCheck,
): Promise<boolean> {
  let digest: Hex
  try {
    digest = digestOf(typedData)
  } catch {
    // A value EIP-712 can't encode, such as a time above uint64, signs nothing.
    return false
  }
  // Only a plain true passes, so a check that answers with anything else signs nothing.
  if (check) return (await check({ signer, digest, signature })) === true
  try {
    const recovered = await recoverAddress({ hash: digest, signature })
    return isAddressEqual(recovered, signer)
  } catch {
    return false
  }
}

/**
 * How a signed message travels as data. Its version, chain and lock make up the EIP-712 domain, and
 * `schemaVersion` is the message type's own version (`MESSAGE_VERSIONS`).
 */
export interface Signed<T> {
  type: MessageType
  schemaVersion: string
  chainId: number
  lock: Address
  message: T
  signature: Hex
}

/**
 * A terms agreement both sides signed. The buyer's agent key and the supplier's signing key each
 * sign the same EIP-712 message, so it travels with two signatures in place of one.
 */
export type SignedAgreement = Omit<Signed<TermsAgreement>, 'signature'> & {
  /** The buyer's agent key, signing under its mandate. */
  buyerSignature: Hex
  /** The supplier's signing key. */
  supplierSignature: Hex
}

/**
 * Checks a signed message's envelope before its signature. The lock is checked when the reader
 * already knows it, and a supplier who learns the lock from the message checks it on-chain.
 */
export function checkEnvelope(
  env: Pick<Signed<unknown>, 'type' | 'schemaVersion' | 'chainId' | 'lock'>,
  expected: { type: MessageType; chainId: number; lock?: Address },
): ReasonCode | null {
  // The type is checked first, so the version lookup only ever sees a type this code names.
  if (env.type !== expected.type) return 'message.schema_unknown'
  if (!isSupportedMessageVersion(env.type, env.schemaVersion)) return 'message.schema_unknown'
  if (env.chainId !== expected.chainId) return 'message.wrong_chain'
  if (expected.lock && !isAddressEqual(env.lock, expected.lock)) return 'message.wrong_contract'
  return null
}

/**
 * A replay guard's key for one exact message: its type and EIP-712 digest. The digest covers the
 * chain, the lock, the commitment and every field, so two different messages never share a key,
 * whatever nonces their signers chose.
 */
export function messageKey(td: AvowTypedData): string {
  return `${td.primaryType}:${digestOf(td)}`
}

/** A replay guard's key for something a commitment may have only once, such as an authorization. */
export function commitmentKey(type: MessageType, d: AvowDomain, commitmentId: Hex): string {
  return `${type}:${d.chainId}:${d.verifyingContract.toLowerCase()}:${commitmentId.toLowerCase()}`
}

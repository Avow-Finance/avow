/** The EIP-712 domain name of every Avow message. */
export const DOMAIN_NAME = 'Avow'

/**
 * The domain version of every message a lock checks. The lock's code fixes it and a lock can't be
 * upgraded, so it changes only with a new lock.
 */
export const LOCK_MESSAGE_VERSION = '1'

/**
 * Each message type's EIP-712 domain version. The messages a lock checks share the lock's version.
 * Each message the lock never sees has its own, so it can change without the others and without a
 * new lock. The terms carry their own version inside the terms hash.
 */
export const MESSAGE_VERSIONS = {
  Approval: LOCK_MESSAGE_VERSION,
  Acceptance: LOCK_MESSAGE_VERSION,
  Report: LOCK_MESSAGE_VERSION,
  ReleaseConsent: LOCK_MESSAGE_VERSION,
  Evidence: LOCK_MESSAGE_VERSION,
  BusinessAction: LOCK_MESSAGE_VERSION,
  SupplierAction: LOCK_MESSAGE_VERSION,
  Mandate: '1',
  SellerMandate: '1',
  SellerKeyRevocation: '1',
  Slice: '1',
  SliceRevocation: '1',
  TermsAgreement: '1',
  SupplierAuthorization: '1',
  HumanApproval: '1',
  StartReceipt: '1',
  NegotiationMove: '1',
  ApiRequest: '1',
  Timestamp: '1',
  ApprovalDecision: '1',
  SetupApproval: '1',
  SetupJoin: '1',
  SetupSigningKey: '1',
  TenderNotice: '1',
  AuctionNotice: '1',
  SealedBid: '1',
  AuctionAward: '1',
  FirmQuote: '1',
  FirmQuoteOptIn: '1',
} as const

/**
 * The domain version of a mandate that replaces another, which carries `replaces`. A first mandate
 * keeps version 1 byte for byte, so a reader that knows only version 1 still checks every agent
 * whose limits were never changed.
 */
export const MANDATE_REPLACEMENT_VERSION = '2'

/**
 * The domain version of a mandate that limits the price of one commitment, first or replacement.
 * It carries `priceCapPerCommitment`, and `replaces` as the zero hash for a first mandate. A
 * mandate with no price limit keeps version 1 or 2 byte for byte, so it reads as one with no limit
 * on the price, and every agent enrolled before the limit existed keeps working.
 */
export const MANDATE_PRICE_VERSION = '3'

/**
 * The domain version of a mandate that limits the prices an agent commits within a rolling window,
 * first or replacement, with or without a price limit for one commitment. It carries
 * `priceCapPerCommitment`, zero when the mandate has none, `pricePeriodLimit`, and `replaces` as
 * the zero hash for a first mandate. A mandate without a period limit signs at version 1, 2 or 3
 * exactly as before.
 */
export const MANDATE_PERIOD_VERSION = '4'

/**
 * The domain version of a mandate that asks a person about a booking priced above an amount, first
 * or replacement, with or without a price limit or a limit over a period. It carries
 * `priceCapPerCommitment` and `pricePeriodLimit`, each zero when the mandate has none,
 * `approvalAbovePrice`, and `replaces` as the zero hash for a first mandate. A mandate without the
 * rule signs at version 1, 2, 3 or 4 exactly as before, and a reader from before the rule refuses
 * this version rather than read a mandate that asks as one that doesn't.
 */
export const MANDATE_ASK_PRICE_VERSION = '5'

/**
 * The domain version of a terms agreement that names the seller's mandate the supplier's agent
 * agreed under. An agreement that names none keeps version 1 byte for byte, so every sale made
 * under no seller's mandate signs and reads exactly as before.
 */
export const TERMS_AGREEMENT_SELLER_VERSION = '2'

/**
 * The domain version of a seller's mandate that lets its agent move terms when it bargains, which
 * names at least one in `negotiable`. A mandate that names none keeps version 1 byte for byte, so
 * every selling agent's limits signed before bargaining read and hash exactly as before.
 */
export const SELLER_MANDATE_NEGOTIABLE_VERSION = '2'

/**
 * The domain version of a decision on a request to approve one booking, a kind version 1 never
 * named. A decision on any other kind keeps version 1 byte for byte.
 */
export const APPROVAL_DECISION_BOOKING_VERSION = '2'

/**
 * The version a decision on a change to a buyer's mandate signs at. The kind is newer than every
 * reader of version 1 or 2, so a decision on one signs where none of them takes it.
 */
export const APPROVAL_DECISION_MANDATE_CHANGE_VERSION = '3'

/**
 * The domain version of a setup's approval that binds the one booking the setup approves, by the
 * digest of its `HumanApproval`, so the one passkey touch that approves the setup approves the
 * booking too. An approval that binds none keeps version 1 byte for byte, so every setup approved
 * before the field, with a booking's approval signed on its own, reads and hashes as before.
 */
export const SETUP_APPROVAL_BOOKING_VERSION = '2'

type VersionedType = keyof typeof MESSAGE_VERSIONS

/** The domain versions this package reads for each message type. */
export const SUPPORTED_MESSAGE_VERSIONS: { readonly [T in VersionedType]: readonly string[] } = {
  Approval: [MESSAGE_VERSIONS.Approval],
  Acceptance: [MESSAGE_VERSIONS.Acceptance],
  Report: [MESSAGE_VERSIONS.Report],
  ReleaseConsent: [MESSAGE_VERSIONS.ReleaseConsent],
  Evidence: [MESSAGE_VERSIONS.Evidence],
  BusinessAction: [MESSAGE_VERSIONS.BusinessAction],
  SupplierAction: [MESSAGE_VERSIONS.SupplierAction],
  Mandate: [
    MESSAGE_VERSIONS.Mandate,
    MANDATE_REPLACEMENT_VERSION,
    MANDATE_PRICE_VERSION,
    MANDATE_PERIOD_VERSION,
    MANDATE_ASK_PRICE_VERSION,
  ],
  SellerMandate: [MESSAGE_VERSIONS.SellerMandate, SELLER_MANDATE_NEGOTIABLE_VERSION],
  SellerKeyRevocation: [MESSAGE_VERSIONS.SellerKeyRevocation],
  Slice: [MESSAGE_VERSIONS.Slice],
  SliceRevocation: [MESSAGE_VERSIONS.SliceRevocation],
  TermsAgreement: [MESSAGE_VERSIONS.TermsAgreement, TERMS_AGREEMENT_SELLER_VERSION],
  SupplierAuthorization: [MESSAGE_VERSIONS.SupplierAuthorization],
  HumanApproval: [MESSAGE_VERSIONS.HumanApproval],
  StartReceipt: [MESSAGE_VERSIONS.StartReceipt],
  NegotiationMove: [MESSAGE_VERSIONS.NegotiationMove],
  ApiRequest: [MESSAGE_VERSIONS.ApiRequest],
  Timestamp: [MESSAGE_VERSIONS.Timestamp],
  ApprovalDecision: [
    MESSAGE_VERSIONS.ApprovalDecision,
    APPROVAL_DECISION_BOOKING_VERSION,
    APPROVAL_DECISION_MANDATE_CHANGE_VERSION,
  ],
  SetupApproval: [MESSAGE_VERSIONS.SetupApproval, SETUP_APPROVAL_BOOKING_VERSION],
  SetupJoin: [MESSAGE_VERSIONS.SetupJoin],
  SetupSigningKey: [MESSAGE_VERSIONS.SetupSigningKey],
  TenderNotice: [MESSAGE_VERSIONS.TenderNotice],
  AuctionNotice: [MESSAGE_VERSIONS.AuctionNotice],
  SealedBid: [MESSAGE_VERSIONS.SealedBid],
  AuctionAward: [MESSAGE_VERSIONS.AuctionAward],
  FirmQuote: [MESSAGE_VERSIONS.FirmQuote],
  FirmQuoteOptIn: [MESSAGE_VERSIONS.FirmQuoteOptIn],
}

/**
 * Whether this package reads a message of this type at this domain version. The type comes from
 * whoever sent the message, so only the table's own keys count, never a name every object inherits
 * such as `constructor`.
 */
export function isSupportedMessageVersion(type: string, version: string): boolean {
  if (!Object.hasOwn(SUPPORTED_MESSAGE_VERSIONS, type)) return false
  return SUPPORTED_MESSAGE_VERSIONS[type as VersionedType].includes(version)
}

/**
 * The version of a stored commitment record. Version 2 added the references a record cites.
 * Version 3 gave a reserve that went back at its release date its own kind of outcome, which
 * versions 1 and 2 recorded as kept, as they did the supplier's consent. A version 1 or 2 record
 * reads as version 3, citing nothing when it's version 1. One that ended as kept stays version 2,
 * so writing it back keeps its meaning. The record's terms carry their own version.
 */
export const COMMITMENT_RECORD_VERSION = '3'

/**
 * The version of the mandate check in `checkMandate`, recorded on every decision. Version 2 holds a
 * commitment's price to the mandate's price limit, when it has one. Version 3 holds what the agent
 * committed within the mandate's rolling window, with this commitment, to its limit over a period.
 * Version 4 hands a booking priced above the mandate's `approvalAbovePrice` to a person.
 */
export const POLICY_VERSION = 'mandate-check/4'

/** The version of the seller's mandate check in `checkSellerMandate`, for a decision to record. */
export const SELLER_POLICY_VERSION = 'seller-mandate-check/1'

/**
 * The version of a commitment event, the notice of one change in a commitment's life. An event is
 * no signed message and no lock checks it, so it has a version of its own. A reader refuses any
 * other version. The version changes only when a code that exists changes, in what it means or in
 * the fields it carries, or when the slot or the hash is derived another way. A new code takes no
 * new version, since a reader refuses an event whose code it doesn't know and reads on.
 */
export const COMMITMENT_EVENT_VERSION = '1'

/**
 * The schema version of a listing of a job offer, in the body that lists it and in Avow's answer,
 * as their `schemaVersion`. A listing of a service is version 1 and carries no `schemaVersion`, so
 * it reads and writes byte for byte as it did before jobs listed.
 */
export const OFFER_LISTING_JOB_VERSION = 2

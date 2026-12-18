import {
  type AuctionAward,
  type AuctionCheckBase,
  type AuctionNotice,
  type AuctionRead,
  type AvowDomain,
  auctionTimes,
  awardDigest,
  type BidReceipt,
  type BidSubmission,
  bidDigest,
  biddingProblem,
  bidMandateCheck,
  bidProblem,
  clearingVersion,
  isJobOfferVersion,
  MESSAGE_VERSIONS,
  type NegotiationMove,
  noticeDomain,
  noticePoster,
  noticeUnits,
  type OfferSpec,
  offerSpecHash,
  offerVersionId,
  openBidsProblem,
  type Parsed,
  parseAuctionRead,
  parseAwardDeclined,
  parseBidReceipt,
  parsePostedNoticeAnswer,
  parseTenderInvites,
  postedNoticeProblem,
  postedOf,
  type ReasonCode,
  SANDBOX_PATHS,
  type SealedBid,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type Signed,
  type SignedNotice,
  type SupplierProfile,
  serviceOfferTerms,
  signedByPoster,
  signedNoticeDigest,
  type TenderInvite,
  type TenderNotice,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual, toHex } from 'viem'
import type { AgentKey } from '../agent.js'
import { AvowApiError, routeAbsent } from '../http.js'
import { type BidPreflight, type SandboxAgent, sandboxAgent } from './agent.js'
import {
  forgetAuction,
  type KeptAuction,
  type KeptBid,
  keepFirst,
  keepReceipt,
  keptAuction,
  keptAuctions,
} from './auction-kept.js'
import { type AuctionOutcome, readOutcome } from './auction-reading.js'
import { type MailboxOptions, mailboxContext, systemClock } from './mailbox-context.js'
import { publishedOffers } from './published-offers.js'
import { holdOffer, mandateToHold, type SellerStanding, saleCheckBeside } from './seller-mandate.js'
import { sellerStandingOf } from './seller-mandate-read.js'
import { ledgerOfSale } from './seller-sales.js'
import { type AwardOrderSeen, type SandboxServices, sandboxServices } from './services.js'
import type { SandboxStore } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { keptAwardOrders, type ThreadBuyStep } from './thread-buying.js'

/**
 * Sealed auctions through Avow's sandbox, from an agent's side. A buyer's agent posts a tender for
 * a quantity of one item and invites suppliers by business id, and a selling agent posts an
 * auction of units of an offer version it publishes. Each bidder signs one sealed bid with its own
 * key: a supplier's signing key on a tender, and a buyer's agent key on an auction.
 *
 * Every bid is held to the bidder's own mandate with the spec's `bidMandateCheck` before it's
 * signed, and a bid either check refuses is never signed or sent. Every notice and bid is kept in
 * `.avow` before it's sent, and everything read back from Avow is checked before it's trusted, as
 * `auction-reading.ts` says.
 *
 * Avow opens the bids at the close, ranks them and checks both sides' mandates as they stand then,
 * and the first bid that passes wins. No call here awards, declines for a person or picks a bid,
 * and none approves a request or widens a limit. An award approves nothing either.
 *
 * Once an award stands for this agent's key, `orderAward` places the one thread order it lets
 * through, at the award's terms and naming it by `awardHash`, after replaying the award as
 * `outcome` does and holding the order to the agent's own mandate, and funds it once the supplier
 * agrees. Avow approves its reserve only while the award stands, and the lock and the keychain hold
 * it as they hold any, so the order ends as an ordinary commitment once the supplier accepts on the
 * buyer's lock. The winning bidder can instead hand the award on with `declineAward`, its own
 * choice about its own award, which Avow carries out at once.
 */

/** What a sandbox with no auction routes is told, whichever call found out. */
export const AUCTIONS_UNSERVED = "This Avow sandbox doesn't carry auctions yet."

/** Which of the folder's keys signs a request: the agent's enrolled key or its signing key. */
export type AuctionSide = 'agent' | 'supplier'

/** Why the agent's own side signed and sent nothing, and the code that names it. */
export class AuctionRefusal extends Error {
  readonly reason: ReasonCode
  /** Which check refused: the notice's rules, the agent's own mandate, or the bids it holds. */
  readonly by: 'notice' | 'mandate' | 'bids'
  constructor(reason: ReasonCode, by: AuctionRefusal['by'], detail: string) {
    super(`${detail} (${reason}). Nothing was signed or sent.`)
    this.name = 'AuctionRefusal'
    this.reason = reason
    this.by = by
  }
}

/**
 * Avow takes no new bid from this agent's key until `retryAt`, since two awards its bids won first
 * lapsed within a day of each other. Nothing was taken, and the bid stays unsent.
 */
export class BidderCooldown extends Error {
  readonly retryAt: bigint
  constructor(retryAt: bigint) {
    super(
      `Avow takes no new bid from this key until ${new Date(Number(retryAt) * 1000).toISOString()}, since two first awards its bids won lapsed within a day of each other. Nothing was bid.`,
    )
    this.name = 'BidderCooldown'
    this.retryAt = retryAt
  }
}

/** A tender as its buyer's agent writes it, before its business, key and times are named. */
export interface TenderDraft {
  /** The item, in the buyer's words, which a winning offer version names exactly. */
  item: string
  quantity: number
  /** The latest delivery, in unix seconds. */
  deliverBy: bigint
  /** The suppliers invited to bid, by business id. */
  suppliers: readonly string[]
  /** The most the buyer will pay for the whole quantity, in micros, shown to every bidder. */
  ceiling?: bigint | null
  /** The spec every bid's offer version carries exactly, or none. */
  spec?: OfferSpec | null
  /** How long the tender takes bids for, in seconds, 30 minutes when left out. */
  openFor?: bigint
}

/** An auction as its selling agent writes it, of an offer version this folder publishes. */
export interface AuctionDraft {
  /** The id of the service offer version auctioned. */
  offer: Hex
  units: number
  /** The lowest unit price a bid may name, in micros. */
  floor: bigint
  openFor?: bigint
}

/** A bid as an agent places it: a unit price on an auction, or an offer version on a tender. */
export type BidInput =
  | { noticeHash: Hex; unitPrice: bigint }
  | {
      noticeHash: Hex
      /** The id of the service offer version this folder publishes that the bid names. */
      offer: Hex
    }

/** What every auction call uses, which `sandboxAuctions` hands in and a test replaces. */
export interface AuctionDeps {
  businessId: string
  store: SandboxStore
  chainId: number
  /** The chain and the business's own lock, which every request to Avow signs under. */
  domain: AvowDomain
  settlement: ServiceSettlement
  agentKey: Pick<AgentKey, 'sign' | 'accessKeyAddress'>
  /** The folder's signing key, which throws when the agent was connected without `--sell`. */
  signing(): { address: Address; sign(p: { hash: Hex }): Promise<Hex> }
  /** Sends a request signed by one of the folder's keys under the business's lock. */
  request<T>(
    side: AuctionSide,
    path: string,
    body: unknown,
    read: (json: unknown) => Parsed<T>,
  ): Promise<T>
  /** The service offer versions this folder publishes. */
  published(): Promise<readonly ServiceOfferVersion[]>
  sellerStanding(): Promise<SellerStanding>
  /** The buyer's mandate on a bid, as `SandboxAgent.checkBid` answers it. */
  checkBuyerBid(base: AuctionCheckBase): Promise<BidPreflight>
  /** A sandbox supplier as Avow registered it, or null for none. */
  supplierProfile(businessId: string): Promise<SupplierProfile | null>
  /** Orders under an award and sees the order through, as `sandboxServices` does. */
  orderUnderAward: SandboxServices['orderUnderAward']
  /** What ordering under an award would do, with nothing signed or sent. */
  checkUnderAward: SandboxServices['checkUnderAward']
  now(): bigint
}

/** How far ordering under an award got, with the award it was ordered under. */
export interface AwardOrdered extends AwardOrderSeen {
  noticeHash: Hex
  /** The award ordered under, replayed as `outcome` replays it. */
  award: Signed<AuctionAward>
  awardHash: Hex
  /** What the award lets this agent order, built from the notice and the winning bid. */
  version: ServiceOfferVersion
}

/** What declining an award did: Avow ended it, so the next read makes the next round. */
export interface AwardDeclinedHere {
  noticeHash: Hex
  award: Signed<AuctionAward>
  awardHash: Hex
}

/** What a check of a bid answers: the bid a run would sign, or the one the folder already keeps. */
export type BidCheck =
  | { kept: false; bid: SealedBid }
  | {
      kept: true
      bid: SealedBid
      /** Whether Avow's receipt for the kept bid is in the folder. A run sends one without it again. */
      received: boolean
    }

/**
 * What a check's own read of a notice showed of its newest award, as the signed award states it.
 * A read after the close is what makes Avow's award, by whoever reads first, so a check that reads
 * says when the award was made and until when its window runs, and never whose read made it.
 */
export interface AwardRead {
  /** When Avow made the award, as the award says. */
  awardedAt: bigint
  /** When the award lapses, as the award says, which the notice's horizon can cut short. */
  expiresAt: bigint
  /** Whether the award still stands with its window open, so its winner's time is running. */
  windowRunning: boolean
}

/**
 * What the read behind a refused check showed of the newest award, or null when it showed none
 * or the refusal came before any read. `checkAwardOrder` puts it on the refusal it throws, as
 * `awardRead`, since a refusal still follows a read that may have made the award.
 */
export function awardReadBefore(error: unknown): AwardRead | null {
  const read = (error as { awardRead?: Partial<AwardRead> } | null)?.awardRead
  return read &&
    typeof read.awardedAt === 'bigint' &&
    typeof read.expiresAt === 'bigint' &&
    typeof read.windowRunning === 'boolean'
    ? (read as AwardRead)
    : null
}

/**
 * Whether a check refused after it read a notice Avow answered as closed. Avow settles a closed
 * notice on any reader's read, so such a read may have made its award, for whoever it names.
 * `checkBid` and `bid` mark the refusal they throw, as `readAfterClose`.
 */
export const readAfterClose = (error: unknown): boolean =>
  (error as { readAfterClose?: unknown } | null)?.readAfterClose === true

/** What a check of ordering under an award answers, with nothing signed, kept or sent. */
export type AwardOrderCheck = {
  noticeHash: Hex
  award: Signed<AuctionAward>
  awardHash: Hex
  /** What this check's read of the notice showed of that award. */
  read: AwardRead
  /** What the award lets this agent order, built from the notice and the winning bid. */
  version: ServiceOfferVersion
} & (
  | {
      /** The order this folder already opened under the award, which a run carries on. */
      opened: string
    }
  | {
      /** The opening proposal a run would sign, after every check passed. */
      proposal: NegotiationMove
    }
)

const random = (bytes: number): Hex => toHex(crypto.getRandomValues(new Uint8Array(bytes)))
const lower = <T extends string>(v: T) => v.toLowerCase() as T

/** Who reads a notice for its role: the key that posted it, or the key that bids on it. */
const sideFor = (kind: SignedNotice['kind'], role: KeptAuction['role']): AuctionSide =>
  (kind === 'tender') === (role === 'poster') ? 'agent' : 'supplier'

export function auctionCalls(deps: AuctionDeps) {
  const { store, chainId } = deps

  /** A request, with a sandbox that carries no auctions said plainly. */
  async function ask<T>(
    side: AuctionSide,
    path: string,
    body: unknown,
    read: (json: unknown) => Parsed<T>,
  ): Promise<T> {
    try {
      return await deps.request(side, path, body, read)
    } catch (error) {
      if (routeAbsent(error)) throw new Error(AUCTIONS_UNSERVED)
      if (error instanceof AvowApiError && error.cooldownEndsAt !== null) {
        throw new BidderCooldown(error.cooldownEndsAt)
      }
      throw error
    }
  }

  /** Sends a notice the folder keeps. Avow answers an identical repeat with the one it holds. */
  async function sendNotice(kept: KeptAuction): Promise<KeptAuction> {
    const side = sideFor(kept.notice.kind, 'poster')
    try {
      await ask(side, SANDBOX_PATHS.auctionNotices, kept.notice, (json) =>
        parsePostedNoticeAnswer(json, kept.notice),
      )
      return kept
    } catch (error) {
      if (!(error instanceof AvowApiError) || error.definite) {
        await forgetAuction(store, chainId, kept)
      }
      throw error
    }
  }

  /** Signs a notice under the business's lock, keeps it, and sends it. */
  async function post(signed: SignedNotice): Promise<KeptAuction> {
    const problem = postedNoticeProblem(postedOf(signed))
    if (problem) throw new AuctionRefusal(problem, 'notice', "The notice isn't one Avow takes")
    const kept: KeptAuction = {
      role: 'poster',
      noticeHash: signedNoticeDigest(signed),
      notice: signed,
    }
    // Kept before it's sent, so a send that ends with no answer goes again unchanged.
    await keepFirst(store, chainId, kept)
    return sendNotice(kept)
  }

  const envelope = <T>(type: Signed<T>['type'], domain: AvowDomain, message: T, signature: Hex) =>
    ({
      type,
      schemaVersion: MESSAGE_VERSIONS[type],
      chainId: domain.chainId,
      lock: domain.verifyingContract,
      message,
      signature: lower(signature),
    }) satisfies Signed<T>

  /**
   * Posts a tender from the agent's enrolled key, inviting the suppliers named to bid a whole
   * fixed-price offer version each. Posting checks no mandate, since a tender commits the buyer to
   * nothing until the award, which checks the buyer's mandate on each bid as it stands then.
   */
  async function postTender(t: TenderDraft): Promise<KeptAuction> {
    const posted = tenderToPost(t)
    const signature = await deps.agentKey.sign({
      hash: signedNoticeDigest({
        kind: 'tender',
        notice: envelope('TenderNotice', deps.domain, posted.notice, '0x'),
        spec: posted.spec,
      }),
      raw: true,
    })
    return post({
      kind: 'tender',
      notice: envelope('TenderNotice', deps.domain, posted.notice, signature),
      spec: posted.spec,
    })
  }

  /**
   * The tender `postTender` signs, built from the draft and held to the spec's rule for a posted
   * notice, with nothing signed, kept or sent.
   */
  function tenderToPost(t: TenderDraft) {
    const now = deps.now()
    const notice: TenderNotice = {
      notice: random(32),
      buyer: deps.businessId,
      agentKey: lower(deps.agentKey.accessKeyAddress),
      item: t.item,
      quantity: t.quantity,
      currency: 'USD',
      deliverBy: t.deliverBy,
      suppliers: [...new Set(t.suppliers)].sort(),
      ceiling: t.ceiling ?? null,
      specHash: t.spec ? offerSpecHash(t.spec) : null,
      ...auctionTimes(now, t.openFor),
    }
    const posted = { kind: 'tender', notice, spec: t.spec ?? null } as const
    const problem = postedNoticeProblem(posted)
    if (problem) throw new AuctionRefusal(problem, 'notice', "The tender isn't one Avow takes")
    return posted
  }

  /**
   * Posts an auction of units of a service offer version this folder publishes, from its signing
   * key. The version at the floor is held to the seller's mandate in force first, since every
   * award is a sale at the floor or above, and where Avow holds seller's mandates and none for the
   * key, nothing is signed.
   */
  async function postAuction(a: AuctionDraft): Promise<KeptAuction> {
    const unsigned = await auctionToPost(a)
    const signature = await deps.signing().sign({ hash: signedNoticeDigest(unsigned) })
    return post({ ...unsigned, notice: { ...unsigned.notice, signature: lower(signature) } })
  }

  /**
   * The auction `postAuction` signs, unsigned: built on a version this folder publishes, held to
   * the spec's rule for a posted notice, and its version at the floor held to the seller's
   * mandate in force. Nothing is signed, kept or sent.
   */
  async function auctionToPost(
    a: AuctionDraft,
  ): Promise<Extract<SignedNotice, { kind: 'auction' }>> {
    const signing = deps.signing()
    const base = (await deps.published()).find((v) => offerVersionId(v) === lower(a.offer))
    if (!base) {
      throw new RangeError(
        `This folder publishes no service offer version ${a.offer}, so nothing was signed or sent.`,
      )
    }
    const now = deps.now()
    const notice: AuctionNotice = {
      notice: random(32),
      seller: deps.businessId,
      signingKey: lower(signing.address),
      base: offerVersionId(base),
      units: a.units,
      floor: a.floor,
      ...auctionTimes(now, a.openFor),
    }
    const unsigned = {
      kind: 'auction',
      notice: envelope('AuctionNotice', deps.domain, notice, '0x'),
      base,
    } as const satisfies SignedNotice
    const problem = postedNoticeProblem(postedOf(unsigned))
    if (problem) throw new AuctionRefusal(problem, 'notice', "The auction isn't one Avow takes")
    // Every award is a sale of the base at the floor or above, so the version at the floor is held
    // to the mandate in force as a listing would be.
    holdOffer(await deps.sellerStanding(), clearingVersion(base, a.floor), signing.address, now)
    return unsigned
  }

  /**
   * Holds the sale a bid on a tender would make to the seller's mandate in force, by the spec's
   * `bidMandateCheck`, and throws its refusal. Where the deployment holds no seller's mandates,
   * the signing key is the agent's only limit. Where Avow holds them and none for the key,
   * `mandateToHold` throws before anything is signed.
   */
  async function holdTenderBid(base: AuctionCheckBase, buyer: string, apart: string) {
    const held = mandateToHold(await deps.sellerStanding())
    if (!held) return
    const now = deps.now()
    const version = base.bid.offer as ServiceOfferVersion
    const terms = serviceOfferTerms(version, noticeUnits(base.posted), now, deps.settlement)
    const ledger = await ledgerOfSale(store, held, { orderId: apart, terms }, now)
    const checked = bidMandateCheck(base, {
      side: 'supplier',
      seller: saleCheckBeside(held, { buyer, ledger }, now),
    })
    if (checked.result !== 'approved') {
      throw new AuctionRefusal(
        checked.reason,
        'mandate',
        "The seller's mandate doesn't let this agent stand behind this bid",
      )
    }
  }

  /**
   * Reads a notice by its digest with one of the folder's keys, and holds it to its poster's
   * signature.
   */
  async function readNotice(side: AuctionSide, noticeHash: Hex): Promise<AuctionRead> {
    const hash = lower(noticeHash)
    const read = await ask(side, SANDBOX_PATHS.auctionNotice(hash), {}, (json) =>
      parseAuctionRead(json, { chainId, noticeHash: hash }),
    )
    if (!signedByPoster(read.notice)) {
      throw new AuctionRefusal(
        'message.signature_invalid',
        'notice',
        "The notice isn't signed by the key it names",
      )
    }
    return read
  }

  /** Holds an auction to the signing key Avow registered for its seller, before a bid on it. */
  async function holdToRegisteredSeller(notice: SignedNotice): Promise<void> {
    if (notice.kind !== 'auction') return
    const n = notice.notice.message
    const seller = await deps.supplierProfile(n.seller)
    if (!seller || !isAddressEqual(seller.signingKey, n.signingKey)) {
      throw new AuctionRefusal(
        'supplier.unknown',
        'notice',
        "The auction isn't signed by the signing key Avow registered for its seller",
      )
    }
  }

  /** Sends a bid the folder keeps, and keeps Avow's receipt for it. */
  async function sendBid(
    kept: Extract<KeptAuction, { role: 'bidder' }>,
  ): Promise<Extract<KeptAuction, { role: 'bidder' }>> {
    const side = sideFor(kept.notice.kind, 'bidder')
    const domain = noticeDomain(kept.notice)
    let receipt: BidReceipt
    try {
      receipt = await ask(side, SANDBOX_PATHS.auctionBids, kept.bid.submission, (json) =>
        parseBidReceipt(json, { domain, bidHash: kept.bid.bidHash }),
      )
    } catch (error) {
      // A bid Avow refused outright, a cooldown among them, was never held, so it's forgotten.
      if (!(error instanceof AvowApiError) || error.definite) {
        await forgetAuction(store, chainId, kept)
      }
      throw error
    }
    const done = { ...kept, bid: { ...kept.bid, receipt: receipt.receipt } }
    await keepReceipt(store, chainId, done)
    return done
  }

  /**
   * Places one sealed bid on a notice, by its digest: a unit price on an auction, signed with the
   * agent's enrolled key, or an offer version this folder publishes on a tender, signed with its
   * signing key. The notice is read from Avow and held to its poster's signature, the bid is built
   * and held to the notice by the spec's `bidProblem`, to the open bids the folder holds by
   * `openBidsProblem`, and to the bidder's own mandate by `bidMandateCheck`, and only then signed.
   * It's kept before it's sent. A bid can't be taken back once it's sent, and it locks nothing and
   * counts against no limit until it wins.
   *
   * Placing the same bid again, after a send that ended with no answer, sends the kept bid
   * unchanged. Avow takes one bid from each business on a notice.
   */
  async function bid(input: BidInput): Promise<Extract<KeptAuction, { role: 'bidder' }>> {
    const prepared = await bidToPlace(input)
    if ('kept' in prepared) {
      return prepared.kept.bid.receipt ? prepared.kept : sendBid(prepared.kept)
    }
    const { hash, side, notice, domain, message, offer } = prepared
    const bidHash = bidDigest(message, domain)
    const signature =
      side === 'agent'
        ? await deps.agentKey.sign({ hash: bidHash, raw: true })
        : await deps.signing().sign({ hash: bidHash })
    const submission: BidSubmission = {
      bid: envelope('SealedBid', domain, message, signature),
      offer,
    }
    const kept: Extract<KeptAuction, { role: 'bidder' }> = {
      role: 'bidder',
      noticeHash: hash,
      notice,
      bid: { submission, bidHash: lower(bidHash), receipt: null } satisfies KeptBid,
    }
    // Kept before it's sent, so a send that ends with no answer goes again unchanged. A bid this
    // folder kept meanwhile goes in its place, unchanged, so it never sends two.
    const first = await keepFirst(store, chainId, kept)
    if (first.role === 'poster') {
      throw new AuctionRefusal('auction.own_notice', 'notice', 'This agent posted the notice')
    }
    return first.bid.receipt ? first : sendBid(first)
  }

  /** The bid this folder already keeps on a notice, or a new one that passed every check. */
  type BidToPlace =
    | { kept: Extract<KeptAuction, { role: 'bidder' }> }
    | {
        hash: Hex
        side: AuctionSide
        notice: SignedNotice
        domain: AvowDomain
        message: SealedBid
        offer: ServiceOfferVersion | null
      }

  /**
   * The bid `bid` signs, built and checked and nothing more, or the bid this folder already keeps
   * on the notice. The notice is read from Avow and held to its poster's signature, and the bid is
   * held to the notice, to the open bids the folder holds and to the bidder's own mandate. It signs
   * nothing, keeps nothing and sends nothing, so it's also what a dry run reports.
   */
  async function bidToPlace(input: BidInput): Promise<BidToPlace> {
    const hash = lower(input.noticeHash)
    const earlier = await keptAuction(store, chainId, hash)
    if (earlier?.role === 'poster') {
      throw new AuctionRefusal('auction.own_notice', 'notice', 'This agent posted the notice')
    }
    if (earlier?.role === 'bidder') return { kept: earlier }
    const side: AuctionSide = 'offer' in input ? 'supplier' : 'agent'
    const read = await readNotice(side, hash)
    try {
      const notice = read.notice
      await holdToRegisteredSeller(notice)
      const posted = postedOf(notice)
      const domain = noticeDomain(notice)
      if ('offer' in input !== (notice.kind === 'tender')) {
        throw new AuctionRefusal(
          'auction.bid_mismatch',
          'notice',
          notice.kind === 'tender'
            ? 'A tender takes a bid of an offer version this folder publishes'
            : 'An auction takes a bid of a unit price',
        )
      }
      if (read.ownBid) {
        throw new AuctionRefusal(
          'auction.bid_duplicate',
          'bids',
          'Your business already bid on this notice',
        )
      }
      const now = deps.now()
      const shut = biddingProblem(posted.notice, now)
      if (shut) throw new AuctionRefusal(shut, 'notice', 'The notice takes no bid now')

      let offer: ServiceOfferVersion | null = null
      if ('offer' in input) {
        offer =
          (await deps.published()).find((v) => offerVersionId(v) === lower(input.offer)) ?? null
        if (!offer) {
          throw new RangeError(
            `This folder publishes no service offer version ${input.offer}, so nothing was signed or sent.`,
          )
        }
      }
      const signer = side === 'agent' ? deps.agentKey.accessKeyAddress : deps.signing().address
      const message: SealedBid = {
        noticeHash: hash,
        bidder: deps.businessId,
        signer: lower(signer),
        offer: offer ? offerVersionId(offer) : null,
        unitPrice: offer ? offer.unitPrice : (input as { unitPrice: bigint }).unitPrice,
        salt: random(32),
        expiry: posted.notice.horizon,
      }
      const unfit = bidProblem(posted, domain, message, offer)
      if (unfit) throw new AuctionRefusal(unfit, 'notice', "The bid doesn't fit the notice")
      const open = (await keptAuctions(store, chainId)).flatMap((k) =>
        k.role === 'bidder'
          ? [{ noticeHash: k.noticeHash, closesAt: k.notice.notice.message.closesAt }]
          : [],
      )
      const many = openBidsProblem(open, hash, now)
      if (many) throw new AuctionRefusal(many, 'bids', 'This agent holds too many open bids')

      // The checks read only the bid's terms, so it's checked before anything is signed.
      const base: AuctionCheckBase = {
        posted,
        bid: { bid: envelope('SealedBid', domain, message, '0x'), offer, receivedAt: now },
        settlement: deps.settlement,
      }
      if (side === 'agent') {
        const checked = await deps.checkBuyerBid(base)
        if (!checked.passes) {
          throw new AuctionRefusal(
            checked.code,
            'mandate',
            "The buyer's mandate doesn't let this agent stand behind this bid",
          )
        }
      } else {
        await holdTenderBid(base, noticePoster(posted), `bid:${hash}`)
      }
      return { hash, side, notice, domain, message, offer }
    } catch (error) {
      // Avow settles a closed notice on any read, so a refusal after one says the read came then.
      if (read.bidding === 'closed' && error instanceof Error) {
        Object.assign(error, { readAfterClose: true })
      }
      throw error
    }
  }

  /** The notices this agent posted and the bids it placed, oldest first, from the folder alone. */
  const auctions = () => keptAuctions(store, chainId)

  /**
   * Where a notice this agent posted or bid on stands, read from Avow and checked as
   * `auction-reading.ts` says before anything in it is reported. A bid whose send ended with no
   * answer is sent again unchanged first. The first read after the close makes the award, and the
   * first read after an award's window ends makes the fallback, so reading is all it takes.
   */
  async function outcome(noticeHash: Hex): Promise<AuctionOutcome> {
    let kept = await keptAuction(store, chainId, noticeHash)
    if (!kept) {
      throw new RangeError(
        `This folder posted no notice and placed no bid on ${noticeHash}, so there's no outcome to read here.`,
      )
    }
    if (kept.role === 'bidder' && !kept.bid.receipt) kept = await sendBid(kept)
    const read = await readNotice(sideFor(kept.notice.kind, kept.role), kept.noticeHash)
    return readOutcome({ kept, read, agentKey: deps.agentKey.accessKeyAddress })
  }

  /**
   * The open tenders that invite this agent's business, read from Avow with its enrolled key, the
   * soonest to close first. Each names only its digest, item, quantity, latest delivery and close.
   * The list grants nothing and names no buyer as checked: `bid` reads a tender whole by its digest,
   * holds it to its buyer's signature and holds the bid to the seller's mandate before it signs.
   */
  const invitedTenders = (): Promise<TenderInvite[]> =>
    ask('agent', SANDBOX_PATHS.auctionInvites, {}, parseTenderInvites)

  /** The notice the folder keeps under a digest, or the reason there's nothing to act on. */
  async function keptOrThrow(noticeHash: Hex): Promise<KeptAuction> {
    const kept = await keptAuction(store, chainId, lower(noticeHash))
    if (!kept) {
      throw new RangeError(
        `This folder posted no notice and placed no bid on ${noticeHash}, so it holds no award there.`,
      )
    }
    return kept
  }

  /** The newest award, read and replayed, or the refusal that says the notice has none to act on. */
  function newestAward(seen: AuctionOutcome) {
    if (seen.state === 'bidding' || seen.state === 'unserved' || seen.state === 'awarding') {
      throw new AuctionRefusal(
        'auction.award_mismatch',
        'notice',
        seen.state === 'awarding'
          ? 'An award is due and not made yet, so read the outcome again first'
          : 'The notice has no award to act on yet',
      )
    }
    if (!seen.award || !seen.winner) {
      throw new AuctionRefusal('auction.no_valid_bids', 'notice', 'The notice ended with no award')
    }
    return { award: seen.award, version: seen.winner.version }
  }

  /**
   * The award a notice's outcome lets this agent order under, with its digest and the version it
   * lets through. An award this folder hasn't ordered under yet has to name this agent's key and
   * still stand, and anything else is refused with nothing signed or sent.
   */
  async function awardToOrder(kept: KeptAuction, seen: AuctionOutcome) {
    const { award, version } = newestAward(seen)
    const awardHash = lower(awardDigest(award.message, noticeDomain(kept.notice)))
    const ordered = (await keptAwardOrders(store)).some((b) => b.awardHash === awardHash)
    if (!ordered) {
      if (!isAddressEqual(award.message.buyerKey, deps.agentKey.accessKeyAddress)) {
        throw new AuctionRefusal(
          'auction.award_mismatch',
          'notice',
          "The award lets another business's key order, so this agent orders nothing under it",
        )
      }
      if (seen.state !== 'awarded' || !seen.forYou) {
        throw new AuctionRefusal(
          'auction.award_lapsed',
          'notice',
          'The award no longer stands, so it lets no order through',
        )
      }
    }
    return { award, awardHash, version }
  }

  /**
   * Orders under the award standing on a notice for this agent's key, and sees the order through.
   * The award is read from Avow and replayed first, as `outcome` replays it, with `awardProblem` by
   * the tender's buyer, who holds every bid, and with `bidderViewProblem` by an auction's winning
   * bidder, who holds its own bid and the winning one. The order is the one the spec's
   * `awardedOrderProblem` takes, held to the agent's mandate before it's signed and kept in the
   * folder before it's sent, so from one folder at most one order is opened and funded under an
   * award, and calling this again carries that order on. An award for another key, or one that no
   * longer stands, orders nothing.
   */
  async function orderAward(
    noticeHash: Hex,
    p: { onStep?: (step: ThreadBuyStep) => void; pollEvery?: number; signal?: AbortSignal } = {},
  ): Promise<AwardOrdered> {
    const kept = await keptOrThrow(noticeHash)
    const { award, awardHash, version } = await awardToOrder(kept, await outcome(kept.noticeHash))
    const done = await deps.orderUnderAward({
      award: award.message,
      awardHash,
      offer: version,
      ...p,
    })
    return { ...done, noticeHash: kept.noticeHash, award, awardHash, version }
  }

  /**
   * Declines the award this agent's bid won, so Avow hands the auction to the next bid at once
   * rather than after the award's window. Only the winning bidder declines, signed by the key that
   * signed its bid: a supplier's signing key on a tender and a buyer's agent key on an auction. It's
   * the agent's own choice about its own award, costs it nothing and counts toward no cooldown. An
   * auction's winner that already ordered under the award withdraws that order instead, which ends
   * the award as declined too.
   */
  async function declineAward(noticeHash: Hex): Promise<AwardDeclinedHere> {
    const kept = await keptOrThrow(noticeHash)
    if (kept.role !== 'bidder') {
      throw new AuctionRefusal(
        'auction.own_notice',
        'notice',
        'This agent posted the notice, and only the winning bidder declines its award',
      )
    }
    const seen = await outcome(kept.noticeHash)
    const { award } = newestAward(seen)
    const won = 'you' in seen && seen.you?.won === true
    if (!won || seen.state !== 'awarded') {
      throw new AuctionRefusal(
        won ? 'auction.award_lapsed' : 'auction.award_mismatch',
        'notice',
        won
          ? 'The award no longer stands, so there is nothing to decline'
          : "This agent's bid doesn't hold the standing award",
      )
    }
    const awardHash = lower(awardDigest(award.message, noticeDomain(kept.notice)))
    if ((await keptAwardOrders(store)).some((b) => b.awardHash === awardHash)) {
      throw new AuctionRefusal(
        'auction.award_mismatch',
        'notice',
        'This agent already ordered under the award, so withdraw that order instead',
      )
    }
    await ask(
      sideFor(kept.notice.kind, 'bidder'),
      SANDBOX_PATHS.auctionDeclines,
      { awardHash },
      (json) => parseAwardDeclined(json, awardHash),
    )
    return { noticeHash: kept.noticeHash, award, awardHash }
  }

  /**
   * The tender `postTender` would sign, after the check it runs, with nothing signed, kept or
   * sent. Posting checks no mandate, so this holds the tender to the notice's rules alone.
   */
  const checkTender = async (t: TenderDraft): Promise<TenderNotice> => tenderToPost(t).notice

  /**
   * The auction `postAuction` would sign, after the checks it runs, the seller's mandate on the
   * version at the floor among them, with nothing signed, kept or sent.
   */
  const checkAuction = async (a: AuctionDraft): Promise<AuctionNotice> =>
    (await auctionToPost(a)).notice.message

  /**
   * The bid `bid` would sign, after every check it runs, with nothing signed, kept or sent. It
   * reads the notice from Avow, as `bid` does. `kept` says the folder already keeps a bid on the
   * notice, which `bid` sends again unchanged while it has no receipt and never replaces.
   */
  async function checkBid(input: BidInput): Promise<BidCheck> {
    const prepared = await bidToPlace(input)
    return 'kept' in prepared
      ? {
          kept: true,
          bid: prepared.kept.bid.submission.bid.message,
          received: prepared.kept.bid.receipt !== null,
        }
      : { kept: false, bid: prepared.message }
  }

  /**
   * What `orderAward` would do on a notice, with nothing signed, kept or sent: the award it would
   * order under, replayed as `outcome` replays it, and either the order this folder already opened
   * under it or the opening proposal it would sign, held to the award, the thread's rules and the
   * agent's mandate. It reads the notice from Avow once, and any read after the close is what
   * makes Avow's award and starts its window, so the answer says when the award was made and
   * whether its window runs, as the award states them, and a refusal after the read carries the
   * same for `awardReadBefore`. A bid this folder kept with no receipt is never sent again from here, so
   * such a folder is told to read the outcome first.
   */
  async function checkAwardOrder(noticeHash: Hex): Promise<AwardOrderCheck> {
    const kept = await keptOrThrow(noticeHash)
    if (kept.role === 'bidder' && !kept.bid.receipt) {
      throw new RangeError(
        `Avow never answered this folder's bid on ${kept.noticeHash}, and a check sends nothing, so read the outcome first, which sends the kept bid again.`,
      )
    }
    const read = await readNotice(sideFor(kept.notice.kind, kept.role), kept.noticeHash)
    const seen = await readOutcome({ kept, read, agentKey: deps.agentKey.accessKeyAddress })
    const newest = 'award' in seen ? seen.award : null
    const shown: AwardRead | null = newest && {
      awardedAt: newest.message.awardedAt,
      expiresAt: newest.message.expiresAt,
      windowRunning: seen.state === 'awarded' && deps.now() < newest.message.expiresAt,
    }
    try {
      const { award, awardHash, version } = await awardToOrder(kept, seen)
      const checked = await deps.checkUnderAward({
        award: award.message,
        awardHash,
        offer: version,
      })
      // An award to order under is the newest one, which the read showed.
      if (!shown) throw new Error('An award to order under is one the read showed')
      return { noticeHash: kept.noticeHash, award, awardHash, version, read: shown, ...checked }
    } catch (error) {
      // A refusal still follows a read that may have made the award, so it carries what was shown.
      if (shown && error instanceof Error) Object.assign(error, { awardRead: shown })
      throw error
    }
  }

  return {
    postTender,
    checkTender,
    postAuction,
    checkAuction,
    bid,
    checkBid,
    auctions,
    outcome,
    invitedTenders,
    orderAward,
    checkAwardOrder,
    declineAward,
  }
}

export type AuctionCalls = ReturnType<typeof auctionCalls>

/** Sealed auctions as an agent in a folder reaches them. */
export interface SandboxAuctions {
  readonly businessId: string
  /**
   * Posts a tender from the agent's enrolled key, inviting suppliers by business id to bid a whole
   * fixed-price offer version each, and answers with the notice as the folder keeps it. Each
   * supplier invited finds it with `invitedTenders` until bidding closes.
   */
  postTender(t: TenderDraft): Promise<KeptAuction>
  /**
   * Posts an auction of units of a service offer version this folder publishes, from its signing
   * key, after holding the version at the floor to its seller's mandate. It throws for an agent
   * connected without `--sell`.
   */
  postAuction(a: AuctionDraft): Promise<KeptAuction>
  /**
   * Places one sealed bid, checked against the bidder's own mandate before it's signed. A key Avow
   * cools down after two lapsed awards throws a `BidderCooldown` with when it takes bids again.
   */
  bid(input: BidInput): Promise<Extract<KeptAuction, { role: 'bidder' }>>
  /** The notices this agent posted and the bids it placed, oldest first, from the folder alone. */
  auctions(): Promise<KeptAuction[]>
  /**
   * Where a notice this agent posted or bid on stands, checked before anything is reported. When
   * an award stands for this agent's key, `forYou` says what it lets the agent order and by when.
   */
  outcome(noticeHash: Hex): Promise<AuctionOutcome>
  /**
   * The open tenders that invite this agent's business, signed by its enrolled key, the soonest to
   * close first, with only what a supplier needs to choose one. The list grants nothing, and each
   * tender's buyer is a sandbox business no check has verified. `bid` reads a tender whole before
   * it signs anything.
   */
  invitedTenders(): Promise<TenderInvite[]>
  /**
   * Orders under the award standing for this agent's key on a notice, once the award replays, and
   * sees the order through: the tender's buyer, or an auction's winning bidder. It opens the one
   * thread order the award lets through, held to the agent's mandate before it's signed, funds it
   * once the supplier agrees, and waits for the supplier to accept on the buyer's lock. From one
   * folder an award is ordered once, and calling this again carries that order on. The award
   * approves nothing, Avow approves the reserve only while the award stands, and the commitment
   * exists only once the supplier's acceptance is on the lock.
   */
  orderAward(
    noticeHash: Hex,
    p?: { onStep?: (step: ThreadBuyStep) => void; pollEvery?: number; signal?: AbortSignal },
  ): Promise<AwardOrdered>
  /**
   * The tender `postTender` would sign, held to the notice's rules, with nothing signed, kept or
   * sent. Posting a tender checks no mandate, since the award checks the buyer's on each bid.
   */
  checkTender(t: TenderDraft): Promise<TenderNotice>
  /**
   * The auction `postAuction` would sign, after the checks it runs, the seller's mandate on the
   * version at the floor among them, with nothing signed, kept or sent.
   */
  checkAuction(a: AuctionDraft): Promise<AuctionNotice>
  /**
   * The bid `bid` would sign, after every check it runs, the bidder's own mandate among them, with
   * nothing signed, kept or sent. It reads the notice from Avow, as `bid` does.
   */
  checkBid(input: BidInput): Promise<BidCheck>
  /**
   * What `orderAward` would do on a notice, with nothing signed, kept or sent: the award it would
   * order under and the order it would open, held to the agent's mandate, or the order the folder
   * already opened. It reads the notice from Avow, and a read after the close makes Avow's award.
   */
  checkAwardOrder(noticeHash: Hex): Promise<AwardOrderCheck>
  /**
   * Declines the award this agent's bid won, so the auction passes to the next bid at once. It's
   * the winning bidder's own choice and declines nothing for anyone else.
   */
  declineAward(noticeHash: Hex): Promise<AwardDeclinedHere>
}

/**
 * The auction calls for the agent in a folder, with its enrolled key and, when it sells, its
 * signing key. They load no module that holds the business's key.
 */
export async function sandboxAuctions(o: MailboxOptions = {}): Promise<SandboxAuctions> {
  const context = await mailboxContext(o)
  const { store, deployment, domain } = context
  const { business } = context.item
  let buyer: Promise<SandboxAgent> | undefined
  const buyerAgent = () =>
    (buyer ??= sandboxAgent({ store, deployment, session: null, fetch: context.send }))
  let services: Promise<SandboxServices> | undefined
  const servicesHere = () => (services ??= sandboxServices(o))
  const sellerStanding = sellerStandingOf({
    deployment,
    send: context.send,
    business,
    signing: () => context.needSupplier().signing,
  })
  const calls = auctionCalls({
    businessId: business.businessId,
    store,
    chainId: deployment.chainId,
    domain,
    settlement: {
      arbiter: deployment.arbiter,
      day90SupplierShareBps: deployment.day90SupplierShareBps,
    },
    agentKey: context.agentKey,
    signing: () => context.needSupplier().signing,
    request: (side, path, body, read) =>
      (side === 'agent' ? context.asAgent : context.needSupplier().asSupplier)({
        domain,
        path,
        body,
        read,
      }),
    published: async () =>
      (await publishedOffers(store)).filter((v): v is ServiceOfferVersion => !isJobOfferVersion(v)),
    sellerStanding,
    checkBuyerBid: async (base) => (await buyerAgent()).checkBid(base),
    supplierProfile: (businessId) =>
      sandboxSupplierProfile(deployment.apiUrl, businessId, context.send),
    orderUnderAward: async (order) => (await servicesHere()).orderUnderAward(order),
    checkUnderAward: async (order) => (await servicesHere()).checkUnderAward(order),
    now: systemClock,
  })
  return { businessId: business.businessId, ...calls }
}

import type { Address, Hex } from 'viem'
import type { AvowDomain, NegotiationMove } from './eip712.js'
import {
  moveDigest,
  type NegotiationThread,
  proposalTerms,
  type SignedMove,
} from './negotiation.js'
import type { ReceiptLink } from './receipt-link.js'
import {
  offerVersionId,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceTerms,
} from './service.js'
import { discloseSection, termsHash } from './terms.js'

/**
 * The one booking every receipt example, test and page of copy uses: 8 H100s for 24 hours, which
 * is 192 GPU-hours, bargained on a test business's H100 hour. The buyer's agent opened at $1.76 an
 * hour ($337.92), against Tinderbrook's listed $2.20 ($422.40), the seller's agent countered at $2
 * and the buyer's agent accepted, so $384, with $76.80 held in the buyer's lock for the seller. The
 * thread is what the buyer's agent reports to its own person, and the receipt link leaves it out,
 * with the price and the terms' salt. It is an example: its signatures are placeholders and no
 * chain holds it, so it never stands for a real commitment.
 */

const ZERO: Hex = `0x${'00'.repeat(32)}`
const HOUR = 3_600n

/** Tinderbrook Compute, the test business the example buys from, by its sandbox business id. */
export const EXAMPLE_SELLER_ID = `sandbox-${'b2'.repeat(20)}`
export const EXAMPLE_SELLER_NAME = 'Tinderbrook Compute (test business)'

/** The test GPU hour the example bargains over, open on its unit price. */
export const EXAMPLE_OFFER: ServiceOfferVersion = {
  supplier: EXAMPLE_SELLER_ID,
  item: {
    name: 'Test H100 hour',
    summary:
      'A test hour of one H100 GPU from a test business, where 8 H100s for 24 hours is 192 units.',
  },
  currency: 'USD',
  unitPrice: 2_200_000n,
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 192,
    dailyCapacity: 192,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

/** 8 H100s for 24 hours, in GPU-hours. */
export const EXAMPLE_QUANTITY = 192

/** Everything a receipt of the example shows, built from the moment its first proposal was built. */
export interface ReceiptExample {
  /** How the terms were reached, which stays with the buyer and never goes in the link. */
  thread: NegotiationThread
  /**
   * The receipt link for the commitment the thread agreed, as the buyer's agent writes it: the
   * reference, the subject with its own salt and the funding transaction, and nothing more.
   */
  link: ReceiptLink
  /** The agreed terms, whose hash the link names and a lock would hold. */
  terms: ServiceTerms
  salt: Hex
}

/**
 * The example's thread and receipt link, with its first proposal built at `at`, on a lock at
 * `lock` on the chain `chainId`, funded in `fundedIn`.
 */
export function receiptExample(o: {
  at: bigint
  chainId: number
  lock: Address
  fundedIn: Hex | null
  buyerBusinessId: string
  mandateHash: Hex
  arbiter: Address
}): ReceiptExample {
  const domain: AvowDomain = { chainId: o.chainId, verifyingContract: o.lock }
  const settlement = { arbiter: o.arbiter, day90SupplierShareBps: 5_000 }
  const salt: Hex = `0x${'5a'.repeat(32)}`
  const commitmentId: Hex = `0x${'c4'.repeat(32)}`
  const moves: SignedMove[] = []
  const blank = {
    thread: `0x${'7e'.repeat(32)}` as Hex,
    commitmentId,
    baseOffer: offerVersionId(EXAMPLE_OFFER),
    quantity: EXAMPLE_QUANTITY,
    leadTime: HOUR,
    builtAt: o.at,
    termsHash: ZERO,
    reason: '',
    retryAt: 0n,
    available: 0,
    currentOffer: ZERO,
  }
  const add = (fields: Pick<NegotiationMove, 'side' | 'kind' | 'unitPrice' | 'expiry'>) => {
    const last = moves.at(-1)?.move
    const move: NegotiationMove = {
      ...blank,
      seq: moves.length,
      previous: last ? moveDigest(last, domain) : ZERO,
      ...fields,
    }
    return move
  }
  const quoted = (move: NegotiationMove): SignedMove => {
    const hash = termsHash(proposalTerms(EXAMPLE_OFFER, move, settlement), salt)
    return {
      move: { ...move, termsHash: hash },
      signature: '0x01',
      quote: {
        salt,
        agreement: {
          commitmentId,
          termsHash: hash,
          category: SERVICE_CATEGORY,
          buyerBusinessId: o.buyerBusinessId,
          supplierBusinessId: EXAMPLE_SELLER_ID,
          mandateHash: o.mandateHash,
          nonce: 1n,
          expiry: move.expiry,
        },
        supplierSignature: '0x02',
      },
      current: null,
    }
  }
  const plain = (move: NegotiationMove): SignedMove => ({
    move,
    signature: '0x01',
    quote: null,
    current: null,
  })
  moves.push(
    plain(add({ side: 'buyer', kind: 'propose', unitPrice: 1_760_000n, expiry: o.at + 120n })),
  )
  const counter = quoted(
    add({ side: 'supplier', kind: 'counter', unitPrice: 2_000_000n, expiry: o.at + 240n }),
  )
  moves.push(counter)
  moves.push(
    plain({
      ...add({ side: 'buyer', kind: 'accept', unitPrice: 2_000_000n, expiry: o.at + 240n }),
      termsHash: counter.move.termsHash,
    }),
  )
  const thread: NegotiationThread = {
    base: EXAMPLE_OFFER,
    buyer: { businessId: o.buyerBusinessId, mandateHash: o.mandateHash },
    settlement,
    moves,
  }
  const terms = proposalTerms(EXAMPLE_OFFER, counter.move, settlement)
  return {
    thread,
    terms,
    salt,
    link: {
      reference: {
        kind: 'commitment',
        chainId: o.chainId,
        lock: o.lock,
        commitmentId,
        side: 'buyer',
        termsHash: counter.move.termsHash,
      },
      subject: discloseSection(terms, salt, 'subject'),
      fundedIn: o.fundedIn,
    },
  }
}

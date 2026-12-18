/** A want setup's booking at a seller's firm quote, and the setup Avow serves for it, for tests. */
import {
  type AvowDomain,
  BOOKING_ACCEPT_MARGIN,
  dollars,
  enforceableTerms,
  type FirmQuote,
  type FirmQuoteAsk,
  firmQuoteTypedData,
  MESSAGE_VERSIONS,
  offerVersionId,
  proposedVersion,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SetupRequest,
  serviceOfferTerms,
  setupBookingJson,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { FirmQuoteOutcome } from '../sandbox/firm-quote-buying.js'
import { type BookedWant, wantSetupBuyer } from '../sandbox/want-setup.js'

export const NOW = 1_800_000_000n
/** Micros for a dollar amount with cents. */
export const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
export const HOUR = 3600n
export const DAY = 86_400n
export const SELLER = `sandbox-${'7a'.repeat(20)}`
export const FACTORY: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
export const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
export const PAYEE: Address = '0x000000000000000000000000000000000000beef'
export const COMMITMENT = `0x${'c0'.repeat(32)}` as Hex

export const base: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Test H100 hour', summary: 'A test hour of H100 time from a test business.' },
  currency: 'USD',
  unitPrice: usd(2.2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

export const seller = privateKeyToAccount(generatePrivateKey())
export const agent = privateKeyToAccount(generatePrivateKey())
export const PRICE = dollars(2)

/** The seller's signed answer to `ask`, at the price it asked unless `price` says otherwise. */
export async function answer(
  ask: FirmQuoteAsk,
  price = ask.unitPrice,
  signer: typeof seller = seller,
): Promise<FirmQuoteOutcome> {
  const version = proposedVersion(ask.offer, { unitPrice: price, leadTime: ask.leadTime })
  const terms = serviceOfferTerms(version, ask.quantity, ask.builtAt, SETTLEMENT)
  const message: FirmQuote = {
    seller: SELLER,
    signingKey: seller.address,
    baseOffer: offerVersionId(ask.offer),
    buyerKey: agent.address,
    quantity: ask.quantity,
    unitPrice: price,
    leadTime: ask.leadTime,
    builtAt: ask.builtAt,
    commitmentId: ask.commitmentId,
    salt: ask.salt,
    termsHash: termsHash(terms, ask.salt),
    sellerMandate: `0x${'00'.repeat(32)}`,
    expiry: enforceableTerms(terms).acceptBy - BOOKING_ACCEPT_MARGIN,
  }
  return {
    kind: 'quoted',
    quote: {
      type: 'FirmQuote',
      schemaVersion: MESSAGE_VERSIONS.FirmQuote,
      chainId: FACTORY.chainId,
      lock: FACTORY.verifyingContract,
      message,
      signature: await signer.signTypedData(firmQuoteTypedData(message, FACTORY)),
    },
  }
}

/** The booking a quote answering `ask` fixes, as `want` builds it. */
export async function bookedFor(ask: FirmQuoteAsk): Promise<BookedWant> {
  const quoted = await answer(ask)
  if (quoted.kind !== 'quoted') throw new Error('unquoted')
  const offer = proposedVersion(ask.offer, quoted.quote.message)
  const terms = serviceOfferTerms(offer, ask.quantity, ask.builtAt, SETTLEMENT)
  // Read as Avow serves it and the folder keeps it, addresses in lower case.
  const read = (b: unknown) => setupBookingJson.parse(JSON.parse(JSON.stringify(toWire(b))))
  return {
    offer,
    quantity: ask.quantity,
    builtAt: ask.builtAt,
    booking: read({
      supplier: SELLER,
      payee: PAYEE,
      category: SERVICE_CATEGORY,
      commitmentId: ask.commitmentId,
      salt: ask.salt,
      terms,
      termsHash: termsHash(terms, ask.salt),
      reserve: enforceableTerms(terms).reserve,
      quote: { offer: ask.offer, signed: quoted.quote },
    }),
  }
}

export const firstAsk: FirmQuoteAsk = {
  offer: base,
  quantity: 192,
  unitPrice: PRICE,
  leadTime: HOUR,
  builtAt: NOW,
  commitmentId: COMMITMENT,
  salt: `0x${'51'.repeat(32)}`,
}
export const first = await bookedFor(firstAsk)

/** The setup `want` proposed for the first booking, as Avow serves it with `standing`. */
export function setup(
  standing: SetupRequest['bookingRefresh'],
  booked: BookedWant = first,
  state: SetupRequest['status'] = { state: 'waiting' },
): SetupRequest {
  const buyer = wantSetupBuyer(first.booking)
  return {
    id: 'ab'.repeat(16),
    kind: 'setup',
    agentKey: agent.address,
    businessId: null,
    requestedAt: NOW + 60n,
    expiresAt: NOW + 60n + 1800n,
    status: state,
    reason: 'new_business',
    basis: { mandate: null },
    terms: {
      business: { legalName: 'Zushi Labs', country: 'JP' },
      label: 'My agent',
      chainId: FACTORY.chainId,
      buyer,
      seller: null,
      reasons: {
        buyer: {
          suppliers: 'The seller quoted this booking.',
          categories: 'Services alone.',
          capPerCommitment: 'The booking.',
          capOpenReserves: 'The booking.',
          expiry: 'Until the reserve comes back.',
        },
        seller: null,
      },
      booking: booked.booking,
      asked: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: dollars(400) },
    },
    ...(standing ? { bookingRefresh: standing } : {}),
  } as SetupRequest
}

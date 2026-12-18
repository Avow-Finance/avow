import {
  canonicalJson,
  enforceableTerms,
  type FirmQuote,
  type FirmQuoteAsk,
  firmQuoteSignatureProblem,
  newSalt,
  proposedVersion,
  SETUP_BOOKING_REFRESHES_MAX,
  type SetupBooking,
  type SetupCeilings,
  type SetupRequest,
  type Signed,
  sameSetupBooking,
  serviceOfferTerms,
  setupBookingRefreshProblem,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { routeAbsent } from '../http.js'
import { loadSandboxDeployment } from './deployment.js'
import { type FirmQuoteAsker, sandboxFirmQuoteAsker } from './firm-quote-buying.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { prepareSetupKey, readSetupCeilings, type SetupBookingRefresher } from './setup-request.js'
import type { SandboxStore } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import {
  type BookedWant,
  loadPendingWant,
  type PendingWant,
  savePendingWant,
} from './want-setup.js'

/**
 * Refreshing the one booking a `want` setup approves while it waits. A booking's terms stop being
 * approvable about ten minutes after they're built, and its setup waits half an hour, so when the
 * person opens the page near or past that moment the page asks for a fresh quote, and Avow says so
 * with the setup. The agent then asks the same seller once more, at the same price, for the same
 * units and lead time under the same commitment id and a fresh salt, checks the quote it gets as it
 * checked the first, and sends Avow the booking the new quote fixes.
 *
 * It asks once for each revision Avow holds, keeping the revision it asked for in the folder before
 * it asks, so a restart never asks twice, and never past `SETUP_BOOKING_REFRESHES_MAX`. It sends a
 * refresh only for a booking at a seller's firm quote, and only one that `setupBookingRefreshProblem`
 * passes, so a price, units or terms other than the ones the person was shown never go. A
 * deployment that serves no word of refreshing, or has no route for one, is never sent one.
 */

/** What refreshing needs, which the sandbox wires and a test replaces. */
export interface BookingRefreshDeps {
  store: SandboxStore
  clock: () => bigint
  /** Asks a seller once for a firm quote, signed by the key the setup enrolls. */
  firmQuote: () => Promise<FirmQuoteAsker>
  /** The signing key Avow registered for a supplier, which a firm quote has to be signed by. */
  signingKeyOf: (supplier: string) => Promise<Address>
  ceilings: () => Promise<SetupCeilings>
  /** 32 random bytes, for the fresh salt. */
  random?: () => Hex
}

/**
 * The booking a seller's signed quote fixes in place of `held`, the booking the setup holds, with
 * the order it makes once the setup is active, or null when the quote doesn't check: its signature
 * by the seller's registered signing key under the factory, and the booking it fixes as a refresh
 * of `held` at `revision` by `setupBookingRefreshProblem` at `now`, the whole setup check among it.
 */
async function checkedRefresh(
  deps: BookingRefreshDeps,
  asker: FirmQuoteAsker,
  prev: SetupRequest['terms'],
  signed: Signed<FirmQuote>,
  at: { revision: number; now: bigint },
): Promise<BookedWant | null> {
  const held = prev.booking
  const quoted = held?.quote
  if (held === undefined || quoted === undefined) return null
  const q = signed.message
  if (await firmQuoteSignatureProblem(signed, asker.factory)) return null
  const registered = await deps.signingKeyOf(held.supplier)
  if (registered.toLowerCase() !== q.signingKey.toLowerCase()) return null
  let booking: SetupBooking
  let offer: BookedWant['offer']
  try {
    offer = proposedVersion(quoted.offer, q)
    const terms = serviceOfferTerms(offer, q.quantity, q.builtAt, {
      arbiter: held.terms.resolution.arbiter,
      day90SupplierShareBps: held.terms.resolution.day90SupplierShareBps,
    })
    booking = {
      supplier: held.supplier,
      payee: held.payee,
      category: held.category,
      commitmentId: held.commitmentId,
      salt: q.salt,
      terms,
      termsHash: termsHash(terms, q.salt),
      reserve: enforceableTerms(terms).reserve,
      quote: { offer: quoted.offer, signed },
    }
  } catch {
    return null
  }
  const problem = setupBookingRefreshProblem(prev, booking, {
    ...at,
    agentKey: asker.buyerKey,
    ceilings: await deps.ceilings(),
  })
  return problem ? null : { offer, quantity: q.quantity, builtAt: q.builtAt, booking }
}

/** The setup's terms apart from its booking, in canonical form, which a refresh never changes. */
const restOf = (terms: SetupRequest['terms']): string => {
  const { booking: _, ...rest } = terms
  return canonicalJson(toWire(rest))
}

/**
 * A refresher for `setUpAvow` that refreshes the booking of the folder's `want` setup when its page
 * asks. It does nothing for a setup with no kept want, a booking with no firm quote, or a
 * deployment that serves no word of refreshing. When Avow holds a booking other than the one the
 * folder kept, as after a refresh whose answer never reached the folder, it keeps Avow's only when
 * it checks as a refresh of the folder's, and otherwise sends nothing more.
 */
export function wantBookingRefresher(deps: BookingRefreshDeps): SetupBookingRefresher {
  // A deployment from before refreshes has no route for one, so it's sent none again.
  let absent = false
  let asker: Promise<FirmQuoteAsker> | null = null
  const askerOnce = () => {
    asker ??= deps.firmQuote()
    return asker
  }
  const random = deps.random ?? newSalt
  return async (request, send) => {
    const standing = request.bookingRefresh
    const held = request.terms.booking
    if (absent || request.status.state !== 'waiting' || !standing || !held?.quote) return null
    let pending: PendingWant | null = await loadPendingWant(deps.store)
    if (!pending?.booked) return null
    if (!sameSetupBooking(held, pending.booked.booking)) {
      // The folder keeps Avow's booking only when it's a checked refresh of the one it kept, as
      // it stood when its quote was built, since it may have lapsed since without ending the setup.
      if (standing.revision === 0) return null
      const adopted = await checkedRefresh(
        deps,
        await askerOnce(),
        { ...request.terms, booking: pending.booked.booking },
        held.quote.signed,
        { revision: standing.revision - 1, now: held.quote.signed.message.builtAt },
      )
      if (!adopted || !sameSetupBooking(adopted.booking, held)) return null
      pending = { ...pending, booked: adopted }
      await savePendingWant(deps.store, pending)
    }
    const { revision } = standing
    if (!standing.wanted || revision >= SETUP_BOOKING_REFRESHES_MAX) return null
    if (pending.refreshAsked !== undefined && pending.refreshAsked >= revision) return null
    const now = deps.clock()
    if (now >= request.expiresAt) return null
    // Kept before the seller is asked, so each revision is asked for once, a restart among it.
    pending = { ...pending, refreshAsked: revision }
    await savePendingWant(deps.store, pending)
    const was = held.quote.signed.message
    const ask: FirmQuoteAsk = {
      offer: held.quote.offer,
      quantity: was.quantity,
      unitPrice: was.unitPrice,
      leadTime: was.leadTime,
      builtAt: now,
      commitmentId: held.commitmentId,
      salt: random(),
    }
    const quoter = await askerOnce()
    const answer = await quoter.ask(ask)
    if (answer.kind !== 'quoted') return null
    const q = answer.quote.message
    // The quote answers this ask: its moment and salt are the ones fixed here.
    if (q.builtAt !== ask.builtAt || q.salt.toLowerCase() !== ask.salt.toLowerCase()) return null
    const booked = await checkedRefresh(deps, quoter, request.terms, answer.quote, {
      revision,
      now: deps.clock(),
    })
    if (!booked) return null
    let answered: SetupRequest
    try {
      answered = await send({ revision, booking: booked.booking })
    } catch (error) {
      if (routeAbsent(error)) absent = true
      return null
    }
    // Avow's answer holds exactly the booking sent, at the next revision, and nothing else moved.
    if (
      !sameSetupBooking(answered.terms.booking, booked.booking) ||
      answered.bookingRefresh?.revision !== revision + 1 ||
      restOf(answered.terms) !== restOf(request.terms) ||
      answered.expiresAt !== request.expiresAt
    ) {
      throw new Error('Avow answered the refresh with another setup than the one it was sent for.')
    }
    await savePendingWant(deps.store, { ...pending, booked })
    return answered
  }
}

/**
 * `wantBookingRefresher` against the sandbox: the seller's registered signing key from its supplier
 * profile, the ceilings Avow publishes, and asks signed by the key the folder's setup enrolls.
 */
export function sandboxBookingRefresher(o: {
  store: SandboxStore
  screenUrl?: string
  fetch?: typeof fetch
  clock?: () => bigint
}): SetupBookingRefresher {
  const send = o.fetch ?? ((input, init) => fetch(input, init))
  const screenUrl = o.screenUrl ?? SANDBOX_SCREEN_URL
  const deployment = () => loadSandboxDeployment(screenUrl, send)
  return wantBookingRefresher({
    store: o.store,
    clock: o.clock ?? (() => BigInt(Math.floor(Date.now() / 1000))),
    ceilings: async () => readSetupCeilings(await deployment(), send),
    signingKeyOf: async (supplier) => {
      const profile = await sandboxSupplierProfile((await deployment()).apiUrl, supplier, send)
      if (!profile) throw new Error(`Avow has no sandbox supplier ${supplier}`)
      return profile.signingKey
    },
    firmQuote: async () => {
      const d = await deployment()
      const keyHex = await prepareSetupKey(o.store, d, send)
      return sandboxFirmQuoteAsker({ deployment: d, keyHex, fetch: send })
    },
  })
}

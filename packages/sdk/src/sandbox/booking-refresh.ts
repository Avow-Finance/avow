import {
  canonicalJson,
  type FirmQuoteAsk,
  newSalt,
  SETUP_BOOKING_REFRESHES_MAX,
  type SetupCeilings,
  type SetupRequest,
  sameHex,
  sameSetupBooking,
  setupBookingRefreshesFit,
  setupOptionFor,
  setupOptionsOf,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { routeAbsent } from '../http.js'
import { loadSandboxDeployment } from './deployment.js'
import { type FirmQuoteAsker, sandboxFirmQuoteAsker } from './firm-quote-buying.js'
import { bookingAvowHolds, checkedRefresh, type RefreshCheckDeps } from './quoted-booking.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { prepareSetupKey, readSetupCeilings, type SetupBookingRefresher } from './setup-request.js'
import { type SandboxStore, whileSending } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { withdrawOptions } from './want-options.js'
import {
  type BookedWant,
  keptOptionFor,
  loadPendingWant,
  type PendingWant,
  savePendingWant,
  withRefreshed,
  withSentQuote,
} from './want-setup.js'

/**
 * Refreshing the one booking a `want` setup approves while it waits. A booking's terms stop being
 * approvable about ten minutes after they're built, and its setup waits half an hour, so when the
 * person opens the page near or past that moment the page asks for a fresh quote, and Avow says so
 * with the setup. The agent then asks the same seller once more, at the same price, for the same
 * units and lead time under the same commitment id and a fresh salt, checks the quote it gets as it
 * checked the first, and sends Avow the booking the new quote fixes.
 *
 * It asks once for each booking at each revision Avow holds, keeping what it asked for in the folder
 * before it asks, so a restart never asks twice, and never past `SETUP_BOOKING_REFRESHES_MAX`. The
 * folder keeps the id of the ask each booking rests on, and an ask whose quote a refresh replaced,
 * or whose quote didn't check, is withdrawn. It sends a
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
 * The setup's terms apart from the option whose commitment is `commitmentId`, in canonical form,
 * which a refresh of that option never changes.
 */
const restOf = (terms: SetupRequest['terms'], commitmentId: string): string => {
  const { booking, alternatives, ...rest } = terms
  const own = booking !== undefined && sameHex(booking.commitmentId, commitmentId)
  return canonicalJson(
    toWire({
      ...rest,
      booking: own ? null : booking,
      alternatives: alternatives?.map((a) =>
        sameHex(a.booking.commitmentId, commitmentId) ? { ...a, booking: null } : a,
      ),
    }),
  )
}

/**
 * A refresher for `setUpAvow` that refreshes a booking of the folder's `want` setup when its page
 * asks: the setup's own booking, or, for a setup that offers several, the option the page names in
 * `option`, asking that option's seller again under that option's commitment. It does nothing for
 * a setup with no kept want, a booking with no firm quote, a mandate that doesn't cover every
 * refresh the setup could take, as `setupBookingRefreshesFit` reads it for that option, or a
 * deployment that serves no word of refreshing. When Avow holds a booking other than the one the
 * folder kept, as after a refresh whose answer never reached the folder, it keeps Avow's only when
 * it checks as a refresh of the folder's, and otherwise sends nothing more. Each ask and send takes
 * the folder's buying lock, as an order does, so two processes on one folder never ask for the
 * same revision at once.
 */
export function wantBookingRefresher(deps: BookingRefreshDeps): SetupBookingRefresher {
  // A deployment from before refreshes has no route for one, so it's sent none again.
  let absent = false
  let asker: Promise<FirmQuoteAsker> | null = null
  const askerOnce = () => {
    asker ??= deps.firmQuote()
    return asker
  }
  const checks: RefreshCheckDeps = {
    factory: async () => (await askerOnce()).factory,
    signingKeyOf: deps.signingKeyOf,
    ceilings: deps.ceilings,
  }
  const random = deps.random ?? newSalt
  return (request, send) => {
    const standing = request.bookingRefresh
    // The option the page asked about, or the setup's own booking when it names none.
    const options = setupOptionsOf(request.terms)
    const named = standing?.option
    const option = named === undefined ? options[0] : setupOptionFor(options, named)
    if (absent || request.status.state !== 'waiting' || !standing || !option?.booking.quote) {
      return Promise.resolve(null)
    }
    const held = option.booking
    if (!setupBookingRefreshesFit({ terms: option, requestedAt: request.requestedAt })) {
      return Promise.resolve(null)
    }
    return whileSending(deps.store, async () => {
      let pending: PendingWant | null = await loadPendingWant(deps.store)
      if (!pending?.booked) return null
      const kept = keptOptionFor(pending, held.commitmentId)?.booked
      if (!kept) return null
      const ours = await bookingAvowHolds(checks, request, kept)
      if (!ours) return null
      if (ours !== kept) pending = await adopt(pending, ours)
      const { revision } = standing
      if (!standing.wanted || revision >= SETUP_BOOKING_REFRESHES_MAX) return null
      const asked = pending.refreshAsked?.[held.commitmentId.toLowerCase()]
      if (asked !== undefined && asked >= revision) return null
      const now = deps.clock()
      if (now >= request.expiresAt) return null
      // Kept before the seller is asked, so each booking is asked for once a revision, a restart
      // among it, and another booking can still be refreshed when this one's seller won't answer.
      pending = {
        ...pending,
        refreshAsked: { ...pending.refreshAsked, [held.commitmentId.toLowerCase()]: revision },
      }
      await savePendingWant(deps.store, pending)
      const was = held.quote?.signed.message
      if (!was || !held.quote) return null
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
      const booked = await checkedRefresh(checks, request.terms, answer.quote, {
        revision,
        now: deps.clock(),
        agentKey: quoter.buyerKey,
        ask,
      })
      if (!booked) {
        // A quote this agent won't send is withdrawn, since nothing else will take it.
        await withdrawOptions(quoter, [{ askId: answer.askId ?? null, supplier: held.supplier }])
        return null
      }
      if (answer.askId !== undefined) {
        // Kept before it's sent, so a refresh whose answer never arrives is still withdrawn or, once
        // Avow is read to hold it, kept under the ask it answered.
        pending = withSentQuote(pending, booked, answer.askId)
        await savePendingWant(deps.store, pending)
      }
      let answered: SetupRequest
      try {
        answered = await send({ revision, booking: booked.booking })
      } catch (error) {
        if (routeAbsent(error)) absent = true
        return null
      }
      // Avow's answer is this setup, holding exactly the booking sent in that option's place at
      // the next revision, with nothing else moved.
      if (
        answered.id !== request.id ||
        !sameSetupBooking(
          setupOptionFor(setupOptionsOf(answered.terms), held.commitmentId)?.booking,
          booked.booking,
        ) ||
        answered.bookingRefresh?.revision !== revision + 1 ||
        restOf(answered.terms, held.commitmentId) !== restOf(request.terms, held.commitmentId) ||
        answered.expiresAt !== request.expiresAt
      ) {
        throw new Error(
          'Avow answered the refresh with another setup than the one it was sent for.',
        )
      }
      await adopt(pending, booked)
      return answered
    })
  }

  /** Keeps the booking Avow holds, then withdraws each ask whose quote it replaced. */
  async function adopt(pending: PendingWant, booked: BookedWant): Promise<PendingWant> {
    const { pending: next, replaced } = withRefreshed(pending, booked)
    await savePendingWant(deps.store, next)
    if (replaced.length > 0) await withdrawOptions(await askerOnce(), replaced)
    return next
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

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
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { routeAbsent } from '../http.js'
import { loadSandboxDeployment } from './deployment.js'
import { type FirmQuoteAsker, sandboxFirmQuoteAsker } from './firm-quote-buying.js'
import {
  bookingAvowHolds,
  checkedRefresh,
  heldOption,
  type RefreshCheckDeps,
} from './quoted-booking.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { prepareSetupKey, readSetupCeilings, type SetupBookingRefresher } from './setup-request.js'
import { type SandboxStore, whileSending } from './store.js'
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
    const named = standing?.option
    const held = named === undefined ? request.terms.booking : heldOption(request.terms, named)
    if (absent || request.status.state !== 'waiting' || !standing || !held?.quote) {
      return Promise.resolve(null)
    }
    const own = sameHex(held.commitmentId, request.terms.booking?.commitmentId ?? '0x')
    const buyer = own
      ? request.terms.buyer
      : request.terms.alternatives?.find((a) => a.booking === held)?.buyer
    if (
      !buyer ||
      !setupBookingRefreshesFit({
        terms: { buyer, booking: held },
        requestedAt: request.requestedAt,
      })
    ) {
      return Promise.resolve(null)
    }
    return whileSending(deps.store, async () => {
      let pending: PendingWant | null = await loadPendingWant(deps.store)
      if (!pending?.booked) return null
      const kept = own
        ? pending.booked
        : pending.options?.find((k) => sameHex(k.booked.booking.commitmentId, held.commitmentId))
            ?.booked
      if (!kept) return null
      const ours = await bookingAvowHolds(checks, request, kept)
      if (!ours) return null
      if (ours !== kept) {
        pending = keptRefresh(pending, ours)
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
      if (!booked) return null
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
        !sameSetupBooking(heldOption(answered.terms, held.commitmentId), booked.booking) ||
        answered.bookingRefresh?.revision !== revision + 1 ||
        restOf(answered.terms, held.commitmentId) !== restOf(request.terms, held.commitmentId) ||
        answered.expiresAt !== request.expiresAt
      ) {
        throw new Error(
          'Avow answered the refresh with another setup than the one it was sent for.',
        )
      }
      await savePendingWant(deps.store, keptRefresh(pending, booked))
      return answered
    })
  }
}

/**
 * The kept want with `booked` in the place of the option whose commitment it keeps: the setup's
 * own booking, an entry of its options, or both, since the options list the setup's own first.
 */
function keptRefresh(pending: PendingWant, booked: BookedWant): PendingWant {
  const same = (b: BookedWant) => sameHex(b.booking.commitmentId, booked.booking.commitmentId)
  return {
    ...pending,
    ...(pending.booked && same(pending.booked) ? { booked } : {}),
    ...(pending.options
      ? { options: pending.options.map((k) => (same(k.booked) ? { ...k, booked } : k)) }
      : {}),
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

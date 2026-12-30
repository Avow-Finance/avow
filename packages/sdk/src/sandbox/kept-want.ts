import type { ServiceOrder } from '@avow-finance/spec'
import { AvowApiError } from '../http.js'
import { moneyAtEnd } from './held-money.js'
import { AlreadyBought, saidOf } from './intents.js'
import { type OrderClaim, type TakenAs, WantTaken } from './order-claim.js'
import type { SandboxServices, ServiceBuyOutcome } from './services.js'
import { readSetupStanding, setupMoved } from './setup-request.js'
import { readJson, type SandboxStore, whileSending, write } from './store.js'
import type { Want } from './want.js'
import {
  type ApprovedBookingOutcome,
  type BookedWant,
  bookSetupBooking,
  type KeptOrder,
  loadPendingWant,
  type PendingWant,
  pendingWantOf,
  SetupBookingOver,
  sameWant,
  savePendingWant,
} from './want-setup.js'

/**
 * Booking the want a folder keeps, so it's ordered once and never lost. The want stays kept through
 * a failed read, a closed app and a restart. A booking its person approved stays until its order
 * ended, bound to that order, since funding it takes their approval and only the want leads back to
 * it. Any other want is let go as its order is kept, which any later call carries on by its id.
 * Every change here is made under the folder's sending line, so two processes never both take it.
 */

/** Whether two kept wants are the same one, by the proposal each was kept under. */
const isSame = (a: PendingWant, b: PendingWant): boolean =>
  a.setup || b.setup ? a.setup?.proposal === b.setup?.proposal : sameWant(a.want, b.want)

/** The folder's kept want when it's still `pending`, as it stands now, or null. */
async function stillKept(store: SandboxStore, pending: PendingWant): Promise<PendingWant | null> {
  const now = await loadPendingWant(store)
  return now && isSame(now, pending) ? now : null
}

/** A want that went out, with the order it went out as, kept in the want's place. */
export interface TakenWant {
  orderId: string
  as: TakenAs
  want: PendingWant
}

const saveTaken = (store: SandboxStore, taken: TakenWant) =>
  write(store, 'want', { want: null, taken: { ...taken } })

/** The last want that went out from this folder, until it keeps another, or null. */
export async function loadTakenWant(store: SandboxStore): Promise<TakenWant | null> {
  const text = await store.read('want')
  if (text === null) return null
  const { taken } = readJson(text, 'want')
  if (typeof taken !== 'object' || taken === null) return null
  const { orderId, as, want } = taken as Record<string, unknown>
  if (typeof orderId !== 'string' || (as !== 'order' && as !== 'thread')) return null
  if (typeof want !== 'object' || want === null) return null
  const read = pendingWantOf(want as Record<string, unknown>)
  return read ? { orderId, as, want: read } : null
}

/**
 * The same want this folder sent out and hasn't seen end, such as when a run stopped before it
 * answered, or null for none. With no want given, whichever went out last.
 */
export async function wantUnderWay(
  store: SandboxStore,
  services: Pick<SandboxServices, 'threads' | 'unfinished'>,
  want: Want | null,
): Promise<TakenWant | null> {
  const taken = await loadTakenWant(store)
  if (!taken || (want && !sameWant(taken.want.want, want))) return null
  const open = taken.as === 'thread' ? await services.threads() : await services.unfinished()
  return open.some((r) => r.orderId === taken.orderId) ? taken : null
}

/** Refuses when `pending` is gone from the folder or bound to an order, naming that order. */
async function checkKept(store: SandboxStore, pending: PendingWant): Promise<PendingWant> {
  const now = await stillKept(store, pending)
  if (now?.order) throw new WantTaken({ orderId: now.order.id, as: 'order' })
  if (now) return now
  const taken = await loadTakenWant(store)
  throw new WantTaken(taken && isSame(taken.want, pending) ? taken : null)
}

/** Keeps the want that went out as `orderId` again, unless the folder has kept another since. */
async function giveBack(store: SandboxStore, orderId: string): Promise<void> {
  const taken = await loadTakenWant(store)
  if (taken?.orderId === orderId) await savePendingWant(store, taken.want)
}

/** The claim of a kept want booked within a mandate: it's let go as its order is kept. */
export function wantClaim(store: SandboxStore, pending: PendingWant, as: TakenAs): OrderClaim {
  return {
    check: async () => {
      await checkKept(store, pending)
    },
    taken: async (orderId) =>
      saveTaken(store, { orderId, as, want: await checkKept(store, pending) }),
    asked: async (requestId) => {
      const now = await stillKept(store, pending)
      if (now) await savePendingWant(store, { ...now, heldRequest: requestId })
    },
    refused: (orderId) => giveBack(store, orderId),
  }
}

/**
 * The claim of a booking a person decides by `requestId`, for whichever run orders it, after a
 * restart too. The kept want that names the request is let go as the order is kept. Where the folder
 * keeps that want no more, as once its person asked for something else, the booking they approved
 * still goes out.
 */
export function heldWantClaim(store: SandboxStore, requestId: string): OrderClaim {
  return {
    check: async () => {},
    taken: async (orderId) => {
      const now = await loadPendingWant(store)
      if (now?.heldRequest === requestId)
        await saveTaken(store, { orderId, as: 'order', want: now })
    },
    asked: async () => {},
    refused: (orderId) => giveBack(store, orderId),
  }
}

/** The claim of a booking its person approved: the want stays, bound to the order it went out as. */
function approvedClaim(store: SandboxStore, pending: PendingWant): OrderClaim {
  return {
    check: async () => {
      await checkKept(store, pending)
    },
    taken: async (orderId) => {
      const now = await checkKept(store, pending)
      await savePendingWant(store, { ...now, order: { id: orderId, ...heldNow(store) } })
    },
    // Its person approved it already, with the setup, so it never waits on them again.
    asked: async () => {},
    refused: async (orderId) => {
      const now = await stillKept(store, pending)
      if (now?.order?.id === orderId) await savePendingWant(store, withoutOrder(now))
    },
  }
}

const withoutOrder = ({ order: _, ...rest }: PendingWant): PendingWant => rest

const heldNow = (store: SandboxStore): Pick<KeptOrder, 'at' | 'by'> => {
  const by = store.process?.name()
  return { at: Date.now(), ...(by ? { by } : {}) }
}

/** How long another process holds an order it stopped telling of, in milliseconds: the order's own life. */
const HELD_MS = 600_000

/** Whether another process that may still run is seeing the order through. */
const heldElsewhere = (store: SandboxStore, { by, at }: KeptOrder): boolean => {
  if (by === undefined || by === store.process?.name()) return false
  return Date.now() - at < HELD_MS && !store.process?.ended(by)
}

const elsewhere = ({ at }: KeptOrder) => ({
  kind: 'elsewhere' as const,
  until: BigInt(Math.ceil((at + HELD_MS) / 1000)),
})

/** Lets a kept want go, unless another took its place. */
export const letWantGo = (store: SandboxStore, pending: PendingWant): Promise<void> =>
  whileSending(store, async () => {
    if (await stillKept(store, pending)) await savePendingWant(store, null)
  })

/**
 * Lets a kept want go once the purchase that answers the very same ask is on the lock, so nothing
 * tells its person it still waits. One worded differently may be another errand, and one that
 * hasn't landed may still come to nothing, so both leave the want kept.
 */
export async function letBoughtGo(
  store: SandboxStore,
  pending: PendingWant,
  { earlier }: AlreadyBought,
): Promise<void> {
  const landed = ['booked', 'awaiting_seller', 'ended'].includes(earlier.state)
  if (landed && earlier.likeness === 'same') await letWantGo(store, pending)
}

/** How booking what a person approved ended, or why this call didn't book it. */
export type KeptBookingOutcome =
  | ApprovedBookingOutcome
  /** Its person moved the setup to a business they already have, so it approved no booking. */
  | { kind: 'moved' }
  /** Another process on the folder took it up, and this one can from `until`, in unix seconds. */
  | { kind: 'elsewhere'; until: bigint }
  /** It went out already and its order ended, or the folder let it go. */
  | { kind: 'taken'; order: WantTaken['order'] }

/** What booking a kept want calls, and what reports it, which a caller may leave out. */
type KeptWantServices = Pick<SandboxServices, 'buy' | 'unfinished' | 'read' | 'heldFor'> &
  Partial<Pick<SandboxServices, 'reportWant'>>

type Bookable = PendingWant & { booked: BookedWant }
type BookingOptions = Omit<
  Parameters<typeof bookSetupBooking>[2],
  'store' | 'options' | 'passedOver' | 'claim' | 'resume' | 'said' | 'reports'
> & { store: SandboxStore }

/** The bookings this process is seeing through, by place and proposal, so a second call joins one. */
const running = new Map<string, Promise<KeptBookingOutcome>>()

/**
 * Books exactly what a kept want's setup approved, once across every process on the folder. The
 * want is taken under the folder's sending line and stays kept until its order ended. An order it
 * went out as already is carried on with the same approval, so a run that stopped or failed part
 * way is picked up by the next call. A failure leaves the want kept, unless nothing can book it
 * any more, which `SetupBookingOver` says.
 */
export function bookKeptBooking(
  services: KeptWantServices,
  pending: Bookable,
  o: BookingOptions,
): Promise<KeptBookingOutcome> {
  const { place } = o.store
  const key = place === undefined ? null : `${place}:${pending.setup?.proposal ?? ''}`
  const now = key === null ? undefined : running.get(key)
  if (now) return now
  const run = book(services, pending, o)
  if (key === null) return run
  running.set(key, run)
  const over = () => running.delete(key)
  run.then(over, over)
  return run
}

async function book(
  services: KeptWantServices,
  pending: Bookable,
  o: BookingOptions,
): Promise<KeptBookingOutcome> {
  const { store } = o
  const got = await whileSending(store, async (): Promise<PendingWant | KeptBookingOutcome> => {
    const now = await stillKept(store, pending)
    if (!now) {
      const taken = await loadTakenWant(store)
      return { kind: 'taken', order: taken && isSame(taken.want, pending) ? taken : null }
    }
    if (!now.order) return now
    if (heldElsewhere(store, now.order)) return elsewhere(now.order)
    const held = { ...now, order: { id: now.order.id, ...heldNow(store) } }
    await savePendingWant(store, held)
    return held
  })
  if ('kind' in got) return got
  const { booked = pending.booked, options, passedOver } = got
  const claim = approvedClaim(store, pending)
  try {
    const from = got.order ? await standsAt(services, got.order.id) : null
    if (got.order && from === 'never sent') {
      await whileSending(store, () => claim.refused(got.order?.id ?? ''))
    }
    const outcome = await bookSetupBooking(
      typeof from === 'object' && from !== null
        ? { ...services, buy: async () => from.ended }
        : services,
      booked,
      {
        ...o,
        reports: got,
        said: saidOf(pending.want),
        ...(options ? { options } : {}),
        ...(passedOver === undefined ? {} : { passedOver }),
        ...(got.order && from === 'open' ? { resume: got.order.id } : { claim }),
      },
    )
    if (outcome.kind === 'unapproved') return await unapproved(pending, o)
    const { orderId } = outcome.outcome.order
    await whileSending(store, async () => {
      const now = await stillKept(store, pending)
      if (now) await saveTaken(store, { orderId, as: 'order', want: withoutOrder(now) })
    })
    return outcome
  } catch (error) {
    if (error instanceof WantTaken) {
      const now = await stillKept(store, pending)
      return now?.order ? elsewhere(now.order) : { kind: 'taken', order: error.order }
    }
    if (error instanceof AlreadyBought) {
      // Another folder or machine of the business bought what the person approved.
      await letBoughtGo(store, pending, error)
      await letOrderGo(store, pending)
      throw error
    }
    // An order its own rules refuse, such as one past its deadlines, is never sent later either.
    // One that went out is still there to carry on, whatever failed since.
    const sent = (await stillKept(store, pending))?.order !== undefined
    const over =
      error instanceof RangeError && !sent
        ? new SetupBookingOver(`Nothing was ordered. ${error.message}`, { cause: error })
        : error
    if (over instanceof SetupBookingOver) await letWantGo(store, pending)
    else await letOrderGo(store, pending)
    throw over
  }
}

/** Lets any process carry the order on, once this one stopped seeing it through. */
const letOrderGo = (store: SandboxStore, pending: PendingWant): Promise<void> =>
  whileSending(store, async () => {
    const now = await stillKept(store, pending)
    if (!now?.order || heldElsewhere(store, now.order)) return
    const { by: _, ...order } = now.order
    await savePendingWant(store, { ...now, order })
  }).catch(() => {})

/** Where the order a booking went out as stands: open in the folder, ended, or never sent. */
async function standsAt(
  services: Pick<SandboxServices, 'unfinished' | 'read' | 'heldFor'>,
  orderId: string,
): Promise<'open' | 'never sent' | { ended: ServiceBuyOutcome }> {
  if ((await services.unfinished()).some((r) => r.orderId === orderId)) return 'open'
  try {
    return { ended: await outcomeOf(services, await services.read(orderId)) }
  } catch (error) {
    if (error instanceof AvowApiError && error.status === 404) return 'never sent'
    throw error
  }
}

/** How an order the folder no longer sees through ended, as `buy` would have said. */
async function outcomeOf(
  services: Pick<SandboxServices, 'heldFor'>,
  order: ServiceOrder,
): Promise<ServiceBuyOutcome> {
  if (order.status === 'accepted') return { ok: true, order }
  const reason =
    order.status === 'declined'
      ? order.decline.reason
      : order.status === 'withdrawn'
        ? 'order.withdrawn'
        : order.status === 'reserved'
          ? 'acceptance.missed'
          : 'order.expired'
  const { commitmentId } = order
  const money = moneyAtEnd(await services.heldFor(order), { reason, order }, commitmentId)
  return { ok: false, reason, order, money }
}

/**
 * Why Avow serves no approval of the booking. A setup its person moved never approved one, and the
 * want is kept to book within their business's mandate. Any other approved none for good.
 */
async function unapproved(
  pending: PendingWant,
  o: BookingOptions,
): Promise<{ kind: 'moved' } | { kind: 'unapproved' }> {
  const { store, screenUrl, fetch } = o
  const standing = await readSetupStanding({
    store,
    ...(screenUrl === undefined ? {} : { screenUrl }),
    ...(fetch ? { fetch } : {}),
  })
  if (standing && setupMoved(standing.request)) {
    await whileSending(store, async () => {
      const now = await stillKept(store, pending)
      if (now) await savePendingWant(store, { ...now, moved: true })
    })
    return { kind: 'moved' }
  }
  const state = standing?.request.status.state
  if (state !== 'waiting' && state !== 'executing') await letWantGo(store, pending)
  return { kind: 'unapproved' }
}

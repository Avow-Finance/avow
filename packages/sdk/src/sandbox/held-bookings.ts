import {
  isApprovalRequestId,
  type ServiceOfferVersion,
  serviceOfferVersionJson,
  toWire,
} from '@avow-finance/spec'
import { type Hex, isHex } from 'viem'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/** The booking a request asks about, as the folder keeps it until the request is over. */
export interface HeldBooking {
  requestId: string
  /** The id Avow holds the seller's firm quote under, which the agent withdraws it by. */
  askId: string | null
  /** The version the order names, whole, at the price held. */
  offer: ServiceOfferVersion
  quantity: number
  builtAt: bigint
  commitmentId: Hex
  salt: Hex
  /** The purchase the booking was opened as, which its order carries on. */
  purchaseId: string
  /** Why the agent chose this seller, for the receipt. */
  chosen: string | null
  /** When the administrator's approval of it lapses at the latest. */
  lapsesAt: bigint
  /** The minutes from UTC the person's want named, which times are said in, or null for none. */
  offsetMinutes: number | null
  /** Whether its order ended, however it did, so it's never ordered again. */
  ended: boolean
}

const HASH = /^0x[0-9a-f]{64}$/i

function readHeld(v: unknown): HeldBooking | null {
  if (!isRecord(v)) return null
  const offer = serviceOfferVersionJson.safeParse(v.offer)
  const { requestId, askId, quantity, builtAt, commitmentId, salt, purchaseId, chosen } = v
  const whole = (n: unknown): n is string => typeof n === 'string' && /^\d+$/.test(n)
  if (!offer.success || typeof requestId !== 'string' || !isApprovalRequestId(requestId))
    return null
  if (typeof quantity !== 'number' || !whole(builtAt) || !whole(v.lapsesAt)) return null
  if (typeof commitmentId !== 'string' || !HASH.test(commitmentId)) return null
  if (typeof salt !== 'string' || !isHex(salt) || typeof purchaseId !== 'string') return null
  return {
    requestId,
    askId: typeof askId === 'string' ? askId : null,
    offer: offer.data as ServiceOfferVersion,
    quantity,
    builtAt: BigInt(builtAt),
    commitmentId: commitmentId as Hex,
    salt,
    purchaseId,
    chosen: typeof chosen === 'string' ? chosen : null,
    lapsesAt: BigInt(v.lapsesAt),
    offsetMinutes: Number.isInteger(v.offsetMinutes) ? (v.offsetMinutes as number) : null,
    ended: v.ended === true,
  }
}

/** The bookings a folder keeps at a held price. */
export async function heldRequests(store: SandboxStore): Promise<HeldBooking[]> {
  const text = await store.read('held-bookings')
  const json = text ? readJson(text, 'held-bookings') : {}
  return (Array.isArray(json.bookings) ? json.bookings : []).flatMap((v) => readHeld(v) ?? [])
}

/** Changes the bookings a folder keeps at a held price, one change at a time. */
export const changeHeld = (store: SandboxStore, next: (kept: HeldBooking[]) => HeldBooking[]) =>
  inTurn(store, async () =>
    write(store, 'held-bookings', {
      bookings: next(await heldRequests(store)).map((b) => toWire(b)),
    }),
  )

/** The booking a request asked about at a held price, or null when the folder keeps none for it. */
export const heldBooking = async (
  store: SandboxStore,
  requestId: string,
): Promise<HeldBooking | null> =>
  (await heldRequests(store)).find((b) => b.requestId === requestId) ?? null

/** The minutes from UTC where the person is, by the newest booking a want of theirs asked about. */
export const personOffset = async (store: SandboxStore): Promise<number | null> =>
  (await heldRequests(store)).findLast((b) => b.offsetMinutes !== null)?.offsetMinutes ?? null

/** The request that asks about a commitment at a held price, or null when the folder keeps none. */
export const heldRequestFor = async (
  store: SandboxStore,
  commitmentId: Hex,
): Promise<string | null> =>
  (await heldRequests(store)).find(
    (b) => b.commitmentId.toLowerCase() === commitmentId.toLowerCase(),
  )?.requestId ?? null

/** Notes that the order for a commitment ended, so carrying its request on orders nothing more. */
export const heldOrderEnded = async (store: SandboxStore, commitmentId: Hex): Promise<void> => {
  if ((await heldRequestFor(store, commitmentId)) === null) return
  const id = commitmentId.toLowerCase()
  await changeHeld(store, (kept) =>
    kept.map((b) => (b.commitmentId.toLowerCase() === id ? { ...b, ended: true } : b)),
  )
}

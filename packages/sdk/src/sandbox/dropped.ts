import { type Hex, isHex } from 'viem'
import { AvowApiError } from '../http.js'
import { inTurn, isRecord, readJson, type SandboxStore, whileSending, write } from './store.js'

/**
 * The orders and threads a person asked this agent to drop. The folder keeps each one before Avow
 * is asked to take it back, and the agent reads them where it makes a reserve, so nothing new is
 * funded for one whatever Avow answers, after a restart too. A drop covers that one order or thread
 * and no other purchase of the same thing.
 */
interface Dropped {
  orderId: string
  commitmentId: Hex
  /** When it was dropped, in unix seconds. */
  at: bigint
}

/** How long a drop is kept, in seconds, long past when any order or thread could be funded. */
const KEPT_FOR = 30n * 86_400n

function readDropped(v: unknown): Dropped | null {
  if (!isRecord(v) || typeof v.orderId !== 'string' || typeof v.at !== 'string') return null
  if (!isHex(v.commitmentId) || !/^\d+$/.test(v.at)) return null
  return { orderId: v.orderId, commitmentId: v.commitmentId, at: BigInt(v.at) }
}

export function drops(store: SandboxStore, now: () => bigint) {
  async function all(): Promise<Dropped[]> {
    const text = await store.read('dropped')
    const json = text ? readJson(text, 'dropped') : {}
    return (Array.isArray(json.dropped) ? json.dropped : []).flatMap((v) => readDropped(v) ?? [])
  }
  return {
    /** Keeps a drop. It holds the sending line, so two processes never write over each other. */
    async keep(orderId: string, commitmentId: Hex): Promise<void> {
      const add = () =>
        inTurn(store, async () => {
          const others = (await all()).filter(
            (d) => d.orderId !== orderId && d.at > now() - KEPT_FOR,
          )
          const dropped = [...others, { orderId, commitmentId, at: now() }]
          await write(store, 'dropped', { dropped: dropped.map((d) => ({ ...d, at: `${d.at}` })) })
        })
      // A line another process never lets go of can't keep a drop from being kept.
      await whileSending(store, add).catch(add)
    },
    /** Whether the order or thread that books this commitment was dropped. */
    has: async (commitmentId: Hex): Promise<boolean> =>
      (await all()).some((d) => d.commitmentId.toLowerCase() === commitmentId.toLowerCase()),
    /** The commitment a dropped order or thread would have booked, or null for one never dropped. */
    commitmentOf: async (orderId: string): Promise<Hex | null> =>
      (await all()).find((d) => d.orderId === orderId)?.commitmentId ?? null,
  }
}

/** What's held for an order whose withdrawal Avow hasn't confirmed, as the lock was read. */
export type DroppedMoney =
  | { at: 'nothing' }
  /** The lock took its reserve, which `state` says more of. */
  | { at: 'on_lock'; state: string; receipt: string | null }
  | { at: 'may_land'; receipt: string | null }
  | { at: 'unread' }

const CANCEL =
  "Where free cancellation is still open, your person can cancel it in Avow's console, and commitments says until when."

function moneySentence(money: DroppedMoney): string {
  if (money.at === 'nothing') return 'Your lock holds nothing for it.'
  if (money.at === 'unread') {
    return "Your lock couldn't be read, so whether it holds a reserve from before isn't known. Ask again in a minute."
  }
  const receipt = money.receipt ? ` Its receipt is ${money.receipt}` : ''
  if (money.at === 'may_land') {
    return `A reserve was already on its way and may still reach your lock, so ask again in three minutes. ${CANCEL}${receipt}`
  }
  return money.state === 'released'
    ? `Your lock held a reserve for it and has given it back.${receipt}`
    : `Your lock already holds a reserve for it, made before this, and its terms still stand. ${CANCEL}${receipt}`
}

/** Avow didn't confirm that an order was taken back. This agent funds nothing new for it anyway. */
export class WithdrawalUnconfirmed extends Error {
  readonly reason: AvowApiError['reason']
  readonly money: DroppedMoney

  constructor(orderId: string, money: DroppedMoney, cause: unknown) {
    const why = (cause instanceof Error ? cause.message : String(cause)).replace(/[.!?]?$/, '.')
    super(
      `Avow hasn't confirmed that order ${orderId} is withdrawn. ${why} This agent funds nothing new for it all the same. ${moneySentence(money)}`,
      { cause },
    )
    this.name = 'WithdrawalUnconfirmed'
    this.reason = cause instanceof AvowApiError ? cause.reason : null
    this.money = money
  }
}

import { isOrderId } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { AvowApiError } from '../http.js'
import { inTurn, isRecord, type SandboxStore, whileSending, write } from './store.js'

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

/**
 * The folder's record of dropped orders is there and can't be read in full. Which orders were
 * dropped isn't known then, so nothing is funded until somebody puts the record right.
 */
export class DroppedUnread extends Error {
  constructor() {
    super(
      "This agent's record of the orders your person dropped can't be read, so it can't tell whether this is one of them, and it funds nothing new until that's put right. The record is dropped.json in the agent's .avow folder. Tell your person, since deleting it forgets every order they dropped.",
    )
    this.name = 'DroppedUnread'
  }
}

const HASH = /^0x[0-9a-f]{64}$/i

function readDropped(v: unknown): Dropped {
  if (!isRecord(v)) throw new DroppedUnread()
  const { orderId, commitmentId, at } = v
  if (typeof orderId !== 'string' || !isOrderId(orderId)) throw new DroppedUnread()
  if (typeof commitmentId !== 'string' || !HASH.test(commitmentId)) throw new DroppedUnread()
  if (typeof at !== 'string' || !/^\d+$/.test(at)) throw new DroppedUnread()
  return { orderId, commitmentId: commitmentId as Hex, at: BigInt(at) }
}

export function drops(store: SandboxStore, now: () => bigint) {
  /** Every drop kept. Only a record that was never written means none, and any other is whole. */
  async function all(): Promise<Dropped[]> {
    const text = await store.read('dropped')
    if (text === null) return []
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new DroppedUnread()
    }
    if (!isRecord(json) || !Array.isArray(json.dropped)) throw new DroppedUnread()
    return json.dropped.map(readDropped)
  }
  return {
    /**
     * Keeps a drop of whatever `find` says stands, and answers with it. One with no commitment is
     * another agent's, and nothing is kept. It finds and keeps in the one turn on the sending line,
     * so no order can take the other's place in between, and two processes never write over each
     * other. A record that can't be read is left as it is, since nothing is funded beside one.
     */
    async keep<T extends { orderId: string; commitmentId: Hex | null }>(
      find: () => Promise<T>,
    ): Promise<T> {
      const add = async () => {
        const found = await find()
        const { orderId, commitmentId } = found
        if (!commitmentId) return found
        await inTurn(store, async () => {
          const others = (await all()).filter(
            (d) => d.orderId !== orderId && d.at > now() - KEPT_FOR,
          )
          const dropped = [...others, { orderId, commitmentId, at: now() }]
          await write(store, 'dropped', { dropped: dropped.map((d) => ({ ...d, at: `${d.at}` })) })
        }).catch((error: unknown) => {
          if (!(error instanceof DroppedUnread)) throw error
        })
        return found
      }
      // A line another process never lets go of can't keep a drop from being kept.
      return whileSending(store, add).catch(add)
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

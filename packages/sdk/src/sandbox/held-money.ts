import type { LockedBacking } from '@avow-finance/verifier'
import type { Hex } from 'viem'
import { PurchaseUnsettled } from './intents.js'

/**
 * What a commitment holds of its business's money, which one reader decides and every answer goes
 * through. The money is where the lock says it is. What Avow says of a request or an order never
 * settles it alone, since a person's passkey can fund a reserve the agent never sent, and a no can
 * come after it.
 */

declare const readFromLock: unique symbol

/**
 * Nothing is held for a commitment and nothing of it can still land. Only `moneyReader` gives one,
 * so an answer that says nothing was reserved has to have asked it.
 */
export interface NothingHeld {
  readonly at: 'nothing'
  readonly [readFromLock]: true
}

export type HeldMoney =
  | NothingHeld
  /** The lock took the reserve. It may have gone back since, as `state` says. */
  | { readonly at: 'on_lock'; readonly state: LockedBacking['state'] }
  /** Nothing is on the lock yet, and a reserve Avow approved can still reach it. */
  | { readonly at: 'may_land' }
  /** The lock couldn't be read. */
  | { readonly at: 'unread' }

const NOTHING = { at: 'nothing' } as NothingHeld

export interface MoneyReads {
  /** What the business's own lock holds for the commitment, or null for nothing. It throws unread. */
  held(commitmentId: Hex): Promise<Pick<LockedBacking, 'state'> | null>
  /** Whether this agent ever agreed to terms for it, or null where its records don't say. */
  tried(commitmentId: Hex): Promise<boolean | null>
  /** Whether Avow ever approved its reserve, or null where nothing says. */
  approved(commitmentId: Hex): Promise<boolean | null>
  /** Whether the chain shows that no reserve approved for it can land any more. */
  neverLands(commitmentId: Hex, acceptBy: bigint): Promise<boolean>
}

export const moneyReader =
  (reads: MoneyReads) =>
  /** What a commitment holds now, by the lock first. It never throws, and says when it can't tell. */
  async (o: {
    commitmentId: Hex
    /** When its seller can no longer accept it, by its terms. */
    acceptBy: bigint
    /**
     * Whether Avow just answered this very run that it approved no reserve, by refusing one or by
     * taking the order back, so an approval nothing speaks of isn't taken for one.
     */
    approvedNone?: boolean
  }): Promise<HeldMoney> => {
    const { commitmentId, acceptBy } = o
    try {
      // Avow approves a reserve only on terms this agent signed, so one with none was never held.
      if ((await reads.tried(commitmentId)) === false) return NOTHING
      const backing = await reads.held(commitmentId)
      if (backing) return { at: 'on_lock', state: backing.state }
    } catch {
      return { at: 'unread' }
    }
    try {
      const approved = await reads.approved(commitmentId)
      if (approved === false || (approved === null && o.approvedNone === true)) return NOTHING
      return (await reads.neverLands(commitmentId, acceptBy)) ? NOTHING : { at: 'may_land' }
    } catch {
      // The lock was read and holds none, and nothing says whether one was approved.
      return { at: 'may_land' }
    }
  }

/** The lock couldn't be read as an order ended, so it's kept and nothing is said of its money. */
export class HeldUnread extends Error {
  readonly reason = 'service.unavailable' as const
  constructor(cause?: unknown) {
    super(
      "Your lock couldn't be read, so this can't say whether money is reserved for this order. The order is kept. Ask again in a minute.",
      { cause },
    )
    this.name = 'HeldUnread'
  }
}

/** Whether nothing is held and nothing can be: none ever was, or the lock gave it back. */
export const isOver = (money: HeldMoney): boolean =>
  money.at === 'nothing' || (money.at === 'on_lock' && money.state === 'released')

/**
 * What an order that ended holds: nothing, or a reserve the lock gave back. Anything else hasn't
 * ended, so it throws and the order stays to carry on.
 */
export function settledMoney(money: HeldMoney, commitmentId: Hex): HeldMoney {
  if (money.at === 'unread') throw new HeldUnread()
  if (isOver(money)) return money
  throw new PurchaseUnsettled(commitmentId)
}

/**
 * The money of an order as it ended. A seller that never accepted leaves the reserve on the lock
 * until it goes back, so that ending says what's held, and every other has to be settled.
 */
export const moneyAtEnd = (
  money: HeldMoney,
  ending: { reason: string; order: { status: string } },
  commitmentId: Hex,
): HeldMoney =>
  ending.reason === 'acceptance.missed' || ending.order.status === 'reserved'
    ? money
    : settledMoney(money, commitmentId)

import {
  comparePurchases,
  PURCHASE_RETRY_WINDOW,
  type PurchaseAsk,
  type PurchaseStanding,
  purchaseKeys,
  purchaseOpenJson,
  purchaseWordsKey,
  SANDBOX_PATHS,
  toWire,
} from '@avow-finance/spec'
import { type Hex, zeroHash } from 'viem'
import { AvowApiError, type AvowRequest } from '../http.js'

export interface Held {
  purchaseId: string
  ask: PurchaseAsk
  openedAt: bigint
  /** When its newest attempt opened. */
  triedAt: bigint
  after: string | null
  closed: boolean
  /** Who opened it first, whose words the ask holds. */
  openedBy: string
  signer: string
  commitmentId: Hex
  expiresAt: bigint
}

/**
 * Avow's purchase routes held in memory, by the rules `SANDBOX_PATHS.purchases` gives, for tests of
 * what the SDK does with their answers. A test approves a reserve or settles one by hand.
 */
export function avowPurchases(now: () => bigint) {
  const purchases: Held[] = []
  const approvals = new Map<Hex, { approvedAt: bigint; expiry: bigint; acceptBy: bigint }>()
  const over = new Set<Hex>()
  const superseded = new Set<Hex>()
  /** When settlement saw a seller's acceptance, by commitment. */
  const accepted = new Map<Hex, bigint>()
  let served = true

  const refuse = (status: number, reason: string, message = reason): never => {
    throw new AvowApiError(message, {
      status,
      reason: reason as never,
      requestId: zeroHash,
      definite: true,
    })
  }
  const stage = (p: Held): PurchaseStanding['stage'] => {
    if (p.closed || over.has(p.commitmentId)) return { at: 'over' }
    const a = approvals.get(p.commitmentId)
    if (a) {
      const acceptedAt = accepted.get(p.commitmentId) ?? null
      return { at: 'approved', ...a, acceptedAt, termsHash: zeroHash, subject: null }
    }
    return p.expiresAt > now() ? { at: 'waiting', expiresAt: p.expiresAt } : { at: 'over' }
  }
  /** Whether the newest thing that happened to it, or still can, is within the hour. */
  const recent = (p: Held): boolean => {
    const a = approvals.get(p.commitmentId)
    const least = (x: bigint, y: bigint) => (x < y ? x : y)
    const until = a ? (accepted.get(p.commitmentId) ?? a.acceptBy) : p.expiresAt
    return (
      least(now(), until) > now() - PURCHASE_RETRY_WINDOW ||
      newest(p) > now() - PURCHASE_RETRY_WINDOW
    )
  }
  const newest = (p: Held): bigint =>
    accepted.get(p.commitmentId) ?? approvals.get(p.commitmentId)?.approvedAt ?? p.triedAt
  const standing = (p: Held, reader: string): PurchaseStanding => ({
    purchaseId: p.purchaseId,
    // Another agent's words are its own person's.
    ask: p.openedBy === reader ? p.ask : { ...p.ask, words: null },
    wordsKey: purchaseWordsKey(p.ask.words, p.ask.quantity),
    openedAt: p.openedAt,
    newestAt: newest(p),
    recent: recent(p),
    yours: p.signer === reader,
    commitmentId: p.commitmentId,
    stage: stage(p),
  })

  function open(json: unknown, signer: string) {
    const body = purchaseOpenJson.parse(json)
    if (superseded.has(body.commitmentId)) return refuse(409, 'purchase.superseded')
    const same = purchases.find((p) => p.commitmentId === body.commitmentId)
    if (same) return { opened: true, purchase: standing(same, signer) }
    const take = (p: Held) => {
      superseded.add(p.commitmentId)
      const { commitmentId, expiresAt } = body
      Object.assign(p, { signer, commitmentId, expiresAt, triedAt: now() })
      return { opened: true, purchase: standing(p, signer) }
    }
    const named = purchases.find((p) => p.purchaseId === body.purchaseId)
    if (named) {
      if (named.closed) return refuse(409, 'purchase.superseded')
      return stage(named).at === 'approved'
        ? { opened: false, purchase: standing(named, signer) }
        : take(named)
    }
    const after = body.match.by === 'ask' ? body.match.after : null
    if (body.match.by === 'ask') {
      const { past = [] } = body.match
      const from = after === null ? -1 : purchases.findIndex((p) => p.purchaseId === after)
      if (after !== null && from === -1) return refuse(404, 'purchase.unknown')
      for (const p of purchases.slice(from + 1).reverse()) {
        const likeness = comparePurchases(purchaseKeys(p.ask), purchaseKeys(body.ask))
        if (p.closed || likeness === 'different') continue
        if (!recent(p) && !(after !== null && p.after === after)) continue
        // The chain shows it came to nothing, which Avow takes once its approval has ended.
        const { expiry } = approvals.get(p.commitmentId) ?? {}
        if (past.includes(p.purchaseId) && expiry !== undefined && expiry <= now()) continue
        const at = stage(p).at
        if (at === 'over') p.closed = likeness === 'same'
        else if (at === 'waiting' && p.signer === signer && likeness === 'same') return take(p)
        else return { opened: false, purchase: standing(p, signer) }
      }
    }
    const made: Held = {
      purchaseId: body.purchaseId,
      ask: body.ask,
      openedAt: now(),
      triedAt: now(),
      after,
      closed: false,
      openedBy: signer,
      signer,
      commitmentId: body.commitmentId,
      expiresAt: body.expiresAt,
    }
    purchases.push(made)
    return { opened: true, purchase: standing(made, signer) }
  }

  /** The answer to a request on one of the two paths, or null for any other path. */
  function answer(path: string, body: unknown, signer: string): object | null {
    if (path !== SANDBOX_PATHS.purchases && path !== SANDBOX_PATHS.purchasesRecent) return null
    if (!served) return refuse(404, 'request.invalid', 'There is no such route')
    if (path === SANDBOX_PATHS.purchases) return toWire(open(body, signer)) as object
    const { purchaseId } = body as { purchaseId: string | null }
    const found = purchases.filter((p) => purchaseId === null || p.purchaseId === purchaseId)
    return toWire({ purchases: found.reverse().map((p) => standing(p, signer)) }) as object
  }

  return {
    purchases,
    answer,
    /** The two routes as `avowRequests` sends to them, signed by `signer`. */
    asAgent:
      (signer: string) =>
      async <T>(r: AvowRequest<T>): Promise<T> => {
        const json = answer(r.path, r.body, signer) ?? refuse(404, 'order.unknown')
        const read = r.read(json, { digest: zeroHash, audience: '' })
        return read.ok ? read.value : refuse(200, read.reason)
      },
    /** Has Avow approve the reserve for an attempt, unless a newer one took its place. */
    approve(commitmentId: Hex, lasts = 120n): boolean {
      if (superseded.has(commitmentId)) return false
      const at = now()
      approvals.set(commitmentId, { approvedAt: at, expiry: at + lasts, acceptBy: at + 900n })
      return true
    },
    /** Settlement saw the seller accept. */
    accept: (commitmentId: Hex) => void accepted.set(commitmentId, now()),
    /** Settlement saw that nothing of a commitment can stand. */
    settle: (commitmentId: Hex) => over.add(commitmentId),
    /** A deployment from before the routes, or with `false`, one that serves them since. */
    unserved(absent = true) {
      served = !absent
    },
  }
}

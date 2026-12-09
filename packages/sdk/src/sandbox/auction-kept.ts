import {
  type BidSubmission,
  noticeDomain,
  parseBidSubmission,
  parseSigned,
  parseSignedNotice,
  type Signed,
  type SignedNotice,
  signedNoticeDigest,
  type Timestamp,
  timestampJson,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * The notices this folder's agent posted and the bids it signed, as `auctions` in `.avow` keeps
 * them. Each is kept before it's sent, so a send that ends with no answer goes again unchanged and
 * Avow answers the same notice or bid with what it already holds. A bid keeps Avow's receipt once
 * it comes back, which the agent later holds the outcome to. Everything is read back through the
 * spec's parsers, so a file this build can't read is refused whole.
 */

/** A bid this agent signed, and Avow's receipt for it once Avow answered. */
export interface KeptBid {
  submission: BidSubmission
  bidHash: Hex
  receipt: Signed<Timestamp> | null
}

/** A notice this agent posted, or one it bid on, with its bid. */
export type KeptAuction =
  | { role: 'poster'; noticeHash: Hex; notice: SignedNotice }
  | { role: 'bidder'; noticeHash: Hex; notice: SignedNotice; bid: KeptBid }

const unreadable = () =>
  new Error("The sandbox's auctions file isn't readable. Move it aside to start over.")

function readKept(v: unknown, chainId: number): KeptAuction {
  if (!isRecord(v) || typeof v.noticeHash !== 'string') throw unreadable()
  const notice = parseSignedNotice(v.notice, { chainId })
  if (!notice.ok) throw unreadable()
  const noticeHash = signedNoticeDigest(notice.value)
  if (noticeHash.toLowerCase() !== v.noticeHash.toLowerCase()) throw unreadable()
  if (v.role === 'poster') return { role: 'poster', noticeHash, notice: notice.value }
  if (v.role !== 'bidder' || !isRecord(v.bid)) throw unreadable()
  const domain = noticeDomain(notice.value)
  const expected = { chainId: domain.chainId, lock: domain.verifyingContract }
  const submission = parseBidSubmission(v.bid.submission, expected)
  if (!submission.ok || typeof v.bid.bidHash !== 'string') throw unreadable()
  let receipt: Signed<Timestamp> | null = null
  if (v.bid.receipt !== null) {
    const read = parseSigned(v.bid.receipt, 'Timestamp', timestampJson, expected)
    if (!read.ok) throw unreadable()
    receipt = read.value
  }
  return {
    role: 'bidder',
    noticeHash,
    notice: notice.value,
    bid: { submission: submission.value, bidHash: v.bid.bidHash as Hex, receipt },
  }
}

/** Every notice the folder keeps, oldest first. */
export async function keptAuctions(store: SandboxStore, chainId: number): Promise<KeptAuction[]> {
  const text = await store.read('auctions')
  if (!text) return []
  const json = readJson(text, 'auctions')
  if (!Array.isArray(json.auctions)) throw unreadable()
  return json.auctions.map((v: unknown) => readKept(v, chainId))
}

/** The notice the folder keeps under this digest, or null for none. */
export async function keptAuction(
  store: SandboxStore,
  chainId: number,
  noticeHash: Hex,
): Promise<KeptAuction | null> {
  const hash = noticeHash.toLowerCase()
  return (
    (await keptAuctions(store, chainId)).find((k) => k.noticeHash.toLowerCase() === hash) ?? null
  )
}

const save = (store: SandboxStore, kept: readonly KeptAuction[]) =>
  write(store, 'auctions', { auctions: kept.map((k) => toWire(k)) })

/** Keeps a notice, in place of whatever the folder kept under the same digest. */
export const keepAuction = (store: SandboxStore, chainId: number, entry: KeptAuction) =>
  inTurn(store, async () => {
    const hash = entry.noticeHash.toLowerCase()
    const others = (await keptAuctions(store, chainId)).filter(
      (k) => k.noticeHash.toLowerCase() !== hash,
    )
    await save(store, [...others, entry])
  })

/** Forgets a notice, for a send Avow refused outright, which it never held. */
export const forgetAuction = (store: SandboxStore, chainId: number, noticeHash: Hex) =>
  inTurn(store, async () => {
    const hash = noticeHash.toLowerCase()
    await save(
      store,
      (await keptAuctions(store, chainId)).filter((k) => k.noticeHash.toLowerCase() !== hash),
    )
  })

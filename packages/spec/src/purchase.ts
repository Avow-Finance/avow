import { type Hex, keccak256, stringToHex } from 'viem'
import { z } from 'zod'
import { canonicalJson } from './canonical.js'
import { businessIdJson, bytes32, u64 } from './json-fields.js'
import { SERVICE_NAME_MAX, SERVICE_QUANTITY_MAX } from './service.js'
import type { SectionDisclosure } from './terms.js'
import { type Parsed, parseSectionDisclosure } from './wire.js'

/**
 * One purchase, whatever it takes to make it. An agent that times out, restarts or runs in a second
 * session makes a new commitment id each time it tries, and the lock can't tell that two ids are for
 * the same thing. So a purchase has an intent id of its own, 16 random bytes made before anything is
 * sent, and the agent registers each attempt under it with Avow before it orders. An attempt is one
 * commitment id. Avow approves a reserve for the purchase's newest attempt alone, and takes a newer
 * attempt only while nothing the one before it was approved for can still become a commitment.
 *
 * The intent id lives in these requests and nowhere else. No order, quote or agreement carries it,
 * since a seller reads those with strict parsers and has no use for it.
 *
 * The message an agent signs is the API request that carries one of these bodies, signed with its
 * enrolled key as every signed request is. A purchase grants nothing: every limit is checked where
 * it always was.
 */

/** How long the same ask counts as the one before it asked again, in seconds. */
export const PURCHASE_RETRY_WINDOW = 3600n

/** The longest an attempt may wait for its reserve to be approved, in seconds from its opening. */
export const PURCHASE_ATTEMPT_MAX = 3600n

/** The most characters of a person's words a purchase keeps. */
export const PURCHASE_WORDS_MAX = 500

/** The most purchases one read lists, newest first, and how far back it reaches, in seconds. */
export const PURCHASES_LISTED_MAX = 20
export const PURCHASES_LISTED_WITHIN = 86_400n

const PURCHASE_ID = /^[0-9a-f]{32}$/

/** Whether a value is an intent id: 16 bytes as 32 lower-case hex characters. */
export const isPurchaseId = (v: unknown): v is string =>
  typeof v === 'string' && PURCHASE_ID.test(v)

/** A fresh intent id, which its caller keeps before it sends anything. */
export const newPurchaseId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/**
 * The intent id of a purchase something else already makes one of a kind, such as an award or a
 * booking a person approved, from its 32 bytes. Every machine that carries it out reaches the same id.
 */
export const purchaseIdOf = (unique: Hex): string => {
  if (!/^0x[0-9a-fA-F]{64}$/.test(unique)) throw new RangeError('That is no 32 bytes of hex')
  return unique.slice(2, 34).toLowerCase()
}

/** What an agent is buying, in the few facts that say whether two asks are the same one. */
export interface PurchaseAsk {
  /** The person's own words for it, where the agent was given a want, or null for a named offer. */
  words: string | null
  /** The business id of the supplier the attempt is with. */
  supplier: string
  /** The item, in its supplier's words. */
  item: string
  quantity: number
}

/** Text as asks are compared: letters, digits and decimal points, in one case and one form. */
const plain = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<!\p{N})\.|\.(?!\p{N})/gu, ' ')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .trim()

const keyOf = (value: object): Hex => keccak256(stringToHex(canonicalJson(value)))

/** The person's words and the quantity as one hash, or null for words that say nothing. */
export function purchaseWordsKey(words: string | null, quantity: number): Hex | null {
  const said = words === null ? '' : plain(words)
  return said === '' ? null : keyOf({ words: said, quantity })
}

/** What's bought as one hash: the supplier, the item and the quantity. */
export const purchaseGoodsKey = (a: Omit<PurchaseAsk, 'words'>): Hex =>
  keyOf({ supplier: a.supplier, item: plain(a.item), quantity: a.quantity })

/**
 * Whether two asks are the same one: the same words for the same quantity, or the same quantity of
 * the same item from the same supplier. Neither the price, the budget nor the delivery time tells
 * two asks apart, since a model that asks again works each of them out afresh. An ask that only
 * looks the same costs its person one word, and one missed costs them a second purchase.
 */
export function samePurchaseAsk(a: PurchaseAsk, b: PurchaseAsk): boolean {
  const words = purchaseWordsKey(a.words, a.quantity)
  return (
    (words !== null && words === purchaseWordsKey(b.words, b.quantity)) ||
    purchaseGoodsKey(a) === purchaseGoodsKey(b)
  )
}

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    // PostgreSQL stores no NUL, and no person types one.
    .refine((s) => !s.includes('\0'), 'text with no NUL character')

export const purchaseIdJson = z.string().regex(PURCHASE_ID)

export const purchaseAskJson = z.strictObject({
  words: text(PURCHASE_WORDS_MAX).nullable(),
  supplier: businessIdJson,
  item: text(SERVICE_NAME_MAX),
  quantity: z.number().int().min(1).max(SERVICE_QUANTITY_MAX),
})

/**
 * What an attempt is held against before it opens. `ask` holds it to every purchase of the business
 * that asks for the same thing within the hour, and `after` names the newest one the person has seen
 * when they said to buy another, so only a purchase opened since then counts. A request sent again
 * with the same `after` finds the purchase it made the first time. `id` holds it to its own intent
 * id alone, for a purchase its caller already names one of a kind.
 */
export const purchaseMatchJson = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('ask'), after: purchaseIdJson.nullable() }),
  z.strictObject({ by: z.literal('id') }),
])
export type PurchaseMatch = z.infer<typeof purchaseMatchJson>

/** What an agent sends to open an attempt, before it orders or asks for a reserve. */
export const purchaseOpenJson = z.strictObject({
  purchaseId: purchaseIdJson,
  /** The attempt: the commitment id its reserve will be asked under. */
  commitmentId: bytes32,
  ask: purchaseAskJson,
  /** When the attempt lapses if no reserve was approved for it, in unix seconds. */
  expiresAt: u64,
  match: purchaseMatchJson,
})
export type PurchaseOpen = z.infer<typeof purchaseOpenJson>

/** What an agent sends to read the business's purchases: one by its intent id, or the recent ones. */
export const purchasesReadJson = z.strictObject({ purchaseId: purchaseIdJson.nullable() })

/**
 * Where a purchase's newest attempt stands in Avow's records. `waiting` has no reserve approved yet.
 * `approved` has one, which is on the lock, on its way there or done with, and the lock says which.
 * `over` can never become a commitment, or was cancelled, so nothing of it stands.
 */
export type PurchaseStage =
  | { at: 'waiting'; expiresAt: bigint }
  | {
      at: 'approved'
      /** When Avow approved the reserve, in unix seconds. */
      approvedAt: bigint
      /** The lock takes the reserve only before this. */
      expiry: bigint
      /** The supplier can accept only before this. */
      acceptBy: bigint
      termsHash: Hex
      /** What was bought, as a receipt shows it. */
      subject: SectionDisclosure | null
    }
  | { at: 'over' }

/** A purchase as Avow tells an active agent of its business. */
export interface PurchaseStanding {
  purchaseId: string
  ask: PurchaseAsk
  /** When it was first opened, in unix seconds by Avow's clock. */
  openedAt: bigint
  /** Whether the key that signed the read opened its newest attempt. */
  yours: boolean
  commitmentId: Hex
  stage: PurchaseStage
}

const stageJson = z.discriminatedUnion('at', [
  z.strictObject({ at: z.literal('waiting'), expiresAt: u64 }),
  z.strictObject({
    at: z.literal('approved'),
    approvedAt: u64,
    expiry: u64,
    acceptBy: u64,
    termsHash: bytes32,
    subject: z.unknown(),
  }),
  z.strictObject({ at: z.literal('over') }),
])

export const purchaseStandingJson = z.strictObject({
  purchaseId: purchaseIdJson,
  ask: purchaseAskJson,
  openedAt: u64,
  yours: z.boolean(),
  commitmentId: bytes32,
  stage: stageJson,
})

const INVALID = { ok: false, reason: 'message.invalid' } as const

function standingOf(json: z.infer<typeof purchaseStandingJson>): PurchaseStanding | null {
  const { stage } = json
  if (stage.at !== 'approved') return { ...json, stage }
  if (stage.subject === null) return { ...json, stage: { ...stage, subject: null } }
  const subject = parseSectionDisclosure(stage.subject)
  if (!subject.ok || subject.value.section !== 'subject') return null
  return { ...json, stage: { ...stage, subject: subject.value } }
}

/**
 * Avow's answer to an attempt: whether it opened, with the purchase it stands under, or the earlier
 * purchase that stops it. An attempt that opened can stand under another intent id than the one sent,
 * where the same key left an attempt at the same thing with no reserve approved, so its sender keeps
 * the id the answer names.
 */
export interface PurchaseOpened {
  opened: boolean
  purchase: PurchaseStanding
}

const openedJson = z.strictObject({ opened: z.boolean(), purchase: purchaseStandingJson })

/** Reads Avow's answer to `sent`. An attempt it says opened has to be the one that was sent. */
export function parsePurchaseOpened(
  json: unknown,
  sent: Pick<PurchaseOpen, 'commitmentId'>,
): Parsed<PurchaseOpened> {
  const read = openedJson.safeParse(json)
  const purchase = read.success ? standingOf(read.data.purchase) : null
  if (!read.success || !purchase) return INVALID
  if (read.data.opened && purchase.commitmentId !== sent.commitmentId.toLowerCase()) return INVALID
  return { ok: true, value: { opened: read.data.opened, purchase } }
}

const listJson = z.strictObject({
  purchases: z.array(purchaseStandingJson).max(PURCHASES_LISTED_MAX),
})

/** Reads Avow's list of a business's purchases, newest first. */
export function parsePurchases(json: unknown): Parsed<PurchaseStanding[]> {
  const read = listJson.safeParse(json)
  if (!read.success) return INVALID
  const purchases = read.data.purchases.map(standingOf)
  return purchases.every((p) => p !== null) ? { ok: true, value: purchases } : INVALID
}

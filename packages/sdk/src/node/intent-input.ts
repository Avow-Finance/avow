import { isPurchaseId } from '@avow-finance/spec'
import {
  type AlreadyBought,
  ANOTHER_IS,
  anotherSentence,
  type BuyingIntent,
  type EarlierPurchase,
  earlierSentence,
  isAnotherCode,
} from '../sandbox/intents.js'
import type { BusinessNamer } from './business-words.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * How a buying tool or command says which purchase it is, and what it answers when the same thing
 * was already bought. Asking again is always safe: it reads back the purchase that was made. Buying
 * another takes the code that answer gave with the step to ask the person first. Nothing here can
 * tell whether the person was asked, so no text says a code proves it.
 */

export type NamedIntent = Pick<BuyingIntent, 'another' | 'purchase'>

/** The two arguments every tool that buys takes. */
export const INTENT_PROPERTIES = {
  another: {
    type: 'string',
    description:
      'Only once you asked your person and they said to buy another one: the code the last answer gave, such as one-more-0123456789abcdef. It works for ten minutes. Leave it out to ask again safely',
  },
  purchase: {
    type: 'string',
    description: 'A purchase id an earlier answer gave, to carry on that same purchase',
  },
} as const

const textIn = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** Reads a tool's `another` and `purchase`. */
export function readIntentArgs(args: Record<string, unknown>): NamedIntent {
  const read: NamedIntent = {}
  if (args.another !== undefined) {
    read.another = textIn(args.another)
    if (!isAnotherCode(read.another)) throw new RangeError(ANOTHER_IS)
  }
  if (args.purchase !== undefined) {
    read.purchase = textIn(args.purchase)
    if (!isPurchaseId(read.purchase)) {
      throw new RangeError('purchase is a purchase id an earlier answer gave, 32 hex characters.')
    }
  }
  if (read.another !== undefined && read.purchase !== undefined) {
    throw new RangeError(
      'Give another to buy one more, or purchase to carry one on, and never both.',
    )
  }
  return read
}

/** Takes `--another` and `--purchase` out of a command's arguments, wherever they stand. */
export function takeIntentFlags(args: readonly string[]): { intent: NamedIntent; rest: string[] } {
  const found: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] as string
    if (flag !== '--another' && flag !== '--purchase') {
      rest.push(flag)
      continue
    }
    const value = args[++i]
    if (value === undefined || value.startsWith('--')) {
      throw new RangeError(`${flag} needs what an earlier run printed for it`)
    }
    found[flag.slice(2)] = value
  }
  return { intent: readIntentArgs(found), rest }
}

/** What a structured answer says of a purchase, for a client that reads fields. */
const earlierFacts = (p: EarlierPurchase, another: string | null) => ({
  purchase: p.purchaseId,
  state: p.state,
  accepted: p.accepted,
  sameWords: p.likeness === 'same',
  boughtAt: Number(p.at),
  byThisAgent: p.yours,
  item: p.ask.item,
  quantity: p.ask.quantity,
  supplier: p.ask.supplier,
  commitmentId: p.commitmentId,
  receipt: p.receipt,
  ...(another === null ? {} : { askYourPerson: true, another }),
})

/** Whether a purchase is this folder's own open order for the very same ask, which goes on. */
export const carriesOn = (
  p: EarlierPurchase,
): p is EarlierPurchase & { order: NonNullable<EarlierPurchase['order']> } =>
  p.state === 'under_way' && p.order !== null && p.likeness === 'same'

/**
 * A tool's answer when the same thing was already bought. It's no failure, since a retry that finds
 * its purchase did what it was for. An order this folder still sees through is carried on, so the
 * answer says where it stands now.
 */
export async function alreadyBoughtAnswer(
  error: AlreadyBought,
  now: bigint,
  sellerName: BusinessNamer,
  /** What to say of the same thing turned down lately, or null for nothing. */
  turnedDown: string | null,
  carryOn: (order: NonNullable<EarlierPurchase['order']>) => Promise<ToolAnswer>,
): Promise<ToolAnswer> {
  const { earlier, another } = error
  const facts = { alreadyBought: earlierFacts(earlier, another) }
  const said = earlierSentence(earlier, now, sellerName)
  if (!carriesOn(earlier)) {
    const how = another && `make the same call within ten minutes with another set to ${another}.`
    return {
      text: [said, turnedDown, anotherSentence(earlier, how)].filter(Boolean).join(' '),
      structured: { status: 'already_bought', ...facts },
      isError: false,
    }
  }
  const at = await carryOn(earlier.order)
  return {
    ...at,
    text: `${said} It carries on from there, and nothing new was sent. ${at.text}`,
    structured: { ...at.structured, ...facts },
  }
}

/** What a command prints when the same thing was already bought. */
export function alreadyBoughtLines(
  { earlier, another }: AlreadyBought,
  now: bigint,
  sellerName: BusinessNamer,
): string[] {
  const reworded = earlier.likeness === 'alike' ? 'This request is worded differently, so n' : 'N'
  return [
    earlierSentence(earlier, now, sellerName),
    another === null
      ? 'Nothing new was bought.'
      : `${reworded}othing new was bought. To buy another one as well, run the same command again within ten minutes with --another ${another}`,
  ]
}

import { isPurchaseId } from '@avow-finance/spec'
import {
  type AlreadyBought,
  type BuyingIntent,
  type EarlierPurchase,
  earlierSentence,
} from '../sandbox/intents.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * How a buying tool or command says which purchase it is, and what it answers when the same thing
 * was already bought. Asking again is always safe: it reads back the purchase that was made. Buying
 * another takes the id that answer gave, so a call that's sent twice still buys one more.
 */

export type NamedIntent = Omit<BuyingIntent, 'words'>

/** The two arguments every tool that buys takes. */
export const INTENT_PROPERTIES = {
  another: {
    type: 'string',
    description:
      'Only once your person said to buy another one: the purchase id the last answer gave. Leave it out to ask again safely',
  },
  purchase: {
    type: 'string',
    description: 'A purchase id an earlier answer gave, to carry on that same purchase',
  },
} as const

function idIn(name: string, value: unknown): string | undefined {
  if (value === undefined) return undefined
  const id = typeof value === 'string' ? value.trim() : ''
  if (!isPurchaseId(id)) {
    throw new RangeError(`${name} is a purchase id an earlier answer gave, 32 hex characters.`)
  }
  return id
}

/** Reads a tool's `another` and `purchase`. */
export function readIntentArgs(args: Record<string, unknown>): NamedIntent {
  const another = idIn('another', args.another)
  const purchase = idIn('purchase', args.purchase)
  if (another !== undefined && purchase !== undefined) {
    throw new RangeError(
      'Give another to buy one more, or purchase to carry one on, and never both.',
    )
  }
  return {
    ...(another === undefined ? {} : { another }),
    ...(purchase === undefined ? {} : { purchase }),
  }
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
      throw new RangeError(`${flag} needs the purchase id an earlier run gave`)
    }
    found[flag.slice(2)] = value
  }
  return { intent: readIntentArgs(found), rest }
}

/** What a structured answer says of a purchase, for a client that reads fields. */
const earlierFacts = (p: EarlierPurchase) => ({
  purchase: p.purchaseId,
  state: p.state,
  boughtAt: Number(p.openedAt),
  byThisAgent: p.yours,
  item: p.ask.item,
  quantity: p.ask.quantity,
  supplier: p.ask.supplier,
  commitmentId: p.commitmentId,
  receipt: p.receipt,
})

/**
 * A tool's answer when the same thing was already bought. It's no failure, since a retry that finds
 * its purchase did what it was for. An order this folder still sees through is carried on, so the
 * answer says where it stands now.
 */
export async function alreadyBoughtAnswer(
  error: AlreadyBought,
  now: bigint,
  carryOn: (order: NonNullable<EarlierPurchase['order']>) => Promise<ToolAnswer>,
): Promise<ToolAnswer> {
  const { earlier } = error
  const facts = { alreadyBought: earlierFacts(earlier) }
  if (earlier.state !== 'under_way' || !earlier.order) {
    return {
      text: error.message,
      structured: { status: 'already_bought', ...facts },
      isError: false,
    }
  }
  const at = await carryOn(earlier.order)
  return {
    ...at,
    text: `${earlierSentence(earlier, now)} It carries on from there, and nothing new was sent. ${at.text}`,
    structured: { ...at.structured, ...facts },
  }
}

/** What a command prints when the same thing was already bought. */
export function alreadyBoughtLines({ earlier }: AlreadyBought, now: bigint): string[] {
  return [
    earlierSentence(earlier, now),
    `Nothing new was bought. To buy another one as well, run the same command again with --another ${earlier.purchaseId}`,
  ]
}

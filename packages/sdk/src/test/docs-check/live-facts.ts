import {
  isJobOfferVersion,
  offerQuote,
  type ServiceOfferVersion,
  type SetupCeilings,
  type TestSeller,
} from '@avow-finance/spec'
import { downTo, OPENING_BPS, priceStep } from '../../sandbox/want-opening.js'
import type { FactValue, Hole, Resolve } from './facts.js'
import { offlineFact } from './facts.js'

/**
 * The figures a page states that only testnet knows, each read from what testnet publishes: the
 * test sellers' offers in the sandbox's config file, and the setup ceilings Avow's API serves.
 * A mark names one as `<<live.total(Tinderbrook Compute; Test H100 hour; 24) as usd>>`, with the
 * seller by the start of its name and the item by its whole name.
 *
 * A figure that comes from a deal, such as the price a test seller's agent agrees, isn't here. A
 * `prints` mark holds the page and the command's output to the same words.
 */

/** What testnet publishes, as the live tier read it. */
export interface Published {
  sellers: readonly TestSeller[]
  ceilings: SetupCeilings
}

/** One test seller's service offer, by the start of the seller's name and the item's name. */
function offerOf(p: Published, seller: string, item: string): ServiceOfferVersion {
  const sellers = p.sellers.filter((s) => s.name.startsWith(seller))
  if (sellers.length !== 1) {
    throw new Error(`Testnet lists ${sellers.length} test sellers whose name starts ${seller}`)
  }
  const offer = sellers[0]?.offers.find((o) => !isJobOfferVersion(o) && o.item.name === item)
  if (!offer || isJobOfferVersion(offer)) {
    throw new Error(`${sellers[0]?.name} lists no service named "${item}" on testnet`)
  }
  return offer
}

/** A whole number of units, as a mark writes a quantity. */
function units(text: string): number {
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error(`${text} isn't a whole number of units`)
  return Number(text)
}

/** The share of the listed unit price a buying agent opens at when it bargains for a want. */
const openingUnit = (v: ServiceOfferVersion): bigint =>
  downTo((v.unitPrice * OPENING_BPS) / 10_000n, priceStep(v.unitPrice))

type LiveFact = (p: Published, ...args: string[]) => FactValue

/**
 * Every figure the live tier reads, by the name a mark gives it, with how many arguments it takes.
 * Amounts are micros, shares basis points and times seconds, as the spec holds them.
 */
export const LIVE_FACTS: Record<string, { takes: number; read: LiveFact }> = {
  /** A unit's listed price. */
  'live.price': { takes: 2, read: (p, s, i) => offerOf(p, s, i).unitPrice },
  /** The listed price of a quantity. */
  'live.total': {
    takes: 3,
    read: (p, s, i, n) => offerQuote(offerOf(p, s, i), units(n as string)).total,
  },
  /** What a booking of a quantity at the listed price reserves. */
  'live.reserve': {
    takes: 3,
    read: (p, s, i, n) => offerQuote(offerOf(p, s, i), units(n as string)).reserve,
  },
  /** The most a late cancellation of a quantity at the listed price can be charged. */
  'live.late': {
    takes: 3,
    read: (p, s, i, n) => offerQuote(offerOf(p, s, i), units(n as string)).lateCancellation,
  },
  /** The most a no-show on a quantity at the listed price can be charged. */
  'live.noShow': {
    takes: 3,
    read: (p, s, i, n) => offerQuote(offerOf(p, s, i), units(n as string)).noShow,
  },
  /** The share of the price a late cancellation is charged. */
  'live.lateBps': { takes: 2, read: (p, s, i) => offerOf(p, s, i).rules.lateCancellationBps },
  /** The share of the price a no-show is charged. */
  'live.noShowBps': { takes: 2, read: (p, s, i) => offerOf(p, s, i).rules.noShowBps },
  /** How long after booking a cancellation is free. */
  'live.freeCancel': { takes: 2, read: (p, s, i) => offerOf(p, s, i).rules.freeCancelWindow },
  /** The unit price a want opens at when it bargains, before its budget caps it. */
  'live.openingUnit': { takes: 2, read: (p, s, i) => openingUnit(offerOf(p, s, i)) },
  /** That opening for a quantity. */
  'live.openingTotal': {
    takes: 3,
    read: (p, s, i, n) => openingUnit(offerOf(p, s, i)) * BigInt(units(n as string)),
  },
  /** One of the setup ceilings Avow publishes, by its field's name. */
  'live.ceiling': {
    takes: 1,
    read: (p, name) => {
      const value = Object.hasOwn(p.ceilings, name as string)
        ? p.ceilings[name as keyof SetupCeilings]
        : undefined
      if (value === undefined) throw new Error(`Avow publishes no setup ceiling named ${name}`)
      if (value === null) throw new Error(`Testnet sets no ceiling on ${name}`)
      return value
    },
  },
}

/** Why a hole names no fact the live tier reads, or null when it names one rightly. */
function liveHoleProblem(hole: Hole): string | null {
  const fact = Object.hasOwn(LIVE_FACTS, hole.name) ? LIVE_FACTS[hole.name] : undefined
  if (!fact) return `Nothing is named ${hole.name}`
  return fact.takes === hole.args.length
    ? null
    : `${hole.name} takes ${fact.takes} arguments, and ${hole.args.length} are given`
}

/**
 * Reads a hole in ordinary CI: a constant's value, and nothing yet for a figure testnet holds,
 * once its name and the number of its arguments are ones the live tier reads.
 */
export const offlineResolve: Resolve = (hole) => {
  if (!hole.name.startsWith('live.')) return hole.args.length > 0 ? null : offlineFact(hole.name)
  const problem = liveHoleProblem(hole)
  if (problem) throw new Error(problem)
  return undefined
}

/** Reads a hole in the live tier: a constant's value, or the figure testnet publishes. */
export const liveResolve =
  (published: Published): Resolve =>
  (hole) => {
    if (!hole.name.startsWith('live.')) return offlineResolve(hole)
    const problem = liveHoleProblem(hole)
    if (problem) throw new Error(problem)
    return (LIVE_FACTS[hole.name] as { read: LiveFact }).read(published, ...hole.args)
  }

/**
 * The steps a page may mark a command as, with `run <step>`, each the one command the live tier
 * runs for it on testnet. A page that marks a step this list doesn't hold fails ordinary CI, so a
 * mark never names a step there isn't.
 */
export const LIVE_STEPS = {
  'test-sellers': "Lists Avow's test sellers. It needs no agent.",
  'top-up': "Asks the faucet for test dollars for the agent's business.",
  'buy.want': "Books a want at a test seller's listed price.",
  'negotiate.want': "Bargains a want over budget down with a test seller's agent and books it.",
  verify: 'Checks the commitment buy.want made, from the link it printed. It needs no agent.',
  'tender.post': 'Posts a tender that invites two test sellers.',
  'tender.read': 'Reads the tender after its close, which makes the award.',
  'tender.order': 'Orders under the award.',
} as const

export type LiveStep = keyof typeof LIVE_STEPS

export const isLiveStep = (step: string): step is LiveStep => Object.hasOwn(LIVE_STEPS, step)

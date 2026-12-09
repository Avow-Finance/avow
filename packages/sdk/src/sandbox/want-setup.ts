import {
  formatUsd,
  SERVICE_CATEGORY,
  SERVICE_CHARGE_AFTER,
  type SetupBusiness,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SetupCeilings,
  type SetupProblem,
  setupCeilingProblem,
  setupReasonJson,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { loadSandboxDeployment } from './deployment.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { readSetupCeilings, type SetupProposal } from './setup-request.js'
import { readJson, type SandboxStore, write } from './store.js'
import { type SandboxTestSellers, sandboxTestSellers } from './test-sellers.js'
import { discoverForWant, type Want, type WantCandidate } from './want.js'

/**
 * A want from an agent whose person has no business yet. The agent can't search Avow's directory,
 * since only an enrolled key signs a search, so it reads the test sellers the sandbox lists, which
 * anyone can read. It ranks the fits by the same `rankOffers` and `offerFits` a want with authority
 * uses, and proposes a setup built from the best fit the deployment's setup ceilings allow: that
 * seller alone, services alone, that booking's reserve for one commitment and at once, and a
 * mandate that ends once the booking's reserve would come back. One line in the SDK's words says
 * why each limit is what it is.
 *
 * The proposal grants nothing. The person creates the business's passkey on the setup page and
 * approves with it, and may change any limit first. Once the setup is active, the want books through
 * `want` like any other, so the mandate check runs again at that moment against the mandate the
 * person approved and the offer as it stands then.
 */

/** What an agent with no business tells its person the business and the agent are called. */
export interface WantSetupDraft {
  business: SetupBusiness
  /** The name the person sees for the agent, held to `AGENT_LABEL_RULE`. */
  label: string
}

/** What a want with no business found before anything is sent. */
export type WantSetupChoice =
  /** The best fit the ceilings allow, with the setup proposed for it. */
  | {
      kind: 'propose'
      candidate: WantCandidate
      proposal: SetupProposal
      /** Better fits whose reserve or end the setup ceilings refuse, best first. */
      overCeiling: WantCandidate[]
    }
  /** Offers fit, and the ceilings refuse a setup for every one, the best named with why. */
  | { kind: 'over_ceiling'; best: WantCandidate; problem: SetupProblem }
  /** No test seller's offer fits, or the sandbox lists none. */
  | { kind: 'no_fit'; testSellers: boolean }

/** What a want with no business reads, which `proposeForWant` wires to the sandbox and a test replaces. */
export interface WantSetupDeps {
  clock: () => bigint
  testSellers: () => Promise<SandboxTestSellers>
  ceilings: () => Promise<SetupCeilings>
}

const DAY = 86_400n
const MICROS = 1_000_000n

/** The last second of the UTC day `at` falls on, as a setup ends a mandate. */
const endOfDay = (at: bigint): bigint => (at / DAY + 1n) * DAY - 1n

/**
 * A reserve rounded up to whole dollars with two significant figures, such as $192 to $200 or
 * $76.80 to $77, so the limit a person reads is a round figure and never below the reserve. It's
 * at least $1, since a mandate allows something above zero for one commitment.
 */
export function roundedUpLimit(reserve: bigint): bigint {
  let dollars = (reserve + MICROS - 1n) / MICROS
  if (dollars < 1n) dollars = 1n
  let scale = 1n
  while (dollars >= 100n) {
    dollars = (dollars + 9n) / 10n
    scale *= 10n
  }
  return dollars * scale * MICROS
}

/**
 * The buyer's mandate a want needs from `candidate`. Each cap is the booking's reserve rounded up
 * by `roundedUpLimit` and held at the ceiling when only the rounding passes it, and the cap for one
 * commitment is never above the cap held at once, as a mandate requires. The mandate ends at the
 * end of the UTC day the reserve would come back if the booking delivered at the want's deadline,
 * since a booking made later than now still has to deliver by then, and a service's reserve comes
 * back `SERVICE_CHARGE_AFTER` after its delivery deadline.
 */
export function wantSetupBuyer(
  want: Want,
  candidate: WantCandidate,
  ceilings: SetupCeilings,
): SetupBuyer {
  const reserve = candidate.quote.reserve
  const rounded = roundedUpLimit(reserve)
  const under = (ceiling: bigint | null) =>
    ceiling !== null && rounded > ceiling && reserve <= ceiling ? ceiling : rounded
  const atOnce = under(ceilings.capOpenReserves)
  const one = under(ceilings.capPerCommitment)
  return {
    suppliers: [candidate.version.supplier],
    categories: [SERVICE_CATEGORY],
    capPerCommitment: one < atOnce ? one : atOnce,
    capOpenReserves: atOnce,
    pricePeriodLimit: null,
    expiry: endOfDay(want.deliverBy + SERVICE_CHARGE_AFTER),
  }
}

const day = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString().slice(0, 10)
const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`
const days = (seconds: bigint) => {
  const n = seconds / DAY
  return n === 1n ? 'a day' : `${n} days`
}

/**
 * One reason for each limit of `buyer`, in the SDK's words, from the want and the offer's figures.
 * No reason holds a word the seller wrote, so an offer's text can't pose as the agent's reason on
 * the setup page. A test seller is named by the name the sandbox lists, which carries its test
 * business label, and any other seller by its business ID alone.
 */
export function wantSetupReasons(
  want: Want,
  candidate: WantCandidate,
  buyer: SetupBuyer,
): SetupBuyerReasons {
  const { quote, version } = candidate
  const reserve = formatUsd(quote.reserve)
  const booking = units(want.quantity)
  const rounded = (cap: bigint) =>
    cap === roundedUpLimit(quote.reserve)
      ? cap > quote.reserve
        ? `, rounded up to ${formatUsd(cap)}`
        : ''
      : `, held at the ${formatUsd(cap)} setup ceiling`
  const lines = (seller: string, from: string): SetupBuyerReasons => ({
    suppliers: `${seller} sells the best fit for this want, ${booking} for ${formatUsd(quote.total)}`,
    categories: 'The booking is an order of a service, so the mandate commits to services alone',
    capPerCommitment: `Booking ${booking}${from} reserves ${reserve}${rounded(buyer.capPerCommitment)}`,
    capOpenReserves: `This one booking is all the mandate holds at once, its ${reserve} reserve${rounded(buyer.capOpenReserves)}`,
    expiry: `Delivery is due by ${day(want.deliverBy)} and the reserve comes back ${days(SERVICE_CHARGE_AFTER)} after, so the mandate ends on ${day(buyer.expiry)}`,
  })
  const fits = (r: SetupBuyerReasons) =>
    Object.values(r).every((line) => setupReasonJson.safeParse(line).success)
  const byId = `business ${version.supplier}`
  const tries = [
    ...(candidate.testBusiness
      ? [lines(candidate.supplier.name, ` from ${candidate.supplier.name}`)]
      : []),
    lines(byId, ` from ${byId}`),
    lines('This seller', ''),
  ]
  return tries.find(fits) ?? (tries[tries.length - 1] as SetupBuyerReasons)
}

/**
 * Finds what a want with no business would book and the setup it needs, and sends nothing. It
 * ranks the test sellers' fits as `discoverForWant` does and proposes a setup for the best one the
 * ceilings allow, at `clock()`.
 */
export async function chooseForSetup(
  deps: WantSetupDeps,
  want: Want,
  draft: WantSetupDraft,
): Promise<WantSetupChoice> {
  const now = deps.clock()
  const found = await discoverForWant(
    {
      // Only an enrolled key signs a search of Avow's directory, so an agent with no business reads
      // the test sellers alone.
      search: async () => ({
        ok: false,
        reason: 'offer.listing_unavailable',
        notice: WANT_DIRECTORY_NEEDS_AUTHORITY,
      }),
      testSellers: deps.testSellers,
    },
    want,
    now,
  )
  if (found.candidates.length === 0) return { kind: 'no_fit', testSellers: found.testSellers }
  const ceilings = await deps.ceilings()
  const overCeiling: WantCandidate[] = []
  let first: SetupProblem | null = null
  for (const candidate of found.candidates) {
    const buyer = wantSetupBuyer(want, candidate, ceilings)
    const problem = setupCeilingProblem({ buyer, seller: null }, { now, ceilings })
    if (problem) {
      first ??= problem
      overCeiling.push(candidate)
      continue
    }
    return {
      kind: 'propose',
      candidate,
      overCeiling,
      proposal: {
        business: draft.business,
        label: draft.label,
        buyer,
        seller: null,
        reasons: { buyer: wantSetupReasons(want, candidate, buyer), seller: null },
      },
    }
  }
  return {
    kind: 'over_ceiling',
    best: found.candidates[0] as WantCandidate,
    problem: first as SetupProblem,
  }
}

/** What an agent with no business hears about Avow's directory, which it can't search yet. */
export const WANT_DIRECTORY_NEEDS_AUTHORITY =
  "Only an agent with authority searches Avow's directory, so a want with no business reads the test sellers alone."

/**
 * `chooseForSetup` against the sandbox: its test sellers and the setup ceilings it publishes. Avow
 * checks the ceilings again when it takes the setup.
 */
export async function proposeForWant(
  want: Want,
  draft: WantSetupDraft,
  o: { screenUrl?: string; fetch?: typeof fetch; clock?: () => bigint } = {},
): Promise<WantSetupChoice> {
  const send = o.fetch ?? ((input, init) => fetch(input, init))
  const screenUrl = o.screenUrl ?? SANDBOX_SCREEN_URL
  return chooseForSetup(
    {
      clock: o.clock ?? (() => BigInt(Math.floor(Date.now() / 1000))),
      testSellers: () => sandboxTestSellers({ screenUrl, fetch: send }),
      ceilings: async () => readSetupCeilings(await loadSandboxDeployment(screenUrl, send), send),
    },
    want,
    draft,
  )
}

/** The want a folder started a setup for, and the offer it chose then. */
export interface PendingWant {
  want: Want
  /** The offer version chosen when the setup was proposed. Booking reads the offers afresh. */
  offer: Hex
  supplier: string
}

const DIGITS = /^[0-9]+$/

/** The want this folder started a setup for, or null when it holds none. */
export async function loadPendingWant(store: SandboxStore): Promise<PendingWant | null> {
  const text = await store.read('want')
  if (text === null) return null
  const json = readJson(text, 'want')
  const w = json.want
  if (typeof w !== 'object' || w === null) return null
  const { what, quantity, deliverBy, maxTotal } = w as Record<string, unknown>
  if (
    typeof what !== 'string' ||
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    typeof deliverBy !== 'string' ||
    !DIGITS.test(deliverBy) ||
    typeof maxTotal !== 'string' ||
    !DIGITS.test(maxTotal) ||
    typeof json.offer !== 'string' ||
    !/^0x[0-9a-f]{64}$/i.test(json.offer) ||
    typeof json.supplier !== 'string'
  ) {
    return null
  }
  return {
    want: { what, quantity, deliverBy: BigInt(deliverBy), maxTotal: BigInt(maxTotal) },
    offer: json.offer as Hex,
    supplier: json.supplier,
  }
}

/** Keeps the want a setup was started for, or forgets it with null. */
export const savePendingWant = (store: SandboxStore, pending: PendingWant | null) =>
  write(store, 'want', pending ? { ...pending } : { want: null })

/** Whether two wants ask for the same thing. */
export const sameWant = (a: Want, b: Want): boolean =>
  a.what === b.what &&
  a.quantity === b.quantity &&
  a.deliverBy === b.deliverBy &&
  a.maxTotal === b.maxTotal

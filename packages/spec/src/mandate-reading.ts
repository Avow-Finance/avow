import { z } from 'zod'
import { MANDATE_ASK_PRICE_VERSION, SUPPORTED_MESSAGE_VERSIONS } from './version.js'

/**
 * Which versions of a buyer's mandate a piece of software reads, and how it says so. A mandate a
 * reader can't read is worth nothing to it: a seller's verifier refuses the booking after the buyer's
 * money is held, and an agent can't act under it. So each says what it reads before anything
 * depends on it. Saying it proves nothing and grants nothing. A seller or an agent that says more
 * than it reads only fails later, as one on an SDK from before this does.
 */

/** The versions this package reads, in the words both signals below carry. */
export const MANDATE_VERSIONS_READ: readonly string[] = SUPPORTED_MESSAGE_VERSIONS.Mandate

/**
 * The header a seller's agent sends with its requests, naming the mandate versions it reads. Avow
 * takes a quote for a buyer whose mandate signs at a version later than `MANDATE_VERSIONS_UNSAID`
 * covers only from a seller that names it, and refuses it before anything is reserved.
 */
export const MANDATE_VERSIONS_HEADER = 'avow-mandate-versions'

/** The header's value from this package. */
export const MANDATE_VERSIONS_SAID = MANDATE_VERSIONS_READ.join(',')

/** What a reader that says nothing is taken to read, every version from before it could say. */
export const MANDATE_VERSIONS_UNSAID: readonly string[] = ['1', '2', '3', '4']

const VERSION = /^[1-9][0-9]?$/
const VERSIONS_MAX = 32

/**
 * The versions a request says its sender reads, or `MANDATE_VERSIONS_UNSAID` when it says nothing
 * or something this can't read.
 */
export function mandateVersionsSaid(header: string | null | undefined): readonly string[] {
  const said = (header ?? '').split(',').map((v) => v.trim())
  return said.length <= VERSIONS_MAX && said.every((v) => VERSION.test(v))
    ? said
    : MANDATE_VERSIONS_UNSAID
}

/** The versions an agent says it reads in a setup it starts, each once. */
export const readsMandateVersionsJson = z
  .array(z.string().regex(VERSION))
  .min(1)
  .max(VERSIONS_MAX)
  .refine((v) => new Set(v).size === v.length, 'each version once')

/**
 * Whether the agent that started a setup can act under a mandate that asks above a price: it says it
 * reads that version, or it proposed such a price itself. A page offers the figure only where this
 * is true, and `setupApprovedProblem` refuses an approval that adds one where it isn't, since the
 * person would end up with a business whose agent can't act.
 */
export const agentReadsAskPrice = (t: {
  buyer: { approvalAbovePrice?: bigint | undefined } | null
  readsMandateVersions?: readonly string[] | undefined
}): boolean =>
  t.buyer?.approvalAbovePrice !== undefined ||
  t.readsMandateVersions?.includes(MANDATE_ASK_PRICE_VERSION) === true

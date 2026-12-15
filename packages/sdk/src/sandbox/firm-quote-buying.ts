import {
  type AvowDomain,
  canonicalJson,
  type DeclineReason,
  type FirmQuote,
  type FirmQuoteAsk,
  type FirmQuoteAskStanding,
  firmQuoteAskStandingJson,
  type ReasonCode,
  SANDBOX_PATHS,
  type SandboxDeployment,
  type Signed,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual } from 'viem'
import { AvowApiError, avowRequests, routeAbsent } from '../http.js'
import { openRequestKey } from './connect.js'

/**
 * How a buying agent whose person has no business yet asks a seller once for a firm quote, and
 * hears its one answer. The ask is signed by the key the setup will enroll, under the factory,
 * since no lock is the agent's yet. Avow carries the ask to the seller and its answer back, and the
 * agent reads the answer it gets as data until it checks the quote's signature and terms itself.
 */

/** What came of asking. */
export type FirmQuoteOutcome =
  /** The seller's one answer, a quote for the agent to check before it trusts any of it. */
  | { kind: 'quoted'; quote: Signed<FirmQuote> }
  /** The seller declined, with a reason its buyer may hear. */
  | { kind: 'declined'; reason: DeclineReason }
  /**
   * The seller didn't answer before the agent stopped waiting, the ask lapsed unanswered, or Avow
   * gave no definite answer to a request.
   */
  | { kind: 'no_answer' }
  /**
   * Avow refused the ask, or a read of it, with this reason, such as an offer version it doesn't
   * list or a limit on asks, so no seller saw it.
   */
  | { kind: 'refused'; reason: ReasonCode }
  /**
   * Avow answered with something the agent can't use: an answer that doesn't parse, as
   * `message.invalid`, or an ask for another key or other terms than the one sent, as
   * `firm_quote.mismatch`.
   */
  | { kind: 'unusable'; reason: ReasonCode }
  /** The seller hasn't opted in to answer firm quote asks, so Avow carried none to it. */
  | { kind: 'not_answering' }
  /** Avow carries no firm quote asks on this deployment. */
  | { kind: 'unavailable' }

/** What a want with no business asks through, which the sandbox wires and a test replaces. */
export interface FirmQuoteAsker {
  /** The key the ask is signed with and the setup enrolls, which a quote has to name. */
  buyerKey: Address
  /** The chain and factory a quote signs under. */
  factory: AvowDomain
  ask(ask: FirmQuoteAsk): Promise<FirmQuoteOutcome>
}

/** How long the agent waits for the seller's answer. */
export const FIRM_QUOTE_WAIT_MS = 30_000

const readStanding = (json: unknown) => {
  const read = firmQuoteAskStandingJson.safeParse(json)
  return read.success
    ? { ok: true as const, value: read.data }
    : { ok: false as const, reason: 'message.invalid' as const }
}

const sameAsk = (a: FirmQuoteAsk, b: FirmQuoteAsk) =>
  canonicalJson(toWire(a)) === canonicalJson(toWire(b))

/**
 * Asks Avow's sandbox, signed by `keyHex` under the factory, and reads the ask every `every`
 * milliseconds until the seller answers or `waitMs` passes. A refusal Avow gives with a reason is
 * reported as refused, with that reason, and an answer it can't use, such as one for another key or
 * another ask than the one sent, as unusable, so neither reads as a seller that didn't answer.
 */
export function sandboxFirmQuoteAsker(o: {
  deployment: SandboxDeployment
  keyHex: Hex
  fetch: typeof fetch
  waitMs?: number
  every?: number
  sleep?: (ms: number) => Promise<void>
}): FirmQuoteAsker {
  const key = openRequestKey(o.keyHex)
  const factory: AvowDomain = {
    chainId: o.deployment.chainId,
    verifyingContract: o.deployment.factory,
  }
  const send = avowRequests({ baseUrl: o.deployment.apiUrl, key, retryFor: 10n, fetch: o.fetch })
  const sleep = o.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)))
  const waitMs = o.waitMs ?? FIRM_QUOTE_WAIT_MS
  const every = o.every ?? 2_000
  return {
    buyerKey: key.address,
    factory,
    async ask(ask) {
      let standing: FirmQuoteAskStanding
      try {
        standing = await send({
          domain: factory,
          path: SANDBOX_PATHS.firmQuoteAsks,
          body: ask,
          read: readStanding,
        })
        for (let waited = 0; standing.answer.kind === 'waiting' && waited < waitMs; ) {
          await sleep(every)
          waited += every
          standing = await send({
            domain: factory,
            path: SANDBOX_PATHS.firmQuoteAsk(standing.id),
            body: {},
            read: readStanding,
          })
        }
      } catch (error) {
        // A deployment from before firm quotes has no such route.
        if (routeAbsent(error)) return { kind: 'unavailable' }
        // Avow routes an ask only to a seller whose signed opt-in it keeps.
        if (error instanceof AvowApiError && error.reason === 'firm_quote.unavailable') {
          return { kind: 'not_answering' }
        }
        // A refusal Avow gave with a reason is said as one, an answer that can't be used as one,
        // and only a request with no definite answer is read as no answer.
        if (error instanceof AvowApiError && error.definite && error.reason !== null) {
          return error.status >= 400
            ? { kind: 'refused', reason: error.reason }
            : { kind: 'unusable', reason: error.reason }
        }
        if (error instanceof AvowApiError) return { kind: 'no_answer' }
        throw error
      }
      if (!isAddressEqual(standing.buyerKey, key.address) || !sameAsk(standing.ask, ask)) {
        return { kind: 'unusable', reason: 'firm_quote.mismatch' }
      }
      const { answer } = standing
      if (answer.kind === 'quoted') return { kind: 'quoted', quote: answer.quote }
      if (answer.kind === 'declined') return { kind: 'declined', reason: answer.reason }
      return { kind: 'no_answer' }
    },
  }
}

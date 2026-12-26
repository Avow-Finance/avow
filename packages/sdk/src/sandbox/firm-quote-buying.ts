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
import { AvowApiError, avowRequests, newReadCursor, routeAbsent } from '../http.js'
import { openRequestKey } from './connect.js'
import { pauseUnlessTold } from './told.js'

/**
 * How a buying agent whose person has no business yet asks a seller for a firm quote, and hears its
 * one answer to each ask. The ask is signed by the key the setup will enroll, under the factory,
 * since no lock is the agent's yet. Avow carries the ask to the seller and its answer back, and the
 * agent reads the answer it gets as data until it checks the quote's signature and terms itself.
 */

/** What came of asking. */
export type FirmQuoteOutcome =
  /**
   * The seller's one answer, a quote for the agent to check before it trusts any of it, with the
   * id Avow holds the ask under, which the agent withdraws it by. An asker from before withdrawals
   * names none.
   */
  | { kind: 'quoted'; quote: Signed<FirmQuote>; askId?: string }
  /** The seller declined, with a reason its buyer may hear. */
  | { kind: 'declined'; reason: DeclineReason }
  /**
   * The seller didn't answer before the agent stopped waiting, the ask lapsed unanswered, or Avow
   * gave no definite answer to a request. `askId` names an ask that may still wait on the seller.
   */
  | { kind: 'no_answer'; askId?: string }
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
  /** Asks, and waits for the answer for `waitMs`, or as long as the asker does by itself. */
  ask(ask: FirmQuoteAsk, o?: { waitMs?: number }): Promise<FirmQuoteOutcome>
  /**
   * Withdraws one ask this key made, with the buyer's withdrawal, so its seller's quote stops
   * standing. Left out, the asker withdraws nothing, and every ask is left to lapse.
   */
  withdraw?(askId: string): Promise<FirmQuoteWithdrawn>
}

/**
 * What came of withdrawing an ask: Avow took the withdrawal, it carries none on this deployment so
 * the ask is left to lapse, or it refused or gave no definite answer, with the reason when it gave
 * one.
 */
export type FirmQuoteWithdrawn =
  | { kind: 'withdrawn' }
  | { kind: 'unavailable' }
  | { kind: 'failed'; reason: ReasonCode | null }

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
 * Asks Avow's sandbox, signed by `keyHex` under the factory or the agent's own `lock`, and reads
 * the ask until the seller answers or `waitMs` passes. Avow holds each read until the ask changes, so the answer is heard
 * when the seller gives it, and where a deployment holds no reads the ask is read every `every`
 * milliseconds. A refusal Avow gives with a reason is
 * reported as refused, with that reason, and an answer it can't use, such as one for another key or
 * another ask than the one sent, as unusable, so neither reads as a seller that didn't answer.
 */
export function sandboxFirmQuoteAsker(o: {
  deployment: SandboxDeployment
  keyHex: Hex
  /** The agent's own business's lock, which it signs its asks under. */
  lock?: Address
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
  // A quote signs under the factory whoever asks for it, and only the request names the lock.
  const domain = o.lock === undefined ? factory : { ...factory, verifyingContract: o.lock }
  const sleep = o.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)))
  const longest = o.waitMs ?? FIRM_QUOTE_WAIT_MS
  const every = o.every ?? 2_000
  return {
    buyerKey: key.address,
    factory,
    async ask(ask, { waitMs = longest } = {}) {
      let standing: FirmQuoteAskStanding
      try {
        standing = await send({
          domain,
          path: SANDBOX_PATHS.firmQuoteAsks,
          body: ask,
          read: readStanding,
        })
        const cursor = newReadCursor()
        for (let waited = 0; standing.answer.kind === 'waiting' && waited < waitMs; ) {
          const before = Date.now()
          const paused = await pauseUnlessTold(cursor, every, undefined, sleep)
          standing = await send({
            domain,
            path: SANDBOX_PATHS.firmQuoteAsk(standing.id),
            body: {},
            read: readStanding,
            cursor,
            // Never held past the time this agent waits for its seller.
            waitMs: waitMs - waited,
          })
          // A pause counts as the caller's `every`, and a read Avow held as the time it took.
          waited += paused ? every : Math.max(1, Date.now() - before)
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
      if (answer.kind === 'quoted') {
        return { kind: 'quoted', quote: answer.quote, askId: standing.id }
      }
      if (answer.kind === 'declined') return { kind: 'declined', reason: answer.reason }
      return answer.kind === 'waiting'
        ? { kind: 'no_answer', askId: standing.id }
        : { kind: 'no_answer' }
    },
    async withdraw(askId) {
      try {
        const standing = await send({
          domain,
          path: SANDBOX_PATHS.firmQuoteWithdrawal(askId),
          body: {},
          read: readStanding,
        })
        if (standing.id !== askId || !isAddressEqual(standing.buyerKey, key.address)) {
          return { kind: 'failed', reason: 'firm_quote.mismatch' }
        }
        return standing.answer.kind === 'withdrawn'
          ? { kind: 'withdrawn' }
          : { kind: 'failed', reason: null }
      } catch (error) {
        // A deployment from before withdrawals has no such route, so the ask lapses by itself.
        if (routeAbsent(error)) return { kind: 'unavailable' }
        if (error instanceof AvowApiError) return { kind: 'failed', reason: error.reason }
        throw error
      }
    },
  }
}

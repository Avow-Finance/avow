import {
  type AvowDomain,
  digestOf,
  type FirmQuoteOptIn,
  type FirmQuoteOptInStanding,
  firmQuoteOptInTypedData,
  MESSAGE_VERSIONS,
  type Signed,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import type { BargainPolicy } from './seller-bargain.js'
import { inTurn, readJson, type SandboxStore, write } from './store.js'

/**
 * A selling agent's signed word to Avow on whether it answers firm quote asks. Avow routes an ask to
 * a seller only while it keeps an opt-in, signed by the seller's registered signing key, that says
 * it answers, so a seller that never signed one sees no asks.
 *
 * `BargainPolicy.firmQuotes` stays the agent's own switch. A listener whose policy opts in signs
 * and sends an opt-in before it reads the inbox, and one whose policy doesn't withdraws an opt-in
 * this folder sent earlier, so Avow follows the developer's setting. The last one sent is kept in
 * `.avow` for that, and each is signed strictly later than the one before, since Avow keeps an
 * opt-in only when it's later than the one it holds.
 */

/** What sending an opt-in came to. */
export type FirmQuoteOptInStep =
  /** Avow kept it, and answers whether it routes asks to the business now. */
  | { kind: 'kept'; standing: FirmQuoteOptInStanding }
  /** This deployment carries no firm quote asks, so nothing was kept. */
  | { kind: 'unavailable' }

/** What sending an opt-in uses, which `sandboxServices` hands in and a test replaces. */
export interface FirmQuoteOptInDeps {
  businessId: string
  store: SandboxStore
  signing: { address: Address; sign(p: { hash: Hex }): Promise<Hex> }
  /** The business's own lock, which the opt-in signs under. */
  domain: AvowDomain
  /** Posts the signed opt-in, answering with Avow's standing, or null where the route is absent. */
  post(optIn: Signed<FirmQuoteOptIn>): Promise<FirmQuoteOptInStanding | null>
  now(): bigint
}

/** The last opt-in this folder sent, by key and moment, or null for none. */
interface SentOptIn {
  signingKey: string
  answers: boolean
  signedAt: bigint
}

async function lastSent(store: SandboxStore): Promise<SentOptIn | null> {
  const text = await store.read('firm-quote-opt-in')
  if (!text) return null
  const json = readJson(text, 'firm-quote-opt-in')
  if (
    typeof json.signingKey !== 'string' ||
    typeof json.answers !== 'boolean' ||
    typeof json.signedAt !== 'string' ||
    !/^\d{1,20}$/.test(json.signedAt)
  ) {
    return null
  }
  return { signingKey: json.signingKey, answers: json.answers, signedAt: BigInt(json.signedAt) }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Signs an opt-in that says whether the agent answers firm quote asks, sends it to Avow and keeps a
 * note of it in `.avow`. It's signed at the later of now and a second after the last one this
 * folder sent with the same key, so Avow never takes it for an old one sent again.
 */
export function sendFirmQuoteOptIn(
  deps: FirmQuoteOptInDeps,
  answers: boolean,
): Promise<FirmQuoteOptInStep> {
  return inTurn(deps.store, async () => {
    const before = await lastSent(deps.store)
    const now = deps.now()
    const signedAt =
      before && same(before.signingKey, deps.signing.address) && before.signedAt >= now
        ? before.signedAt + 1n
        : now
    const message: FirmQuoteOptIn = {
      businessId: deps.businessId,
      signingKey: deps.signing.address,
      answers,
      signedAt,
    }
    const td = firmQuoteOptInTypedData(message, deps.domain)
    const optIn: Signed<FirmQuoteOptIn> = {
      type: 'FirmQuoteOptIn',
      schemaVersion: MESSAGE_VERSIONS.FirmQuoteOptIn,
      chainId: deps.domain.chainId,
      lock: deps.domain.verifyingContract,
      message,
      signature: await deps.signing.sign({ hash: digestOf(td) }),
    }
    const standing = await deps.post(optIn)
    if (!standing) return { kind: 'unavailable' }
    await write(deps.store, 'firm-quote-opt-in', {
      signingKey: deps.signing.address,
      answers,
      signedAt: signedAt.toString(),
    })
    return { kind: 'kept', standing }
  })
}

/**
 * Brings Avow's opt-in in line with the agent's policy before it listens. A policy that answers
 * firm quotes sends an opt-in that says so. One that doesn't withdraws an opt-in this folder sent
 * with its signing key, and otherwise sends nothing, so a seller that never opted in signs nothing.
 * It answers null when it sent nothing.
 */
export async function syncFirmQuoteOptIn(
  store: SandboxStore,
  deps: () => FirmQuoteOptInDeps,
  policy: BargainPolicy,
): Promise<FirmQuoteOptInStep | null> {
  if (policy.firmQuotes === true) return sendFirmQuoteOptIn(deps(), true)
  const before = await lastSent(store)
  if (!before?.answers) return null
  // Read only once there's an opt-in to withdraw, so a folder with no signing key needs none.
  const d = deps()
  if (!same(before.signingKey, d.signing.address)) return null
  return sendFirmQuoteOptIn(d, false)
}

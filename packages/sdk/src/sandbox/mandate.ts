import {
  type ApprovalRule,
  type AuthorizedMandate,
  type AvowDomain,
  COMPUTE_CATEGORY,
  type Enrollment,
  type FirstMandate,
  type Mandate,
  type MandateProof,
  mandateVersion,
  type PricePeriodLimit,
  reserveRuleBeside,
  type SandboxDeployment,
  type SupplierProfile,
} from '@avow-finance/spec'
import { type Address, encodeFunctionData, type Hex, isAddressEqual, toHex } from 'viem'
import { Abis, type Account, Addresses } from 'viem/tempo'
import type { AgentKey } from '../agent.js'
import { agentKeyTerms, authorizeKeyCall } from '../agent-key.js'
import { agentRequestKey, enrollAgent } from '../http.js'
import {
  approveSupplierCall,
  approveSupplierIfCall,
  RESERVE_SELECTOR,
  removeSupplierCall,
  type SupplierPlace,
} from '../lock.js'
import { sendOwn } from '../send.js'
import { SANDBOX_DAILY_LIMIT } from './daily-limit.js'
import type { SandboxClient } from './fees.js'

const DAY = 86_400n

export { SANDBOX_DAILY_LIMIT } from './daily-limit.js'

/**
 * The mandate a sandbox business's root key signs for its agent. The agent may reserve, cancel and
 * start commitments in the named categories with the named suppliers, up to `capPerCommitment` for
 * one and `capOpenReserves` across those it holds at once, until `expiry`. Its key can move at most
 * `dailyLimit` in a day, which the account's keychain holds whatever Avow approves. Every booking
 * goes ahead without a person's approval, which a real business would set to fit its own rules.
 */
export function sandboxMandate(m: {
  businessId: string
  agentId: string
  account: Address
  agentKey: Address
  /** The business ids of the suppliers the agent may book. */
  suppliers: readonly string[]
  /**
   * What the agent may commit to, compute bookings when left out. An agent that buys jobs from
   * another business names `JOB_CATEGORY` beside them.
   */
  categories?: readonly string[]
  token: Address
  capPerCommitment: bigint
  capOpenReserves: bigint
  /**
   * The most one commitment's price may come to, which the SDK and Avow hold the agent to. Left
   * out, the mandate puts no limit on the price and signs at version 1, as before.
   */
  priceCapPerCommitment?: bigint
  /**
   * The most the prices of the agent's commitments may come to within any rolling window of
   * `period` seconds, which the SDK and Avow hold the agent to. Left out, the mandate puts no limit
   * on what the agent commits over time.
   */
  pricePeriodLimit?: PricePeriodLimit
  /** The most the agent's key can move in a day, `SANDBOX_DAILY_LIMIT` when left out. */
  dailyLimit?: bigint
  /**
   * What the agent's key can move once, ever, in place of a daily limit: a one-time limit, with a
   * period of 0, which never refills, not even when a reserve comes back. A setup that approves one
   * booking sets it to exactly that booking's reserve, so the keychain lets the key fund that one
   * reserve and no other.
   */
  oneTimeLimit?: bigint
  /** Unix seconds. */
  expiry: bigint
  /**
   * When a booking goes to the administrator's passkey, never when left out. It hands one over
   * only once every limit has passed, so it widens nothing.
   */
  approvalRule?: ApprovalRule
  /**
   * The price above which one booking goes to the administrator's passkey, beside `approvalRule`,
   * whose amount is the reserve. With no rule given, the reserve asks above the same amount, and a
   * mandate whose rule is looser than that is refused. Only the SDK and Avow hold the agent to it.
   * Left out, no price is asked about.
   */
  approvalAbovePrice?: bigint
}): FirstMandate {
  return {
    mandateId: toHex(crypto.getRandomValues(new Uint8Array(32))),
    businessId: m.businessId,
    agentId: m.agentId,
    account: m.account,
    agentKey: m.agentKey,
    actions: ['reserve', 'cancel', 'start'],
    currency: 'USD',
    capPerCommitment: m.capPerCommitment,
    capOpenReserves: m.capOpenReserves,
    ...(m.priceCapPerCommitment === undefined
      ? {}
      : { priceCapPerCommitment: m.priceCapPerCommitment }),
    ...(m.pricePeriodLimit === undefined ? {} : { pricePeriodLimit: { ...m.pricePeriodLimit } }),
    suppliers: [...m.suppliers],
    categories: [...(m.categories ?? [COMPUTE_CATEGORY])],
    paymentLimits: [
      m.oneTimeLimit === undefined
        ? { token: m.token, amount: m.dailyLimit ?? SANDBOX_DAILY_LIMIT, period: DAY }
        : { token: m.token, amount: m.oneTimeLimit, period: 0n },
    ],
    approvalRule:
      m.approvalRule ??
      (m.approvalAbovePrice === undefined
        ? { kind: 'never' }
        : reserveRuleBeside(m.approvalAbovePrice)),
    ...(m.approvalAbovePrice === undefined ? {} : { approvalAbovePrice: m.approvalAbovePrice }),
    expiry: m.expiry,
    nonce: 1n,
  }
}

/**
 * The agent's key on the account, under its mandate. A mandate this SDK authorizes names the
 * transaction its key went on in, and older agents hold one the root key signed.
 */
export interface AuthorizedSandboxKey {
  mandate: MandateProof
  mandateHash: Hex
  /** The transaction that put the agent's key on the account. */
  keyAuthorizedIn: Hex
}

/** The agent, enrolled with Avow under the mandate the root key signed. */
export interface EnrolledSandboxAgent extends AuthorizedSandboxKey {
  enrollment: Enrollment
}

export interface SandboxAuthorizeDeps {
  deployment: Pick<SandboxDeployment, 'chainId'>
  client: SandboxClient
  root: Account.RootAccount
  /**
   * The agent's access key on the account, which the mandate names. Only its address and type are
   * read, so a business's console can authorize a key that lives on the developer's machine.
   */
  agent: Pick<AgentKey, 'accessKeyAddress' | 'keyType'>
  lock: Address
  mandate: FirstMandate
  /** The suppliers the mandate names, each approved on the lock. */
  suppliers: readonly SupplierProfile[]
  /** The agent key this one replaces, revoked in the account's keychain in the same transaction. */
  revoke?: Address
  /** Supplier accounts the previous mandate allowed and this one doesn't, removed from the lock. */
  remove?: readonly Address[]
}

/**
 * Puts the agent's key on the account under its mandate, in one transaction the root key signs, so
 * approving an agent takes one signature. The transaction calls the keychain to add the key with
 * the mandate's limits and expiry and the mandate's hash as its witness, and approves on the lock
 * each supplier the mandate names. That transaction is the account's word on the mandate, which
 * carries its hash and names it, and the mandate gets no signature of its own. When the key
 * replaces another, the same transaction first revokes the old key in the account's keychain, so
 * it can't sign for the account again, and removes from the lock each supplier the new mandate
 * drops. Bookings the old key made stay in the lock until their release. Only a first mandate goes
 * on this way, since the account binds each key to one mandate's hash. A mandate that changes the
 * same key's limits replaces it under the account's signature instead. If any call fails, the whole
 * transaction reverts and no key goes on.
 */
export async function authorizeSandboxKey(
  deps: SandboxAuthorizeDeps,
): Promise<AuthorizedSandboxKey> {
  const { client, root } = deps
  if (!isAddressEqual(deps.mandate.account, root.address)) {
    throw new Error("The mandate names another account than the root key's")
  }
  const built = sandboxKeyCalls(deps)
  const receipt = await sendOwn({ client, account: root, calls: built.calls })
  return {
    mandate: { ...built.mandate, authorizedIn: receipt.transactionHash },
    mandateHash: built.mandateHash,
    keyAuthorizedIn: receipt.transactionHash,
  }
}

/** The calls that put an agent's key on the account, and the mandate they authorize. */
export interface SandboxKeyCalls {
  calls: { to: Address; data: Hex }[]
  /** The mandate's hash under the lock, which the key carries as its witness. */
  mandateHash: Hex
  /** The mandate's proof, but for the transaction that carries the calls, which isn't sent yet. */
  mandate: Omit<AuthorizedMandate, 'authorizedIn'>
}

/**
 * Builds, without sending, the calls `authorizeSandboxKey` sends: any key revoked, the agent's key
 * put on the account with the mandate's hash as its witness, any supplier removed and every
 * supplier the mandate names approved on the lock. A page that adds a call of its own, such as a
 * setup approval's digest call, signs them all in one transaction with `signOwn`, from the account
 * the mandate names, since the keychain takes the key only from that account's root key.
 */
export function sandboxKeyCalls(
  deps: Omit<SandboxAuthorizeDeps, 'client' | 'root'>,
): SandboxKeyCalls {
  const { lock } = deps
  const { authorize, ...built } = keyUnder(deps)
  const calls = [
    ...(deps.revoke
      ? [
          {
            to: Addresses.accountKeychain as Address,
            data: encodeFunctionData({
              abi: Abis.accountKeychain,
              functionName: 'revokeKey',
              args: [deps.revoke],
            }),
          },
        ]
      : []),
    authorize,
    ...(deps.remove ?? []).map((s) => removeSupplierCall(lock, s)),
    ...deps.suppliers.map((s) => approveSupplierCall(lock, s.account)),
  ]
  return { calls, ...built }
}

/**
 * Builds, without sending, the calls that let an agent join a business that exists for one booking:
 * the agent's key put on the account with the mandate's hash as its witness, and the booking's
 * seller named on the lock only while its place there is still the one read. The setup page signs
 * exactly these with the join's digest call after them, and Avow takes a join's transaction only
 * when it makes exactly these, so the lock's own guard is always in it. If the seller's place moved,
 * the whole transaction reverts and no key goes on.
 */
export function setupJoinKeyCalls(
  deps: Pick<SandboxAuthorizeDeps, 'deployment' | 'agent' | 'lock' | 'mandate'> & {
    supplier: SupplierPlace
    /** The join's own expiry, after which the lock refuses the change. */
    expiry: bigint
  },
): SandboxKeyCalls {
  const { authorize, ...built } = keyUnder(deps)
  return {
    calls: [authorize, approveSupplierIfCall(deps.lock, deps.supplier, deps.expiry)],
    ...built,
  }
}

/** The call that puts an agent's key on under its mandate, with what that mandate is. */
function keyUnder({
  deployment,
  agent,
  lock,
  mandate,
}: Pick<SandboxAuthorizeDeps, 'deployment' | 'agent' | 'lock' | 'mandate'>): Omit<
  SandboxKeyCalls,
  'calls'
> & { authorize: SandboxKeyCalls['calls'][number] } {
  const d: AvowDomain = { chainId: deployment.chainId, verifyingContract: lock }
  const terms = agentKeyTerms(mandate, d, { lock, lockSelectors: [RESERVE_SELECTOR] })
  return {
    authorize: authorizeKeyCall(agent, terms),
    mandateHash: terms.witness,
    mandate: {
      type: 'Mandate',
      schemaVersion: mandateVersion(mandate),
      chainId: d.chainId,
      lock,
      message: mandate,
    },
  }
}

/**
 * Puts the agent's key on the account as `authorizeSandboxKey` does, then enrolls the agent with
 * Avow, which checks the mandate against that transaction.
 */
export async function enrollSandboxAgent(
  deps: SandboxAuthorizeDeps & {
    agent: AgentKey
    deployment: Pick<SandboxDeployment, 'chainId' | 'apiUrl'>
    fetch?: typeof fetch
  },
): Promise<EnrolledSandboxAgent> {
  const authorized = await authorizeSandboxKey(deps)
  const enrollment = await enrollAgent(
    {
      baseUrl: deps.deployment.apiUrl,
      key: agentRequestKey(deps.agent),
      retryFor: 120n,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    },
    { mandate: authorized.mandate, keyAuthorizedIn: authorized.keyAuthorizedIn },
  )
  return { ...authorized, enrollment }
}

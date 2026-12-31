import {
  AGENT_LABEL_RULE,
  type AgentProposal,
  type AgentRequestStatus,
  accountOfSandboxId,
  agentLabelOf,
  agentLabelProblem,
  agentPageHash,
  agentProposalJson,
  approvalHash,
  asksToSellAlone,
  canonicalJson,
  type Enrollment,
  heldAgentLabelJson,
  pairingCode,
  parseAgentRequestStatus,
  parseEnrollmentRequest,
  parseOpenAgentRequestStatus,
  type RequestKey,
  SANDBOX_PATHS,
  setupSigningKeyDigest,
  signingHash,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import type { AgentKey } from '../agent.js'
import { AvowApiError, agentRequestKey, avowRequests, enrollAgent } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { httpSupplier } from '../supplier.js'
import { type AccountLock, accountLocks } from './account-lock.js'
import { platformStore } from './agent.js'
import { loadSandboxDeployment, processFetch, trustedFactoryAddresses } from './deployment.js'
import { AgentKeyRevoked, folderKeyStanding } from './key-standing.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { takesSellingAlone } from './setup-choices.js'
import {
  type AgentItem,
  loadAgentItem,
  readJson,
  type SandboxStore,
  type StoredBusiness,
  saveAgentItem,
  write,
} from './store.js'
import { adoptSupplierRegistration, completeSupplierRegistration } from './supplier-key.js'
import { type ConnectProposal, readTrialProposal, trialConnectProposal } from './trial.js'

/** Where a business's administrator approves an agent on the testnet. */
export const SANDBOX_CONSOLE_URL = 'https://testnet.avow.finance'

/**
 * The console link that opens this agent's request for review, on a phone or anywhere else. It names
 * the request and grants nothing: the administrator still signs in and signs what it shows. A
 * service that runs against another console, such as a local one, names that console, and the
 * link keeps only its origin.
 */
export const approvalLink = (agentKey: Address, consoleUrl: string = SANDBOX_CONSOLE_URL): string =>
  `${new URL(consoleUrl).origin}/${approvalHash(agentKey)}`

/**
 * The console link a person follows to stop an agent's new commitments: the agent's page, where
 * the business's administrator signs in with the passkey and revokes the agent. Commitments it
 * already made stay in force. The link names the agent and grants nothing, so an agent offers it
 * and revokes nothing itself.
 */
export const stopLink = (agentKey: Address, consoleUrl: string = SANDBOX_CONSOLE_URL): string =>
  `${new URL(consoleUrl).origin}/${agentPageHash(agentKey)}`

/**
 * The console link that opens one approval request on its signing page. Like the agent's link, it
 * names the request and grants nothing: the administrator signs in and signs what the page shows.
 */
export const approvalRequestLink = (requestId: string): string =>
  `${SANDBOX_CONSOLE_URL}/${signingHash(requestId)}`

/** What happens while an agent waits for its business to answer. */
export type ConnectEvent =
  /** The agent asked, naming its business, or null when it asked before knowing it, and the name it asked under. */
  | {
      type: 'asked'
      businessId: string | null
      agentKey: Address
      pairingCode: string
      label: string
    }
  | { type: 'waiting'; expiresAt: bigint }
  /** A request that named no business was approved for this one. */
  | { type: 'bound'; businessId: string }
  | { type: 'approved'; agentId: string }
  | { type: 'enrolled'; enrollment: Enrollment }
  | { type: 'supplier'; signingKey: Address }

export interface ConnectOptions {
  /**
   * The business the agent works for, as its console shows it. Left out, the agent asks without
   * one, and the person who opens its link signs in or sets up a business there and approves.
   */
  businessId?: string
  /**
   * The name the administrator sees, such as "Research agent". It's trimmed, and refused before
   * anything is sent unless it holds to `AGENT_LABEL_RULE`, except when it's the name this folder's
   * waiting request was saved with, so a request an earlier version made can still be resumed.
   */
  label: string
  /**
   * Whether the agent sells as well as buys. It then makes a signing key of its own to quote and
   * accept jobs with, and once approved registers it as the business's supplier key.
   */
  sell?: boolean
  /**
   * The authority the agent proposes for itself, with a reason for each limit, which the request
   * carries for the administrator's card. `'try'` has the SDK build Avow's trial proposal from the
   * deployment's test businesses, with reasons the SDK writes. Left out, the request proposes
   * nothing and the administrator sets every limit, as before, unless this folder's waiting
   * request asked with a proposal, which asking again keeps. A different proposal while that
   * request is kept is refused before anything is sent, since Avow keeps the first. A proposal
   * grants nothing.
   */
  proposal?: ConnectProposal | 'try'
  /** Where the agent's key and mandate are kept. In Node it's the working directory's `.avow`. */
  store?: SandboxStore
  screenUrl?: string
  fetch?: typeof fetch
  /** Hears each step, so a terminal can print the pairing code and what it's waiting for. */
  onEvent?: (event: ConnectEvent) => void
  /** Milliseconds between asks while the request waits, five seconds by default. */
  pollEvery?: number
  /** Stops waiting. The request stays with Avow until it lapses, and asking again resumes it. */
  signal?: AbortSignal
}

/** The agent's waiting request, kept so asking again after a restart uses the same key. */
export interface RequestItem {
  agentKey: Hex
  /** The business it asked, or null for a request that named none and isn't bound yet. */
  businessId: string | null
  /** The name the agent asked under, so asking again after a restart keeps it. */
  label?: string
  /** The signing key an agent that sells made, kept with its request. */
  signingKey?: Hex
  /** Whether it asked with Avow's trial proposal. */
  trial?: true
  /**
   * The proposal it asked with, as it was sent. Avow keeps the proposal a request first asked
   * with, so asking again sends these same bytes, and a different proposal is refused here.
   */
  proposal?: AgentProposal
}

/** The folder's kept connect request, read and checked here alone, or null when it holds none. */
export async function loadRequestItem(store: SandboxStore): Promise<RequestItem | null> {
  const text = await store.read('request')
  if (text === null) return null
  const json = readJson(text, 'request')
  return typeof json.agentKey === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(json.agentKey) &&
    (typeof json.businessId === 'string' || json.businessId === null)
    ? {
        agentKey: json.agentKey as Hex,
        businessId: json.businessId,
        ...(typeof json.label === 'string' ? { label: json.label } : {}),
        ...(typeof json.signingKey === 'string' && /^0x[0-9a-fA-F]{64}$/.test(json.signingKey)
          ? { signingKey: json.signingKey as Hex }
          : {}),
        ...(json.trial === true ? { trial: true as const } : {}),
        ...keptProposal(json.proposal),
      }
    : null
}

/** A kept proposal as the spec reads it, or nothing when there's none or it can't be read. */
function keptProposal(json: unknown): { proposal?: AgentProposal } {
  if (json === undefined) return {}
  const read = agentProposalJson.safeParse(json)
  return read.success ? { proposal: read.data } : {}
}

/** Whether two proposals are the same, byte for byte as they're sent. */
const sameProposal = (a: AgentProposal | undefined, b: AgentProposal | undefined) =>
  canonicalJson(a ?? null) === canonicalJson(b ?? null)

/**
 * The business this folder's agent last asked for authority, and the name it asked under, while it
 * has no agent item yet. It gives nothing of the agent's key.
 */
export async function savedRequest(store: SandboxStore): Promise<{
  businessId: string | null
  label: string | null
  sell: boolean
  trial: boolean
} | null> {
  const r = await loadRequestItem(store)
  return r
    ? {
        businessId: r.businessId,
        label: r.label ?? null,
        sell: r.signingKey !== undefined,
        trial: r.trial === true,
      }
    : null
}

/**
 * The proposal a request carries, as the spec reads it, with a seller's mandate bound to the
 * signing key the agent made. It refuses a seller's mandate from an agent that doesn't sell, and a
 * proposal the spec won't read, before anything is sent.
 */
export function agentProposalOf(
  p: ConnectProposal,
  signingKey: Address | undefined,
): AgentProposal {
  if (p.seller && !signingKey) {
    throw new RangeError(
      "A seller's mandate is proposed only by an agent that sells. Connect with sell.",
    )
  }
  const raw = {
    buyer: p.buyer,
    seller: p.seller && signingKey ? { ...p.seller, signingKey } : null,
    reasons: p.reasons,
  }
  const read = agentProposalJson.safeParse(toWire(raw))
  if (!read.success) {
    throw new RangeError(
      `The proposal can't be sent, since ${read.error.issues[0]?.message ?? 'the spec refuses it'}. Avow reads a proposal with a setup's shape, one reason for each limit.`,
    )
  }
  return read.data
}

/** Waits `ms`, or rejects with the signal's reason once it aborts. */
export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

/** The agent's key as the signer of a request that names no account yet, under the factory. */
export function openRequestKey(keyHex: Hex): RequestKey {
  const key = privateKeyToAccount(keyHex)
  return { address: key.address, signDigest: (hash) => key.sign({ hash }) }
}

/**
 * Asks Avow, under the factory, for authority from whichever business approves this key, and asks
 * again until an approval binds the request to one. It answers with that business's id. Avow starts
 * the request afresh when an ask comes after it lapsed, so waiting longer needs nothing more.
 */
export async function waitToBeBound(o: {
  deployment: Awaited<ReturnType<typeof loadSandboxDeployment>>
  keyHex: Hex
  label: string
  signingKey: Address | undefined
  proposal?: AgentProposal | undefined
  signingKeyProof?: Hex | undefined
  send: typeof fetch
  onEvent: ConnectOptions['onEvent']
  pollEvery: number | undefined
  signal: AbortSignal | undefined
}): Promise<string> {
  const ask = avowRequests({
    baseUrl: o.deployment.apiUrl,
    key: openRequestKey(o.keyHex),
    retryFor: 60n,
    fetch: o.send,
  })
  for (;;) {
    const status = await ask({
      domain: { chainId: o.deployment.chainId, verifyingContract: o.deployment.factory },
      path: SANDBOX_PATHS.openAgentRequests,
      body: {
        label: o.label,
        ...(o.signingKey ? { signingKey: o.signingKey } : {}),
        ...(o.proposal ? { proposal: o.proposal } : {}),
        ...(o.signingKeyProof ? { signingKeyProof: o.signingKeyProof } : {}),
      },
      read: (json) => {
        const read = parseOpenAgentRequestStatus(json)
        return read ? { ok: true, value: read } : { ok: false, reason: 'message.invalid' }
      },
    })
    if (status.state === 'bound') return status.businessId
    o.onEvent?.({ type: 'waiting', expiresAt: BigInt(status.expiresAt) })
    await pause(o.pollEvery ?? 5000, o.signal)
  }
}

/**
 * Connects this agent to a business the way any agent connects, with no business key on this
 * machine. It makes the agent's own key and keeps it in the store, asks the business for authority
 * with a request signed by that key, and waits. The administrator approves it in the console,
 * which signs the agent's mandate and puts its key on the account with the passkey. The agent then
 * enrolls with that approval, and keeps its key and mandate as the agent item every SDK and MCP
 * call reads.
 *
 * It refuses when the store already holds an agent, and gives back the agent item once enrolled.
 */
export async function connectToBusiness(o: ConnectOptions): Promise<AgentItem> {
  const send = o.fetch ?? processFetch
  const store = o.store ?? platformStore()
  if (!store) throw new Error('Pass a store to keep the agent key in, outside Node.')
  const held = await loadAgentItem(store)
  if (held) {
    // A folder whose key its business revoked says so, since connecting again can't bring that
    // key back. A read that fails says nothing either way, so the folder's agent stands.
    const standing = await folderKeyStanding(held, {
      fetch: send,
      ...(o.screenUrl ? { screenUrl: o.screenUrl } : {}),
    })
    if (standing === 'revoked') throw new AgentKeyRevoked()
    throw new Error('This folder already has an agent. Connect a new agent from a fresh folder.')
  }
  const waiting = await loadRequestItem(store)
  const asked = o.businessId ?? null
  const same = waiting?.businessId === asked ? waiting : null
  // A request saved with a name from before the rule for new names keeps it, since Avow already
  // holds the request under that name for this key, and asking again changes nothing it shows.
  // It still has to be one Avow reads back, under the rule it was first asked under.
  const resumed = same?.label !== undefined && same.label.trim() === o.label.trim()
  const savedLabel = resumed ? heldAgentLabelJson.safeParse(o.label) : null
  const label = savedLabel?.success ? savedLabel.data : agentLabelOf(o.label)
  if (label === null) {
    throw new RangeError(
      `The name can't be used, since ${agentLabelProblem(o.label) ?? "it isn't plain text"}. ${AGENT_LABEL_RULE}.`,
    )
  }
  const deployment = await loadSandboxDeployment(o.screenUrl ?? SANDBOX_SCREEN_URL, send)

  const keyHex = same?.agentKey ?? generatePrivateKey()
  const signingHex = o.sell ? (same?.signingKey ?? generatePrivateKey()) : undefined
  const signing = signingHex ? privateKeyToAccount(signingHex) : null
  const now = BigInt(Math.floor(Date.now() / 1000))
  const trialNow = async () =>
    agentProposalOf(
      trialConnectProposal(
        await readTrialProposal({
          deployment,
          screenUrl: o.screenUrl ?? SANDBOX_SCREEN_URL,
          send,
          now,
        }),
      ),
      signing?.address,
    )
  // Avow keeps the proposal a request first asked with, and answers a later ask with that request
  // as it stands. So asking again sends the kept proposal, and a different one stops here rather
  // than go unseen while the person's card shows the first.
  const keepsAsked = o.proposal === undefined || (o.proposal === 'try' && same?.trial === true)
  const trial = keepsAsked ? same?.trial === true : o.proposal === 'try'
  let proposal: AgentProposal | undefined
  if (keepsAsked) {
    proposal = same?.proposal
    if (
      proposal?.seller &&
      !(signing && isAddressEqual(proposal.seller.signingKey, signing.address))
    ) {
      throw new RangeError(
        "This folder's waiting request proposed a seller's mandate, so ask again with sell.",
      )
    }
    // A trial whose week has run out can't still be waiting, so asking afresh builds it again.
    if (
      trial &&
      (proposal?.buyer === undefined || proposal.buyer === null || proposal.buyer.expiry <= now)
    ) {
      proposal = await trialNow()
    }
  } else {
    proposal =
      o.proposal === 'try'
        ? await trialNow()
        : o.proposal
          ? agentProposalOf(o.proposal, signing?.address)
          : undefined
    if (same && !sameProposal(same.proposal, proposal)) {
      throw new RangeError(
        "This folder's request already asked with another proposal, and Avow keeps the one a request first asked with, so nothing was sent. Ask again with no proposal to carry on with it, or connect from a fresh folder to ask with this one.",
      )
    }
  }
  // Avow keeps the mandate signed beside this connection for the signing key, so the key proves the
  // agent holds it. A deployment that takes no agent that only sells asks for no proof and refuses a
  // request with one, so it's sent the request without.
  const signingKeyProof =
    signingHex && asksToSellAlone({ proposal }) && (await takesSellingAlone(deployment, send))
      ? await privateKeyToAccount(signingHex).sign({
          hash: setupSigningKeyDigest(
            {
              agentKey: privateKeyToAccount(keyHex).address,
              signingKey: privateKeyToAccount(signingHex).address,
            },
            { chainId: deployment.chainId, verifyingContract: deployment.factory },
          ),
        })
      : undefined
  const remember = (businessId: string | null) =>
    write(store, 'request', {
      agentKey: keyHex,
      businessId,
      label,
      ...(signingHex ? { signingKey: signingHex } : {}),
      ...(trial ? { trial: true as const } : {}),
      ...(proposal ? { proposal } : {}),
    } satisfies RequestItem)
  await remember(asked)
  const keyAddress = privateKeyToAccount(keyHex).address
  o.onEvent?.({
    type: 'asked',
    businessId: asked,
    agentKey: keyAddress,
    pairingCode: pairingCode(keyAddress),
    label,
  })

  // With no business named, the agent waits until an administrator's approval binds its request
  // to their business, and then asks that business as any agent does, with the same key.
  const businessId =
    asked ??
    (await waitToBeBound({
      deployment,
      keyHex,
      label,
      signingKey: signing?.address,
      proposal,
      signingKeyProof,
      send,
      onEvent: o.onEvent,
      pollEvery: o.pollEvery,
      signal: o.signal,
    }))
  if (asked === null) {
    await remember(businessId)
    o.onEvent?.({ type: 'bound', businessId })
  }
  return pickUpAuthority({
    store,
    deployment,
    keyHex,
    signingHex,
    businessId,
    label,
    proposal,
    signingKeyProof,
    supplier: 'agent_completes',
    send,
    onEvent: o.onEvent,
    pollEvery: o.pollEvery,
    signal: o.signal,
  })
}

/**
 * Picks up the authority a business approved for this agent's key: asks the business with the
 * same key until Avow holds its approval, enrolls with it and keeps the agent item. An agent that
 * sells then has its signing key registered as the business's supplier key. After `connect`, the
 * account signed that registration and the agent completes it with its signing key. After a setup,
 * Avow registered the key itself, on the account's approval and the key's own proof, and the agent
 * reads the registration back and keeps it.
 */
export async function pickUpAuthority(o: {
  store: SandboxStore
  deployment: Awaited<ReturnType<typeof loadSandboxDeployment>>
  keyHex: Hex
  signingHex: Hex | undefined
  businessId: string
  label: string
  /** What the agent proposes, carried in every ask so the card shows it, or none. */
  proposal?: AgentProposal | undefined
  /** The signing key's proof, from an agent that asks to sell alone. */
  signingKeyProof?: Hex | undefined
  supplier: 'agent_completes' | 'avow_registered'
  send: typeof fetch
  onEvent: ConnectOptions['onEvent']
  pollEvery: number | undefined
  signal: AbortSignal | undefined
}): Promise<AgentItem> {
  const { store, deployment, keyHex, signingHex, businessId, label, send } = o
  const signing = signingHex ? privateKeyToAccount(signingHex) : null

  // The business's account from its id. Anyone can create an account's lock at any factory, so
  // the account may have one at more than one trusted factory, and Avow, which holds the business
  // at one of them, refuses the ask at any other. The first lock Avow takes the ask at is the
  // business's.
  const account = accountOfSandboxId(businessId)
  const unknown = `Avow has no sandbox business ${businessId}. Copy its ID from the console.`
  if (!account) throw new Error(unknown)
  const client = moderatoClient(deployment.rpcUrl)
  const agentKey: AgentKey = Account.fromSecp256k1(keyHex, { access: account })

  const config = {
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(agentKey),
    retryFor: 60n,
    fetch: send,
  }
  const ask = avowRequests(config)
  const askAt = (lock: Address) =>
    ask({
      domain: { chainId: deployment.chainId, verifyingContract: lock },
      path: SANDBOX_PATHS.agentRequests,
      body: {
        businessId,
        label,
        ...(signing ? { signingKey: signing.address } : {}),
        ...(o.proposal ? { proposal: o.proposal } : {}),
        ...(o.signingKeyProof ? { signingKeyProof: o.signingKeyProof } : {}),
      },
      read: (json) => {
        const read = parseAgentRequestStatus(json)
        return read ? { ok: true, value: read } : { ok: false, reason: 'message.invalid' }
      },
    })
  const notHeld = (error: unknown) =>
    error instanceof AvowApiError && error.reason === 'business.unknown'

  // The demo supplier's public profile, read beside everything below, since none of it needs the
  // answer and the answer grants nothing. It's kept only once the enrollment stands.
  const demoSupplier = () => httpSupplier(deployment.supplierUrl, send).catch(() => null)
  let reachable = demoSupplier()

  let held: { at: AccountLock; status: AgentRequestStatus } | null = null
  const factories = trustedFactoryAddresses(deployment.chainId)
  for (const at of await accountLocks({ client, factories, account })) {
    const status = await askAt(at.lock).catch((error: unknown) => {
      if (notHeld(error)) return null
      throw error
    })
    if (status) {
      held = { at, status }
      break
    }
  }
  if (!held) throw new Error(unknown)
  const { lock, factory } = held.at
  let status = held.status
  while (status.state !== 'approved') {
    // Asking again after a lapse starts afresh, so a request that still reads as lapsed is one the
    // business declined, and asking again won't change that for a while.
    if (status.state === 'expired') {
      throw new Error(
        `${businessId} declined this agent's request, or it lapsed. Ask the business's administrator before connecting again.`,
      )
    }
    o.onEvent?.({ type: 'waiting', expiresAt: BigInt(status.expiresAt) })
    await pause(o.pollEvery ?? 5000, o.signal)
    status = await askAt(lock).catch((error: unknown) => {
      if (!notHeld(error)) throw error
      throw new Error(
        `Avow no longer holds the request for ${businessId}, so the business or its request went away. Connect again to ask afresh.`,
      )
    })
    // A person can take hours to approve, so the profile is read again once they have.
    if (status.state === 'approved') reachable = demoSupplier()
  }

  const approval = parseEnrollmentRequest(status.approval, { chainId: deployment.chainId, lock })
  if (!approval.ok) throw new Error(`The approval Avow holds isn't a mandate: ${approval.reason}`)
  const m = approval.value.mandate.message
  if (!isAddressEqual(m.agentKey, agentKey.accessKeyAddress) || m.businessId !== businessId) {
    throw new Error("The approval names another agent or business, so this agent won't use it.")
  }
  o.onEvent?.({ type: 'approved', agentId: m.agentId })
  const enrollment = await enrollAgent({ ...config, retryFor: 180n }, approval.value)
  o.onEvent?.({ type: 'enrolled', enrollment })
  // The suppliers the mandate allows that this deployment can reach, which is its demo supplier.
  const demo = await reachable
  const suppliers =
    demo && m.suppliers.includes(demo.profile.businessId)
      ? [{ id: demo.profile.businessId, url: deployment.supplierUrl }]
      : []

  const business: StoredBusiness = {
    chainId: deployment.chainId,
    apiUrl: deployment.apiUrl,
    factory,
    token: deployment.token,
    account,
    lock,
    businessId,
  }
  const item: AgentItem = {
    agentKey: keyHex,
    business,
    mandate: approval.value.mandate,
    mandateHash: enrollment.mandateHash,
    keyAuthorizedIn: approval.value.keyAuthorizedIn,
    suppliers,
  }
  await saveAgentItem(store, item)

  // An agent that sells completes its signing key's registration, which the account signed, or
  // after a setup keeps the registration Avow made.
  if (signingHex && o.supplier === 'avow_registered') {
    const supplier = await adoptSupplierRegistration({
      store,
      deployment,
      business,
      client,
      signingKey: signingHex,
      fetch: send,
    })
    o.onEvent?.({ type: 'supplier', signingKey: supplier.profile.signingKey })
  } else if (signingHex) {
    if (!status.supplierRegistration) {
      throw new Error(
        'The administrator approved this agent to buy only. Connect again without selling, or ask them to approve selling.',
      )
    }
    const supplier = await completeSupplierRegistration({
      store,
      deployment,
      business,
      client,
      signingKey: signingHex,
      partial: status.supplierRegistration,
      fetch: send,
    })
    o.onEvent?.({ type: 'supplier', signingKey: supplier.profile.signingKey })
  }
  return item
}

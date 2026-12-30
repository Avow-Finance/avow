import {
  buyerStoppedSentence,
  FIRM_QUOTE_BUYER_HEADER,
  FIRM_QUOTE_BUYER_READ,
  type JobBuyer,
  MANDATE_VERSIONS_HEADER,
  MANDATE_VERSIONS_SAID,
  type MandateChain,
  type SandboxDeployment,
  type SupplierProfile,
  TESTNET_DEMO_PROFILE,
  tempoKeychainCheck,
} from '@avow-finance/spec'
import {
  type ChainReader,
  type LockedBacking,
  readBacking,
  tempoLockEventSource,
} from '@avow-finance/verifier'
import { type Address, type Hex, parseAbi } from 'viem'
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import {
  type AgentKey,
  createAgent,
  type PrepareResult,
  type QuoteResult,
  type SignedQuote,
} from '../agent.js'
import {
  AvowApiError,
  agentRequestKey,
  avowRequests,
  httpAvowApi,
  newReadCursor,
  type ReadCursor,
  requestSupplierAuthorization,
  signingRequestKey,
} from '../http.js'
import { type AcceptableQuote, acceptJob } from '../job/accept.js'
import { moderatoClient, moderatoUsdToken } from '../moderato.js'
import type { ReportChain } from '../report.js'
import { sendOwn, sendSponsored } from '../send.js'
import { platformStore } from './agent.js'
import { countedInFolder, countedLimits } from './agent-count.js'
import { pause } from './connect.js'
import { loadSandboxDeployment, processFetch } from './deployment.js'
import { fundFees } from './fees.js'
import { saysRevoked, signsOnlyReader } from './key-standing.js'
import { actingMandates } from './mandates.js'
import { type SameItemReader, sameItemReader } from './same-item.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { type AgentItem, loadAgentItem, type SandboxStore } from './store.js'
import { loadSupplierItem, type SupplierItem } from './supplier-key.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { pauseUnlessTold } from './told.js'
import { trustedChainReader, trustedLockReaders } from './trusted-readers.js'
import { unacceptedReleaseOn } from './unaccepted-release.js'

/**
 * What every kind of order through the sandbox mailbox needs from the agent in a folder: its keys,
 * its business, the deployment, and the three things each kind does the same way. A buyer funds a
 * quote under its mandate, tells the mailbox its reserve landed, and a supplier accepts on the
 * buyer's lock with its own signing key. A job order and a service order differ in what they carry
 * and check, and share all of this.
 */

const APPROVAL_KEY_ABI = parseAbi(['function approvalKey() view returns (address)'])
export const systemClock = () => BigInt(Math.floor(Date.now() / 1000))

export interface MailboxOptions {
  store?: SandboxStore
  screenUrl?: string
  fetch?: typeof fetch
}

type Requests = ReturnType<typeof avowRequests>

export interface MailboxContext {
  send: typeof fetch
  store: SandboxStore
  /** The agent's own enrolled key, which signs its requests to Avow. */
  agentKey: AgentKey
  item: AgentItem
  deployment: SandboxDeployment
  domain: { chainId: number; verifyingContract: Address }
  /** Sends Avow a request the agent's key signs. */
  asAgent: Requests
  /** A sandbox supplier as Avow registered it. */
  supplierProfile(businessId: string): Promise<SupplierProfile>
  /** What the business's own lock holds for a commitment it made, or null when it holds nothing. */
  held(commitmentId: Hex): Promise<LockedBacking | null>
  /**
   * Whether the lock gave back a commitment's reserve since its seller never accepted it, by the
   * lock's own final events from `builtAt` on.
   */
  unacceptedRelease(commitmentId: Hex, builtAt: bigint): Promise<boolean>
  /** The time of the chain's finalized block, which no later block changes what came before. */
  finalizedTime(): Promise<bigint>
  /**
   * Commits to a supplier's signed quote under the agent's current mandate, and funds its reserve.
   * The mandate is read from Avow and checked for each quote, since the administrator can replace
   * it after the folder was made, and Avow names the current one in every quote it carries. A
   * caller that has more to read passes the `acting` read it started for this very quote.
   */
  commit(quote: SignedQuote, acting?: Promise<MandateChain>): Promise<QuoteResult>
  /**
   * Signs a supplier's quote as the buyer under the agent's current mandate and funds nothing, so
   * the administrator can be asked about exactly that booking.
   */
  prepareQuote(quote: SignedQuote, acting?: Promise<MandateChain>): Promise<PrepareResult>
  /**
   * Whether the agent's key only signs, so a person's passkey funds every booking it agrees, under
   * the mandate it acts under now. It throws when the mandate or the chain can't be read.
   */
  signsOnly(acting?: Promise<MandateChain>): Promise<boolean>
  /** Whether the same item asks a person about a booking, as Avow answers, and why. */
  sameItem: SameItemReader
  /** Reads the mandates the agent acts under now, from Avow and the chain. Nothing keeps them. */
  acting(): Promise<MandateChain>
  /**
   * Tells the mailbox a reserve landed, and answers with the order as the mailbox then holds it.
   * A node that lags can hide a reserve that landed for a few seconds, so Avow is asked again.
   */
  reportReserved<Order>(
    path: string,
    fundedIn: Hex | null,
    read: (json: unknown) => { ok: true; value: Order } | { ok: false; reason: 'message.invalid' },
    signal?: AbortSignal,
  ): Promise<Order>
  /** The supplier's side of the folder, which throws when the agent was connected without `--sell`. */
  needSupplier(): { asSupplier: Requests; signing: PrivateKeyAccount; supplier: SupplierItem }
  /**
   * Accepts a buyer's funded commitment on the buyer's lock, with the supplier's own signing key,
   * after Avow authorizes it and the verifier's checks pass. It answers with the acceptance's
   * transaction, or null when an earlier run's acceptance was already on the lock. A refusal throws.
   */
  accept(customer: JobBuyer, quote: AcceptableQuote): Promise<Hex | null>
  /**
   * What filing a report of a charge needs from the chain, with the supplier's own signing key:
   * the verifier's settings, the trusted reader, the chain's times, and a send the signing key pays
   * the fee for. It throws when the agent was connected without `--sell`.
   */
  reporting(): ReportChain
}

/** What a folder with no agent runs first. */
export const CONNECT_FIRST = 'Run avow-sandbox connect first.'

/**
 * Tells the mailbox a reserve landed and answers with the order as it then stands, or null when the
 * seller never accepted the reserve and can't any more, so the order ends as a missed acceptance.
 * Avow says so while the lock still holds the reserve past the deadline. Once the lock gave it back,
 * Avow finds no reserve to take a report of, so the lock's own events say it. A reserve that was
 * accepted before it was released or charged is never read as missed.
 */
export async function reportFunded<Order>(
  context: Pick<MailboxContext, 'held' | 'reportReserved' | 'unacceptedRelease'>,
  r: {
    commitmentId: Hex
    /** When the order's terms were built, before which the lock logged nothing of it. */
    builtAt: bigint
    /** The transaction this run funded it with, or null for a reserve an earlier run made. */
    fundedIn: Hex | null
    path: string
    read: Parameters<typeof context.reportReserved<Order>>[2]
    signal?: AbortSignal
  },
): Promise<Order | null> {
  if (r.fundedIn === null) {
    const backing = await context.held(r.commitmentId)
    const gone = backing?.state === 'released'
    if (gone && (await context.unacceptedRelease(r.commitmentId, r.builtAt))) return null
  }
  return context.reportReserved(r.path, r.fundedIn, r.read, r.signal).catch((error: unknown) => {
    const late =
      error instanceof AvowApiError &&
      error.definite &&
      error.reason === 'authorization.accept_by_passed'
    if (late) return null
    throw error
  })
}

export async function mailboxContext(o: MailboxOptions = {}): Promise<MailboxContext> {
  const send = o.fetch ?? processFetch
  const maybeStore = o.store ?? platformStore()
  if (!maybeStore) throw new Error('Pass a store, outside Node.')
  const store: SandboxStore = maybeStore
  const found = await loadAgentItem(store)
  if (!found) throw new Error(`This agent isn't connected to a business yet. ${CONNECT_FIRST}`)
  const item: AgentItem = found
  const deployment: SandboxDeployment = await loadSandboxDeployment(
    o.screenUrl ?? SANDBOX_SCREEN_URL,
    send,
  )
  const client = moderatoClient(deployment.rpcUrl)
  const { business } = item
  const agentKey: AgentKey = Account.fromSecp256k1(item.agentKey, { access: business.account })
  const domain = { chainId: deployment.chainId, verifyingContract: business.lock }
  // An upstream booking can sit in a lock from any factory the SDK trusts.
  const lockReaders = trustedLockReaders(client, deployment.chainId)
  // The deployment names a trusted factory, so the chain has a trusted reader.
  const trustedReader = trustedChainReader(client, deployment.chainId)
  if (!trustedReader) throw new Error(`The SDK trusts no factory on chain ${deployment.chainId}`)
  const trustedChain: ChainReader = trustedReader
  const asAgent = avowRequests({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(agentKey),
    retryFor: 120n,
    fetch: send,
  })

  async function supplierProfile(businessId: string): Promise<SupplierProfile> {
    const profile = await sandboxSupplierProfile(deployment.apiUrl, businessId, send)
    if (!profile) throw new Error(`Avow has no sandbox supplier ${businessId}`)
    return profile
  }

  /** The mandates the agent acts under now, read from Avow and the chain and never kept. */
  const acting = (): Promise<MandateChain> =>
    actingMandates({
      apiUrl: deployment.apiUrl,
      client,
      agentKey,
      account: business.account,
      keyAuthorizedIn: item.keyAuthorizedIn,
      domain,
      send,
      isAccountSignature: tempoKeychainCheck(client),
      enrolled: item,
    })

  const readSignsOnly = signsOnlyReader(client, business.account, agentKey.accessKeyAddress)
  const signsOnly = async (mandates: Promise<MandateChain> = acting()) =>
    readSignsOnly((await mandates).current.proof.message)

  const sameItem = sameItemReader({
    apiUrl: deployment.apiUrl,
    agentKey,
    domain,
    send,
    now: systemClock,
  })

  async function commit(
    quote: SignedQuote,
    mandates: Promise<MandateChain> = acting(),
  ): Promise<QuoteResult> {
    const agent = await agentUnder(mandates)
    return 'reason' in agent
      ? { ok: false, reason: agent.reason, layer: 'avow' }
      : agent.commitToQuote(quote)
  }

  async function prepareQuote(
    quote: SignedQuote,
    mandates: Promise<MandateChain> = acting(),
  ): Promise<PrepareResult> {
    const agent = await agentUnder(mandates)
    return 'reason' in agent ? { ok: false, reason: agent.reason } : agent.prepareQuote(quote)
  }

  /** The agent under the mandate it acts under now, or why that mandate couldn't be read. */
  async function agentUnder(
    mandates: Promise<MandateChain>,
  ): Promise<
    | Pick<ReturnType<typeof createAgent>, 'commitToQuote' | 'prepareQuote'>
    | { reason: 'agent.revoked' | 'service.unavailable' }
  > {
    // The quote has to name the mandate the agent commits under, and Avow fills it with the
    // agent's current one, so the folder's mandate from enrollment would refuse every quote after
    // a replacement. A read that fails commits nothing, since the limits may have been lowered.
    let mandate: AgentItem['mandate']
    let mandateHash: Hex
    try {
      const chain = await mandates
      mandate = chain.current.proof
      mandateHash = chain.current.hash
    } catch (error) {
      return { reason: saysRevoked(error) ? 'agent.revoked' : 'service.unavailable' }
    }
    const avow = httpAvowApi({
      baseUrl: deployment.apiUrl,
      key: agentRequestKey(agentKey),
      domain,
      retryFor: 120n,
      fetch: send,
    })
    return createAgent({
      client,
      key: agentKey,
      mandate,
      // The folder's mandate is the one the key was put on with, first in its chain.
      keyMandate: item.mandate.message,
      token: moderatoUsdToken(deployment.token),
      profile: TESTNET_DEMO_PROFILE,
      avow,
      send: async (calls) => {
        const receipt = await sendSponsored({
          client,
          account: agentKey,
          calls,
          sponsor: (transaction) => avow.sponsor(transaction),
        })
        return { transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber }
      },
      dependencies: { readers: lockReaders },
      sameItem: (request) => sameItem.read(request),
      committedInPeriod: async (_period, excluding) => {
        const counting = {
          apiUrl: deployment.apiUrl,
          agentKey,
          domain,
          send,
          store,
          now: systemClock,
        }
        const held = { mandate: mandate.message, hash: mandateHash }
        // Avow makes the same check on its own count next, so the folder's stands in here.
        const counted = await countedLimits(counting, held, excluding).catch(() =>
          countedInFolder(counting, mandate.message),
        )
        return counted.committed
      },
    })
  }

  async function reportReserved<Order>(
    path: string,
    fundedIn: Hex | null,
    read: (json: unknown) => { ok: true; value: Order } | { ok: false; reason: 'message.invalid' },
    signal?: AbortSignal,
  ): Promise<Order> {
    for (let tries = 0; ; tries++) {
      try {
        return await asAgent({ domain, path, body: { fundedIn }, read })
      } catch (error) {
        const lagging = error instanceof AvowApiError && error.reason === 'chain.reserve_missing'
        if (!lagging || tries >= 12) throw error
        await pause(5000, signal)
      }
    }
  }

  // The supplier's side.

  const supplierItem = await loadSupplierItem(store)
  const signing = supplierItem ? privateKeyToAccount(supplierItem.signingKey) : null
  const asSupplier = signing
    ? avowRequests({
        baseUrl: deployment.apiUrl,
        key: signingRequestKey(signing),
        retryFor: 120n,
        fetch: send,
        headers: {
          // Avow holds back a quote for a mandate the seller couldn't read once it's funded.
          [MANDATE_VERSIONS_HEADER]: MANDATE_VERSIONS_SAID,
          // This SDK reads the buying business a firm quote ask can name, which Avow gives only to
          // a seller that says so.
          [FIRM_QUOTE_BUYER_HEADER]: FIRM_QUOTE_BUYER_READ,
        },
      })
    : null
  const needSupplier = () => {
    if (!asSupplier || !signing || !supplierItem) {
      throw new Error('This agent has no signing key to sell with. Connect it with --sell.')
    }
    return { asSupplier, signing, supplier: supplierItem }
  }

  async function accept(customer: JobBuyer, quote: AcceptableQuote): Promise<Hex | null> {
    const { signing, supplier } = needSupplier()
    const approvalKey = await client.readContract({
      address: customer.lock,
      abi: APPROVAL_KEY_ABI,
      functionName: 'approvalKey',
    })
    await fundFees(client, signing.address)
    const sender = Account.fromSecp256k1(supplier.signingKey)
    const accepted = await acceptJob(
      {
        config: {
          chainId: deployment.chainId,
          avowKeys: [approvalKey as Address],
          businessId: supplier.profile.businessId,
          payee: supplier.profile.payee,
          acceptedTokens: [moderatoUsdToken(deployment.token)],
          profile: TESTNET_DEMO_PROFILE,
          acceptTestData: true,
          account: supplier.profile.account,
          signingKey: supplier.profile.signingKey,
        },
        // A buyer's lock can come from any factory the SDK trusts.
        chain: trustedChain,
        dependencies: { readers: lockReaders },
        authorize: (commitment) =>
          requestSupplierAuthorization(
            { baseUrl: deployment.apiUrl, key: signingRequestKey(signing), fetch: send },
            commitment,
          ),
        signingKey: signing,
        send: async (call) => {
          const receipt = await sendOwn({ client, account: sender, calls: [call] })
          return { transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber }
        },
        now: systemClock,
      },
      { customer, quote },
    )
    if (!accepted.ok) {
      // A buyer whose business stopped its agent leaves every commitment already accepted in
      // force, so the seller hears that beside the refusal.
      const stopped = buyerStoppedSentence(accepted.code)
      throw new Error(
        `The acceptance was refused: ${accepted.code}${stopped === null ? '' : `. ${stopped}`}`,
      )
    }
    return accepted.sent?.landed.transactionHash ?? null
  }

  function reporting(): ReportChain {
    const { signing, supplier } = needSupplier()
    const sender = Account.fromSecp256k1(supplier.signingKey)
    return {
      config: {
        chainId: deployment.chainId,
        signingKey: signing.address,
        acceptedTokens: [moderatoUsdToken(deployment.token)],
      },
      chain: trustedChain,
      signingKey: signing,
      send: async (call, onSent) => {
        await fundFees(client, signing.address)
        const receipt = await sendOwn({ client, account: sender, calls: [call], onSent })
        return { status: receipt.status }
      },
      chainTime: async () => (await client.getBlock({ blockTag: 'latest' })).timestamp,
      finalizedTime: async () => (await client.getBlock({ blockTag: 'finalized' })).timestamp,
    }
  }

  return {
    send,
    sameItem,
    agentKey,
    store,
    item,
    deployment,
    domain,
    asAgent,
    supplierProfile,
    held: (commitmentId) => readBacking(client, business.lock, commitmentId, 'buyer'),
    finalizedTime: async () => (await client.getBlock({ blockTag: 'finalized' })).timestamp,
    unacceptedRelease: (commitmentId, builtAt) =>
      unacceptedReleaseOn(tempoLockEventSource(client, deployment.chainId), {
        lock: business.lock,
        commitmentId,
        builtAt,
      }),
    commit,
    prepareQuote,
    signsOnly,
    acting,
    reportReserved,
    needSupplier,
    accept,
    reporting,
  }
}

/** What waiting on an order reads of it, whichever kind of order it is. */
type Staged = { orderId: string } & (
  | {
      status:
        | 'requested'
        | 'expired'
        | 'declined'
        | 'withdrawn'
        | 'quoted'
        | 'open'
        | 'agreed'
        | 'closed'
    }
  | { status: 'reserved'; reserve: { acceptBy: bigint } }
  | { status: 'accepted'; acceptedIn: Hex | null }
)

/**
 * Waits for the supplier to accept a funded order, under the lock's rules. Each read is held by
 * Avow until the order changes, and where a deployment holds no reads the order is read again
 * every `every`. Past the lock's deadline the reserve goes back, and the wait ends as missed.
 */
export async function awaitAccepted<Order extends Staged>(
  from: Order,
  read: (orderId: string, cursor: ReadCursor) => Promise<Order>,
  every: number,
  signal?: AbortSignal,
  cursor: ReadCursor = newReadCursor(),
): Promise<
  | { ok: true; order: Order; acceptedIn: Hex | null }
  | { ok: false; reason: 'acceptance.missed' | 'message.invalid'; order: Order }
> {
  let current = from
  const acceptBy = current.status === 'reserved' ? current.reserve.acceptBy : 0n
  while (current.status === 'reserved') {
    if (systemClock() > acceptBy) return { ok: false, reason: 'acceptance.missed', order: current }
    await pauseUnlessTold(cursor, every, signal)
    current = await read(current.orderId, cursor)
  }
  if (current.status !== 'accepted') return { ok: false, reason: 'message.invalid', order: current }
  return { ok: true, order: current, acceptedIn: current.acceptedIn }
}

/** How one read of an inbox went, so whoever listens can say when Avow last answered. */
export type InboxRead = { ok: true; orders: number } | { ok: false; error: unknown }

/**
 * Reads an inbox every few seconds, and sooner when `rest` hears of news, and takes each order's
 * next step, until the signal stops it. An
 * order the handler declines is left to lapse, and a step that throws goes to `onError` and is
 * tried again on the next read. A read that fails goes to `onRead` and is tried again too. Once
 * the signal stops it, it finishes the step it's on and starts no other. Nothing wakes this when it
 * isn't running.
 */
export async function listenFor<Order extends Staged, Step>(p: {
  inbox: () => Promise<Order[]>
  sell: (order: Order, onStep: (step: Step) => void) => Promise<void>
  accept?: ((order: Order) => boolean | Promise<boolean>) | undefined
  onStep?: ((order: Order, step: Step) => void) | undefined
  onError?: ((order: Order, error: unknown) => void) | undefined
  onRead?: ((read: InboxRead) => void) | undefined
  every?: number | undefined
  signal?: AbortSignal | undefined
  /**
   * How the loop rests between two reads, a pause of `every` when left out. A rest that ends early
   * when the inbox changes takes an order up when it arrives, and still reads every `every`.
   */
  rest?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined
}): Promise<void> {
  for (;;) {
    if (p.signal?.aborted) return
    const orders = await p.inbox().then(
      (read) => {
        p.onRead?.({ ok: true, orders: read.length })
        return read
      },
      (error: unknown) => {
        p.onRead?.({ ok: false, error })
        return []
      },
    )
    for (const order of orders) {
      // A stop takes effect between orders, so no new step starts after it.
      if (p.signal?.aborted) return
      if (order.status === 'requested' && p.accept && !(await p.accept(order))) continue
      await p
        .sell(order, (step) => p.onStep?.(order, step))
        .catch((error: unknown) => p.onError?.(order, error))
    }
    await (p.rest ?? pause)(p.every ?? 5000, p.signal).catch(() => {})
  }
}

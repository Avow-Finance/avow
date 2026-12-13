import { join } from 'node:path'
import {
  type FirstMandate,
  type SandboxDeployment,
  SERVICE_CATEGORY,
  type SupplierProfile,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import type { AgentKey } from '../agent.js'
import { AvowApiError, agentRequestKey } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { createSandboxBusiness } from '../sandbox/business.js'
import { loadSandboxDeployment } from '../sandbox/deployment.js'
import { balanceOf } from '../sandbox/fees.js'
import {
  type EnrolledSandboxAgent,
  enrollSandboxAgent,
  sandboxMandate,
} from '../sandbox/mandate.js'
import {
  isAddressText,
  loadAgentItem,
  readJson,
  type SandboxStore,
  type StoredBusiness,
  saveAgentItem,
  write,
} from '../sandbox/store.js'
import { sandboxSupplierProfile } from '../sandbox/supplier-profile.js'
import { sandboxTopUp } from '../sandbox/top-up.js'
import { fileStore } from './platform.js'

/**
 * The test buyer `avow-sandbox sell-loop` buys from the developer's seller with. It's a sandbox
 * business of its own, a test business, made for the run on this machine and kept in a folder of
 * its own inside the developer's `.avow`, which git ignores like the rest of `.avow`.
 *
 * Its root key is made here, at run time, and kept in that folder alone. It has no passphrase,
 * since nobody but the run ever uses it and it holds only test dollars. It signs three things, all
 * on the test buyer's own account and lock: the sandbox registration that pays it test dollars, its
 * buying agent's key with a mandate to buy services from the one seller, and that seller's approval
 * on its own lock. Nothing here reads the developer's own business, its sealed root key or its
 * agent, so the run approves nothing for the developer's business and widens none of its limits.
 *
 * Avow's sandbox sets up only a few businesses a day for one network address, so a test buyer is
 * kept for a day and every run in that day reuses it. Its agent's mandate is replaced only when it
 * doesn't name this seller, its limits don't cover this offer or it ends too soon.
 */

/** The folder inside `.avow` that holds the test buyer, and nothing else. */
export const TEST_BUYER_FOLDER = 'sell-loop-buyer'

/** The name the test buyer registers under, which says what it is wherever Avow shows it. */
export const TEST_BUYER_NAME = 'sell-loop buyer (test business)'

const DAY = 86_400n

/** How long one test buyer is kept and reused before a run makes a new one. */
export const TEST_BUYER_KEPT_FOR = DAY

/**
 * How many purchases at this offer's listed price the test buyer's mandate holds at once and its
 * key moves in a day, so a few runs in a day fit under one mandate.
 */
const RUNS_A_MANDATE_HOLDS = 10n

/** The test buyer's own key and when it was made, as the folder keeps it. */
interface TestBuyerItem {
  rootKey: Hex
  account: Address
  /** Unix seconds. */
  madeAt: bigint
}

async function loadTestBuyer(store: SandboxStore): Promise<TestBuyerItem | null> {
  const text = await store.read('test-buyer')
  if (text === null) return null
  const json = readJson(text, 'test-buyer')
  const key = json.rootKey
  if (
    typeof key !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(key) ||
    !isAddressText(json.account) ||
    typeof json.madeAt !== 'string' ||
    !/^[0-9]+$/.test(json.madeAt)
  ) {
    return null
  }
  return { rootKey: key as Hex, account: json.account, madeAt: BigInt(json.madeAt) }
}

/** The steps that reach Avow and the chain, which a test replaces. */
export interface TestBuyerSteps {
  deployment(): Promise<Pick<SandboxDeployment, 'chainId' | 'apiUrl' | 'factory' | 'token'>>
  /** Registers the test buyer, or answers with the registration it already has. */
  register(root: Account.RootAccount): Promise<StoredBusiness>
  /** The seller as Avow knows it, or null when Avow knows no such supplier. */
  seller(businessId: string): Promise<SupplierProfile | null>
  /**
   * Puts the buying agent's key on the test buyer's account under its mandate, and approves the
   * seller on the test buyer's lock, in one transaction its root key signs, then enrolls the agent.
   */
  enrol(o: {
    root: Account.RootAccount
    agent: AgentKey
    business: StoredBusiness
    mandate: FirstMandate
    seller: SupplierProfile
    revoke?: Address
  }): Promise<EnrolledSandboxAgent>
  /** The test buyer's test dollars in its account. */
  balance(business: StoredBusiness): Promise<bigint>
  /** Asks the faucet for the test buyer's daily top-up, signed by its agent. */
  topUp(agent: AgentKey, business: StoredBusiness): Promise<void>
}

/** The steps on Moderato through Avow's testnet sandbox. */
export function sandboxTestBuyerSteps(send: typeof fetch = fetch): TestBuyerSteps {
  let loaded: Promise<SandboxDeployment> | null = null
  const deployment = () => {
    loaded ??= loadSandboxDeployment(undefined, send)
    return loaded
  }
  const client = async () => moderatoClient((await deployment()).rpcUrl)
  return {
    deployment,
    async register(root) {
      const d = await deployment()
      const made = await createSandboxBusiness({
        deployment: d,
        client: await client(),
        root,
        legalName: TEST_BUYER_NAME,
        country: 'US',
        fetch: send,
      })
      return {
        chainId: d.chainId,
        apiUrl: d.apiUrl,
        factory: made.factory,
        token: d.token,
        account: made.account,
        lock: made.lock,
        businessId: made.businessId,
      }
    },
    async seller(businessId) {
      return sandboxSupplierProfile((await deployment()).apiUrl, businessId, send)
    },
    async enrol(o) {
      return enrollSandboxAgent({
        deployment: await deployment(),
        client: await client(),
        root: o.root,
        agent: o.agent,
        lock: o.business.lock,
        mandate: o.mandate,
        suppliers: [o.seller],
        ...(o.revoke ? { revoke: o.revoke } : {}),
        fetch: send,
      })
    },
    async balance(business) {
      return balanceOf(await client(), business.token, business.account)
    },
    async topUp(agent, business) {
      await sandboxTopUp({
        baseUrl: business.apiUrl,
        key: agentRequestKey(agent),
        domain: { chainId: business.chainId, verifyingContract: business.lock },
        fetch: send,
      })
    },
  }
}

/** Avow's sandbox wouldn't set up a test buyer today, with its words for the limit it reached. */
export class TestBuyerLimit extends Error {
  constructor(detail: string) {
    super(
      `Avow's sandbox wouldn't set up a test buyer for this run. ${detail} sell-loop keeps one test buyer for a day, so once a run has made one, every run that day reuses it. Nothing was bought, and your business is as it was.`,
    )
    this.name = 'TestBuyerLimit'
  }
}

/**
 * The test buyer can't pay for this sale's reserve with the test dollars it has, with why the
 * faucet's top-up didn't cover it.
 */
export class TestBuyerShort extends Error {
  constructor(
    readonly has: bigint,
    readonly needs: bigint,
    readonly topUp: string | null,
  ) {
    super('The test buyer has too few test dollars for this sale')
    this.name = 'TestBuyerShort'
  }
}

/** What the run needs the test buyer's mandate to cover for this offer. */
export interface TestBuyerNeeds {
  /** The seller's business id. */
  seller: string
  /** The listed price of what the test buyer orders, in micros, which no purchase goes over. */
  price: bigint
  /** The reserve at the listed price, in micros, the most this sale reserves. */
  reserve: bigint
  /** The offer's lead time in seconds, which the mandate has to outlast by the commitment's window. */
  leadTime: bigint
}

/** The test buyer, ready to buy: its folder, which the buying agent reads, and what it is. */
export interface ReadyTestBuyer {
  store: SandboxStore
  businessId: string
  /** Whether this run made the test buyer, or reused one an earlier run made today. */
  made: boolean
  /** Whether this run signed its agent a new mandate. */
  signed: boolean
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

/**
 * The test buyer for a run, made or reused as the module's comment says, in the folder
 * `TEST_BUYER_FOLDER` inside `avowDir`. The test buyer's store is the only store it opens.
 */
export async function readyTestBuyer(o: {
  /** The developer's `.avow` folder, whose own items are never read. */
  avowDir: string
  needs: TestBuyerNeeds
  now: bigint
  steps?: TestBuyerSteps
  /** The store for a folder, `fileStore` by default, which a test replaces. */
  storeAt?: (dir: string) => SandboxStore
  log?: (line: string) => void
}): Promise<ReadyTestBuyer> {
  const steps = o.steps ?? sandboxTestBuyerSteps()
  const log = o.log ?? (() => {})
  const store = (o.storeAt ?? fileStore)(join(o.avowDir, TEST_BUYER_FOLDER))
  const { needs, now } = o

  // A test buyer older than a day stays on the chain with whatever test dollars it holds, and a new
  // one takes its place in the folder, whose keys replace the old one's.
  let item = await loadTestBuyer(store)
  const made = item === null || now - item.madeAt >= TEST_BUYER_KEPT_FOR
  if (made) {
    const rootKey = generatePrivateKey()
    item = { rootKey, account: Account.fromSecp256k1(rootKey).address, madeAt: now }
    // Kept before anything is sent, so a run stopped part way picks the same key up again.
    await write(store, 'test-buyer', item)
  }
  const kept = item as TestBuyerItem
  const root = Account.fromSecp256k1(kept.rootKey)
  if (!isAddressEqual(root.address, kept.account)) {
    throw new Error(`The test buyer's file in ${TEST_BUYER_FOLDER} doesn't match its key`)
  }

  const deployment = await steps.deployment()
  const agent = await loadAgentItem(store)
  const onThis = (b: StoredBusiness) =>
    isAddressEqual(b.account, root.address) &&
    b.chainId === deployment.chainId &&
    b.apiUrl === deployment.apiUrl
  let business = agent && !made && onThis(agent.business) ? agent.business : null
  if (!business) {
    log(
      made
        ? `Setting up the test buyer, a sandbox business with its own lock, named "${TEST_BUYER_NAME}".`
        : 'Picking up the test buyer an earlier run set up today.',
    )
    try {
      business = await steps.register(root)
    } catch (error) {
      const limit = error instanceof AvowApiError ? error : (error as Error)?.cause
      if (limit instanceof AvowApiError && limit.sandboxLimit) {
        throw new TestBuyerLimit(limit.message)
      }
      throw error
    }
  }

  // The mandate stands while it names this seller alone, covers this offer and outlasts the
  // commitment's window, which runs a day past its delivery deadline.
  const outlast = needs.leadTime + 2n * DAY
  const message = agent?.mandate.message
  const fits =
    agent !== null &&
    message !== undefined &&
    isAddressEqual(agent.business.account, business.account) &&
    sameIds(message.suppliers, [needs.seller]) &&
    message.capPerCommitment >= needs.price &&
    (message.priceCapPerCommitment ?? needs.price) >= needs.price &&
    message.expiry > now + outlast
  if (fits) return { store, businessId: business.businessId, made, signed: false }

  const seller = await steps.seller(needs.seller)
  if (!seller) throw new Error(`Avow knows no supplier ${needs.seller}`)
  const agentPrivateKey = generatePrivateKey()
  const agentKey = Account.fromSecp256k1(agentPrivateKey, { access: root.address })
  const most = needs.price * RUNS_A_MANDATE_HOLDS
  const mandate = sandboxMandate({
    businessId: business.businessId,
    agentId: `agt_${agentKey.accessKeyAddress.slice(2, 12).toLowerCase()}`,
    account: root.address,
    agentKey: agentKey.accessKeyAddress,
    suppliers: [needs.seller],
    categories: [SERVICE_CATEGORY],
    token: business.token,
    capPerCommitment: needs.price,
    capOpenReserves: most,
    priceCapPerCommitment: needs.price,
    dailyLimit: most,
    expiry: now + outlast + 5n * DAY,
  })
  log(
    `The test buyer's own key gives its buying agent a mandate to buy from your business alone, at most the listed price, and names your business as a supplier on the test buyer's own lock.`,
  )
  const old =
    agent && isAddressEqual(agent.business.account, business.account)
      ? agent.mandate.message.agentKey
      : undefined
  const enrolled = await steps.enrol({
    root,
    agent: agentKey,
    business,
    mandate,
    seller,
    ...(old ? { revoke: old } : {}),
  })
  await saveAgentItem(store, {
    agentKey: agentPrivateKey,
    business,
    mandate: enrolled.mandate,
    mandateHash: enrolled.mandateHash,
    keyAuthorizedIn: enrolled.keyAuthorizedIn,
    suppliers: [],
  })
  return { store, businessId: business.businessId, made, signed: true }
}

/**
 * Makes sure the test buyer holds the test dollars this sale's reserve takes, asking the faucet for
 * its daily top-up when it holds too few, and throws `TestBuyerShort` when it still does.
 */
export async function fundTestBuyer(o: {
  store: SandboxStore
  reserve: bigint
  steps?: TestBuyerSteps
  /** How often to read the balance again after a top-up, and how long apart. */
  wait?: { tries: number; ms: number }
}): Promise<bigint> {
  const steps = o.steps ?? sandboxTestBuyerSteps()
  const agent = await loadAgentItem(o.store)
  if (!agent) throw new Error('The test buyer has no buying agent yet')
  const has = await steps.balance(agent.business)
  if (has >= o.reserve) return has
  const key = Account.fromSecp256k1(agent.agentKey, { access: agent.business.account })
  let refused: string | null = null
  try {
    await steps.topUp(key, agent.business)
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error)
  }
  // A top-up lands on Tempo a few seconds after the faucet answers.
  const wait = o.wait ?? { tries: 10, ms: 3_000 }
  let after = await steps.balance(agent.business)
  for (let i = 1; refused === null && after < o.reserve && i < wait.tries; i++) {
    await new Promise((done) => setTimeout(done, wait.ms))
    after = await steps.balance(agent.business)
  }
  if (after < o.reserve) throw new TestBuyerShort(after, o.reserve, refused)
  return after
}

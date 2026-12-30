import {
  type CommitmentReference,
  type MandateProof,
  parseMandateProof,
  parseReference,
  parseSectionDisclosure,
  periodStart,
  type SectionDisclosure,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddress, isAddressEqual } from 'viem'

/**
 * What a sandbox keeps, each item apart. `business` holds the business's root key sealed under its
 * passphrase, which only the runner opens. `agent` holds the agent's own key and the mandate it acts
 * under. `supplier` holds the signing key the business quotes and accepts jobs with, and its
 * registration as a sandbox supplier. Those two are all a job process reads. `state` holds the
 * commitments the agent made. `request` holds the key of an agent that asked a business for
 * authority and is waiting for the answer, so asking again after a restart keeps the same key.
 * `job-sales` holds the jobs a selling agent quoted, which its seller's mandate counts.
 * `bookings` holds the bookings that wait on the administrator, with no key among them.
 * `seller-ask` holds the terms a selling agent asked a seller's mandate for and the request Avow
 * took them as, so a restart finds the ask it made and never makes it twice. `sale-asks` holds the
 * sales a selling agent asked a person to approve, one for each buyer and item, with the orders
 * that wait on each and the order an approval was used for, so no approval is used twice.
 * `purchases` holds each service a buying agent is buying, by its first order, with the orders it
 * sent again while the supplier hadn't answered, so the hour runs from the first order.
 * `intents` holds each purchase of the last day by its intent id, with the commitment id of its newest
 * attempt and what its receipt shows, so the same ask reads back the purchase it already made.
 * `threads` holds the request of each thread order a buying agent opened and hasn't seen end, with
 * the proposal it signed, so the opening is sent again unchanged and the thread carried on.
 * `setup` holds the keys of an agent that started a setup and the request Avow took, so resuming it
 * after a restart keeps the same keys and pairing code. `reports` holds each report of a charge a
 * selling agent filed, with the transaction that sent it, so a report is never sent twice.
 * `want` holds the want an agent with no business started a setup for, with the offer it chose,
 * so the agent books it once the setup is active, after a restart too. `want-change` holds the change
 * the last want its limits refused would need, with that want's id, so the request that asks for it is
 * named under the want. `bargaining` holds the random bytes a buying agent draws its offers in a
 * bargain with, so a seller can't work its person's budget out of them. `auctions` holds each
 * notice the agent posted and each bid it signed, with Avow's receipt once it came back, so a send
 * that ends with no answer is sent again unchanged and the agent can check the outcome against its
 * own bid. `award-orders` holds the order the agent opened under each award it won, so from one
 * folder an award is ordered once, and an order whose send had no answer is carried on rather than
 * opened again. `tool-sets` holds the MCP server's tool sets the agent or its developer turned on, so
 * a client that doesn't refresh its list mid-session lists them once it starts again.
 * `asked-requests` holds the ids of the approval requests the MCP server's tools asked for, newest
 * last, so `request_status` with no id reads the one that waits, and a page opens only for a
 * request the call just made. `choices` holds why the agent chose the seller of each order it sent,
 * by commitment id, until the commitment is funded and keeps it. `test-buyer`
 * holds the root key of the test business `avow-sandbox sell-loop` buys with, and only ever in that
 * test buyer's own folder inside `.avow`, never beside a business's own items.
 */
export type SandboxStoreItem =
  | 'business'
  | 'agent'
  | 'supplier'
  | 'state'
  | 'request'
  | 'mailbox'
  | 'services'
  | 'job-sales'
  | 'bookings'
  | 'held-bookings'
  | 'seller-ask'
  | 'sale-asks'
  | 'purchases'
  | 'intents'
  | 'dropped'
  | 'threads'
  | 'worker'
  | 'setup'
  | 'reports'
  | 'want'
  | 'want-tender'
  | 'want-pick'
  | 'want-change'
  | 'bargaining'
  | 'auctions'
  | 'tool-sets'
  | 'firm-quotes'
  | 'accept-at'
  | 'firm-quote-opt-in'
  | 'award-orders'
  | 'asked-requests'
  | 'choices'
  | 'test-buyer'

/** The file name a folder store keeps an item under. */
export const storeItemFile = (item: SandboxStoreItem): string => `${item}.json`

/**
 * The items that hold a key, so a folder with one of them keeps an agent or a business: the
 * agent's own key, the key of an ask or a setup that waits, the business's sealed root key and the
 * supplier's signing key. Every other item only follows what those keys did.
 */
export const KEY_ITEMS: readonly SandboxStoreItem[] = [
  'agent',
  'request',
  'setup',
  'business',
  'supplier',
]

/**
 * Where a sandbox keeps its items, as text. In Node it's the `.avow` folder of the working
 * directory unless you pass a store, and that folder ignores itself in git.
 */
export interface SandboxStore {
  read(item: SandboxStoreItem): Promise<string | null>
  write(item: SandboxStoreItem, text: string): Promise<void>
  /**
   * What names the place the store keeps its items, such as a folder's resolved path, so two stores
   * over the same place take their changes in one turn. A store with none takes turns by itself.
   */
  readonly place?: string
  /**
   * Holds a lock on the place that other processes over it respect too, waiting while one holds
   * it, and answers with the way to let it go. In Node it's a file in `.avow`, as `listen.lock`
   * is. A store with none, such as one held in memory, relies on the turns in this process alone.
   */
  hold?(name: StoreLock): Promise<() => void>
  /**
   * Names the process this store runs in, and says whether one named before is known to have
   * ended, as `listen.lock` judges its holder. A process it can't judge isn't known to have. A
   * store with none can't tell, so whoever waits on another process waits its whole time.
   */
  readonly process?: StoreProcess
}

/** What a store says of the processes that use its place. */
export interface StoreProcess {
  name(): string
  ended(name: string): boolean
}

/**
 * The locks a store holds across processes. `buying` covers sending an order of a purchase, and
 * `reserving-` with a commitment's id covers the one try at its reserve.
 */
export type StoreLock = 'buying' | `reserving-${string}`

/** A store held in memory, for a test or a page that shouldn't keep anything. */
export function memoryStore(): SandboxStore {
  const items = new Map<SandboxStoreItem, string>()
  return {
    read: async (item) => items.get(item) ?? null,
    write: async (item, text) => {
      items.set(item, text)
    },
  }
}

/** A supplier the agent may book: its business id, and the URL of its adapter. */
export interface SandboxSupplier {
  id: string
  url: string
}

/** A sandbox business as Avow registered it, on the deployment it was made on. */
export interface StoredBusiness {
  chainId: number
  apiUrl: string
  /** The factory that made the business's lock, which can be an earlier one the SDK trusts. */
  factory: Address
  token: Address
  account: Address
  lock: Address
  businessId: string
}

/** The agent's item: its own key, and the mandate the business authorized for it. */
export interface AgentItem {
  agentKey: Hex
  business: StoredBusiness
  mandate: MandateProof
  mandateHash: Hex
  keyAuthorizedIn: Hex
  suppliers: SandboxSupplier[]
}

/** A commitment the agent made, with the mandate it was made under. */
export interface StoredCommitment {
  reference: CommitmentReference
  /** The reserve, in micros. */
  amount: bigint
  supplier: string
  mandateHash: Hex
  /** Unix seconds. */
  madeAt: bigint
  /**
   * The commitment's price, as `termsPrice` reads it, in micros. A commitment stored before the SDK
   * kept prices has none, and counts nothing toward a limit over a period here, though Avow counts
   * it.
   */
  price?: bigint
  /**
   * The terms' subject, shown on its own with its own salt, which says what was bought and by when.
   * A reader checks it against the terms hash the lock holds. Absent for a commitment stored before
   * the SDK kept it, or one whose copy no longer reads as a subject.
   */
  subject?: SectionDisclosure
  /** The transaction that funded it, when this agent saw it land. */
  fundedIn?: Hex
  /** Why the agent chose this seller, in the words the SDK wrote when it ordered. */
  chosen?: string
  /** When Avow recorded this agent's late cancellation of it, which the lock never shows. */
  cancelledAt?: bigint
}

const isKey = (v: unknown): v is Hex => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v)
export const isAddressText = (v: unknown): v is Address => typeof v === 'string' && isAddress(v)
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function readJson(text: string, item: SandboxStoreItem): Record<string, unknown> {
  try {
    const json: unknown = JSON.parse(text)
    if (isRecord(json)) return json
  } catch {
    // Reported below, without the text.
  }
  throw new Error(
    `The sandbox's ${item} file isn't readable. Move the .avow folder aside to start over.`,
  )
}

export const write = (store: SandboxStore, item: SandboxStoreItem, value: object) =>
  store.write(item, `${JSON.stringify(toWire({ version: 1, ...value }), null, 2)}\n`)

export function readBusiness(json: unknown): StoredBusiness | null {
  if (!isRecord(json)) return null
  const ok =
    typeof json.chainId === 'number' &&
    typeof json.apiUrl === 'string' &&
    typeof json.businessId === 'string' &&
    isAddressText(json.factory) &&
    isAddressText(json.token) &&
    isAddressText(json.account) &&
    isAddressText(json.lock)
  return ok ? (json as unknown as StoredBusiness) : null
}

function readSuppliers(json: unknown): SandboxSupplier[] | null {
  if (!Array.isArray(json)) return null
  const suppliers = json.filter(
    (s): s is SandboxSupplier =>
      isRecord(s) && typeof s.id === 'string' && typeof s.url === 'string',
  )
  return suppliers.length === json.length ? suppliers.map((s) => ({ id: s.id, url: s.url })) : null
}

/** The agent's item, or null when the business hasn't enrolled an agent. */
export async function loadAgentItem(store: SandboxStore): Promise<AgentItem | null> {
  const text = await store.read('agent')
  if (text === null) return null
  const json = readJson(text, 'agent')
  const business = readBusiness(json.business)
  const suppliers = readSuppliers(json.suppliers)
  if (
    !business ||
    !suppliers ||
    !isKey(json.agentKey) ||
    !isKey(json.mandateHash) ||
    !isKey(json.keyAuthorizedIn)
  ) {
    return null
  }
  const mandate = parseMandateProof(json.mandate, {
    chainId: business.chainId,
    lock: business.lock,
  })
  if (!mandate.ok) return null
  return {
    agentKey: json.agentKey,
    business,
    mandate: mandate.value,
    mandateHash: json.mandateHash,
    keyAuthorizedIn: json.keyAuthorizedIn,
    suppliers,
  }
}

export const saveAgentItem = (store: SandboxStore, item: AgentItem) => write(store, 'agent', item)

/**
 * Whether the agent item keeps a GPU adapter, which `book` alone books through. The item keeps
 * only adapters for suppliers its mandate names: connecting keeps the deployment's demo GPU
 * supplier when the mandate names it, and `npm start` keeps the suppliers its config lists. Which
 * supplier an adapter is for is its id, so this says nothing about Avow's demo GPU supplier itself.
 */
export const reachesGpuAdapter = (item: AgentItem): boolean => item.suppliers.length > 0

/**
 * A worker's item, in the worker's own folder under the agent's: the worker's own key, which signs
 * its requests to Avow and nothing on the chain, the business, the agent's key by its addresses
 * only, the agent's mandate the slice traces back to, the slice's id and the agent's suppliers.
 * The agent's key is never in it.
 */
export interface WorkerItem {
  workerKey: Hex
  business: StoredBusiness
  /** The agent's key on the business account, which funds every reserve the worker makes. */
  agentKey: Address
  mandate: MandateProof
  /**
   * The mandate the agent's key was put on with, first in its chain, so the worker's own check
   * reads whether the key began under a setup's weekly budget. Null for a worker handed out before
   * it was kept, whose own check then reads `mandate`, and the agent's signer, which holds the
   * key's first mandate, still refuses what the rule refuses.
   */
  keyMandate: MandateProof | null
  sliceId: Hex
  label: string | null
  suppliers: SandboxSupplier[]
}

/** The worker's item, or null when the folder holds no worker. */
export async function loadWorkerItem(store: SandboxStore): Promise<WorkerItem | null> {
  const text = await store.read('worker')
  if (text === null) return null
  const json = readJson(text, 'worker')
  const business = readBusiness(json.business)
  const suppliers = readSuppliers(json.suppliers)
  if (
    !business ||
    !suppliers ||
    !isKey(json.workerKey) ||
    !isKey(json.sliceId) ||
    typeof json.agentKey !== 'string' ||
    !isAddress(json.agentKey, { strict: false }) ||
    !(json.label === null || typeof json.label === 'string')
  ) {
    return null
  }
  const mandate = parseMandateProof(json.mandate, {
    chainId: business.chainId,
    lock: business.lock,
  })
  if (!mandate.ok) return null
  const expected = { chainId: business.chainId, lock: business.lock }
  const keyMandate =
    json.keyMandate === undefined || json.keyMandate === null
      ? null
      : parseMandateProof(json.keyMandate, expected)
  if (keyMandate !== null && !keyMandate.ok) return null
  return {
    workerKey: json.workerKey,
    business,
    agentKey: json.agentKey as Address,
    mandate: mandate.value,
    keyMandate: keyMandate === null ? null : keyMandate.value,
    sliceId: json.sliceId,
    label: json.label,
    suppliers,
  }
}

export const saveWorkerItem = (store: SandboxStore, item: WorkerItem) =>
  write(store, 'worker', item)

const isDigits = (v: unknown): v is string => typeof v === 'string' && /^[0-9]+$/.test(v)

/** What a stored commitment says beside the facts every one has, each left out when it doesn't read. */
function readCommitmentDetails(
  c: Record<string, unknown>,
): Pick<StoredCommitment, 'subject' | 'fundedIn' | 'chosen' | 'cancelledAt'> {
  const subject = c.subject === undefined ? null : parseSectionDisclosure(c.subject)
  return {
    ...(subject?.ok && subject.value.section === 'subject' ? { subject: subject.value } : {}),
    ...(isKey(c.fundedIn) ? { fundedIn: c.fundedIn } : {}),
    ...(typeof c.chosen === 'string' ? { chosen: c.chosen } : {}),
    ...(isDigits(c.cancelledAt) ? { cancelledAt: BigInt(c.cancelledAt) } : {}),
  }
}

/** One commitment as the folder keeps it, or null when it doesn't read as one. */
function readStoredCommitment(c: unknown): StoredCommitment | null {
  if (!isRecord(c)) return null
  const reference = parseReference(c.reference)
  if (
    !reference.ok ||
    reference.value.kind !== 'commitment' ||
    !isDigits(c.amount) ||
    typeof c.supplier !== 'string' ||
    !isKey(c.mandateHash) ||
    !isDigits(c.madeAt) ||
    (c.price !== undefined && !isDigits(c.price))
  ) {
    return null
  }
  return {
    reference: reference.value,
    amount: BigInt(c.amount),
    supplier: c.supplier,
    mandateHash: c.mandateHash,
    madeAt: BigInt(c.madeAt),
    ...(isDigits(c.price) ? { price: BigInt(c.price) } : {}),
    ...readCommitmentDetails(c),
  }
}

/** The commitments the folder keeps, and each of its records that doesn't read as one. */
export async function storedCommitments(
  store: SandboxStore,
): Promise<{ commitments: StoredCommitment[]; unreadable: unknown[] }> {
  const text = await store.read('state')
  const kept: unknown = text === null ? [] : readJson(text, 'state').commitments
  // A file with no list in it holds something this reader can't tell, so it counts as one record.
  const records: unknown[] = Array.isArray(kept) ? kept : [kept ?? null]
  const read = records.map((record) => ({ record, commitment: readStoredCommitment(record) }))
  return {
    commitments: read.flatMap((r) => r.commitment ?? []),
    unreadable: read.filter((r) => r.commitment === null).map((r) => r.record),
  }
}

/** The commitments the agent made, as far as each still parses. */
export const loadCommitments = async (store: SandboxStore): Promise<StoredCommitment[]> =>
  (await storedCommitments(store)).commitments

/**
 * The stored commitments that sit in the business's own lock, each once, and how many name some
 * other place. The folder's file can be edited, so only the lock the agent acts on is ever read, and
 * a record that names another says nothing about it.
 */
export function onLock(
  stored: readonly StoredCommitment[],
  at: { chainId: number; lock: Address },
): { commitments: StoredCommitment[]; elsewhere: number } {
  const here = stored.filter(
    ({ reference: r }) =>
      r.chainId === at.chainId && r.side === 'buyer' && isAddressEqual(r.lock, at.lock),
  )
  const byId = new Map<string, StoredCommitment>()
  for (const c of here) {
    const id = c.reference.commitmentId.toLowerCase()
    if (!byId.has(id)) byId.set(id, c)
  }
  return { commitments: [...byId.values()], elsewhere: stored.length - here.length }
}

/** Keeps when Avow recorded a late cancellation with the commitment it cancelled. */
export const keepCancellation = (
  store: SandboxStore,
  commitmentId: Hex,
  cancelledAt: bigint,
): Promise<void> =>
  inTurn(store, async () => {
    const { commitments, unreadable } = await storedCommitments(store)
    const id = commitmentId.toLowerCase()
    await write(store, 'state', {
      commitments: [
        ...unreadable,
        ...commitments.map((c) =>
          c.reference.commitmentId.toLowerCase() === id ? { ...c, cancelledAt } : c,
        ),
      ],
    })
  })

/**
 * The prices of the commitments this agent made within the last `period` seconds before `now`,
 * under every mandate its key held. It's the SDK's own count toward a mandate's limit over a period.
 * It counts by when the SDK stored each commitment, a moment after Avow approved it, so it never
 * counts one for less time than Avow does.
 */
export async function committedWithin(
  store: SandboxStore,
  period: bigint,
  now: bigint,
): Promise<bigint> {
  const since = periodStart(now, period)
  return (await loadCommitments(store))
    .filter((c) => c.madeAt > since)
    .reduce((sum, c) => sum + (c.price ?? 0n), 0n)
}

export const saveCommitments = (store: SandboxStore, commitments: readonly StoredCommitment[]) =>
  write(store, 'state', { commitments })

/**
 * Adds one commitment the agent just made, with its price, reading the list again first so
 * another process's addition isn't lost. A record that doesn't read stays as it is, so an answer
 * can still say the folder holds one it can't tell.
 */
export async function addCommitment(
  store: SandboxStore,
  c: StoredCommitment & { price: bigint },
): Promise<void> {
  const { commitments, unreadable } = await storedCommitments(store)
  await write(store, 'state', { commitments: [...unreadable, ...commitments, c] })
}

/**
 * One change at a time to what a store keeps, in this process. Each change reads a file and writes
 * it back, so two at once would lose one, and a check that reads every sale before recording one
 * would let two pass the same limit. Stores over the same place share a turn, so every way the SDK
 * opens a folder takes its changes in one line. Another process on the same folder isn't held back
 * by this. `avow-sandbox listen` takes a lock so a second listener won't start, but the MCP server's
 * `sell`, the SDK's `sell` and a `start` session take none, so run one seller on a folder at a time.
 */
export const inTurn = <T>(store: SandboxStore, change: () => Promise<T>): Promise<T> =>
  inLine('items', store, change)

/**
 * One send of a buyer's order at a time from a place: in this process by its turn, and across
 * processes by the store's `buying` lock where it holds one. A send reads the purchases the folder
 * keeps, ends the order it replaces and keeps the new one, so two at once could both carry the
 * same purchase on. It takes its own line, so a change of items inside it never waits on itself.
 */
export const whileSending = <T>(store: SandboxStore, send: () => Promise<T>): Promise<T> =>
  inLine('buying', store, async () => {
    const release = store.hold ? await store.hold('buying') : null
    try {
      return await send()
    } finally {
      release?.()
    }
  })

/**
 * One try at a commitment's reserve at a time from a place, across processes too where the store
 * holds locks, so whoever dropped its order can wait until a try that began before has ended.
 */
export const whileReserving = <T>(
  store: SandboxStore,
  commitmentId: string,
  reserve: () => Promise<T>,
): Promise<T> => {
  const name = `reserving-${commitmentId.toLowerCase()}` as const
  return inLine(name, store, async () => {
    const release = store.hold ? await store.hold(name) : null
    try {
      return await reserve()
    } finally {
      release?.()
    }
  })
}

/**
 * One report of a charge at a time from a place, in this process. Reports take their own line, so a
 * report that waits on the chain never holds back a quote or an order. Another process on the same
 * folder isn't held back, and the lock takes one report at a time on a commitment either way.
 */
export const whileReporting = <T>(store: SandboxStore, report: () => Promise<T>): Promise<T> =>
  inLine('reports', store, report)

const placeTurns = new Map<string, Promise<unknown>>()
const storeTurns = new WeakMap<SandboxStore, Map<string, Promise<unknown>>>()

/** Runs `change` after every change before it in the same line for the same place. */
function inLine<T>(line: string, store: SandboxStore, change: () => Promise<T>): Promise<T> {
  const lines = storeTurns.get(store) ?? new Map<string, Promise<unknown>>()
  storeTurns.set(store, lines)
  const key = `${line}:${store.place ?? ''}`
  const last =
    (store.place === undefined ? lines.get(line) : placeTurns.get(key)) ?? Promise.resolve()
  const turn = last.then(change, change)
  const settled = turn.catch(() => {})
  if (store.place === undefined) lines.set(line, settled)
  else placeTurns.set(key, settled)
  return turn
}

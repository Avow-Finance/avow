import {
  parseSandboxDeployment,
  SANDBOX_DEPLOYMENT_PATH,
  type SandboxDeployment,
  TEMPO_MODERATO,
} from '@avow-finance/spec'
import { type Address, isAddressEqual } from 'viem'
import { MODERATO_FACTORIES, type TrustedFactory } from '../moderato.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import type { StoredBusiness } from './store.js'

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

/** Every lock factory the SDK trusts on a chain, oldest first, and none on any other chain. */
export function trustedFactories(chainId: number): readonly TrustedFactory[] {
  return chainId === TEMPO_MODERATO ? MODERATO_FACTORIES : []
}

/** The addresses of every lock factory the SDK trusts on a chain, oldest first. */
export const trustedFactoryAddresses = (chainId: number): Address[] =>
  trustedFactories(chainId).map((f) => f.address)

/**
 * The block the oldest factory the SDK trusts on a chain was created in. No lock of Avow's on the
 * chain, and no key authorized for one, is older. It throws on a chain where the SDK trusts none.
 */
export function oldestTrustedBlock(chainId: number): bigint {
  const oldest = trustedFactories(chainId)[0]
  if (!oldest) throw new Error(`The SDK trusts no factory on chain ${chainId}`)
  return oldest.createdIn
}

/**
 * The factories whose locks a service reads, oldest first. A service on a factory the SDK trusts
 * reads every trusted factory, so a business keeps its lock when the sandbox moves to a newer one.
 * A service on any other factory, such as one a rehearsal deploys for itself, reads that one alone.
 */
export function factoriesToRead(chainId: number, current: Address): Address[] {
  return trustedFactory(chainId, current) ? trustedFactoryAddresses(chainId) : [current]
}

/** The trusted factory at this address on a chain, or null when the SDK doesn't trust it. */
export function trustedFactory(chainId: number, address: Address): TrustedFactory | null {
  return trustedFactories(chainId).find((f) => isAddressEqual(f.address, address)) ?? null
}

/** The deployment file as it was read, with the URL it came from. */
export interface DeploymentFile {
  url: string
  ok: boolean
  json: unknown
}

/**
 * The process's own fetch, for every call given none. It's one function, so the calls of one
 * process share the deployment file they read, and it calls whatever `fetch` is when it's called.
 */
export const processFetch: typeof fetch = (input, init) => fetch(input, init)

/**
 * How long a process works from one read of the deployment file, in milliseconds. The file names
 * the API, the chain and the factory, and grants nothing: the SDK checks the factory against the
 * ones it trusts at every use, and Avow and the lock check the rest. It isn't kept for the life of
 * the process, so a server that runs for days still finds a new deployment.
 */
export const DEPLOYMENT_FILE_LASTS_MS = 10 * 60_000

/** What one fetch knows of the file at one URL: its last whole read, and the one on its way. */
interface FileReads {
  held: { at: number; file: DeploymentFile } | null
  coming: { at: number; file: Promise<DeploymentFile> } | null
}

/** The reads each fetch made, by URL. */
const filesRead = new WeakMap<typeof fetch, Map<string, FileReads>>()

/**
 * The deployment file the sandbox's screen publishes, as JSON, with the URL it came from. A read
 * this process made with the same fetch at most `maxAge` milliseconds ago answers again, and a
 * read on its way is shared, so a caller content with an older read never waits on another's newer
 * one. Only a file that describes a deployment the SDK takes is kept, so a sign-in page, a body cut
 * short or a factory it doesn't trust is read again by the next call. With `maxAge` 0 the file is
 * always read.
 */
export async function readDeploymentFile(
  screenUrl: string = SANDBOX_SCREEN_URL,
  send: typeof fetch = processFetch,
  maxAge: number = 0,
): Promise<DeploymentFile> {
  const url = `${new URL(screenUrl).origin}${SANDBOX_DEPLOYMENT_PATH}`
  // Kept by the fetch that ran, so one put in place of the process's own never meets its answers.
  const by = send === processFetch ? globalThis.fetch : send
  const byUrl = filesRead.get(by) ?? new Map<string, FileReads>()
  filesRead.set(by, byUrl)
  const reads = byUrl.get(url) ?? { held: null, coming: null }
  byUrl.set(url, reads)
  const at = Date.now()
  const { held, coming } = reads
  if (held && isWithin(at - held.at, maxAge)) return held.file
  if (coming && isWithin(at - coming.at, maxAge)) return coming.file
  const read = { at, file: fetchDeploymentFile(url, send) }
  reads.coming = read
  try {
    const file = await read.file
    const newest = reads.held === null || reads.held.at <= at || reads.held.at > Date.now()
    if (newest && describesDeployment(file)) reads.held = { at, file }
    return file
  } finally {
    if (reads.coming === read) reads.coming = null
  }
}

/** Whether a read is young enough. A clock set back makes an age negative, which counts as old. */
const isWithin = (age: number, maxAge: number) => age >= 0 && age < maxAge

/** Whether `deploymentOf` takes the file, which is the one rule for what a usable file is. */
function describesDeployment(file: DeploymentFile): boolean {
  try {
    deploymentOf(file)
    return true
  } catch {
    return false
  }
}

async function fetchDeploymentFile(url: string, send: typeof fetch): Promise<DeploymentFile> {
  let response: Response
  try {
    response = await send(url, { signal: AbortSignal.timeout(15_000) })
  } catch (error) {
    throw new Error(`The sandbox at ${url} didn't answer: ${describe(error)}`)
  }
  return { url, ok: response.ok, json: await response.json().catch(() => null) }
}

/**
 * The deployment a deployment file describes. It refuses a deployment whose factory isn't one the
 * SDK trusts on that chain, so a changed settings file can't point the sandbox, or its verifier,
 * at another factory's locks.
 */
export function deploymentOf(file: DeploymentFile): SandboxDeployment {
  const parsed = parseSandboxDeployment(file.json)
  if (!file.ok || !parsed.ok) throw new Error(`${file.url} doesn't describe a testnet deployment`)
  const { chainId, factory } = parsed.value
  if (!trustedFactory(chainId, factory)) {
    const trusted = trustedFactories(chainId).map((f) => f.address)
    throw new Error(
      `${file.url} names the factory ${factory}, but on chain ${chainId} the SDK trusts only ${trusted.join(', ') || 'none'}`,
    )
  }
  return parsed.value
}

/**
 * The facts of the deployment the sandbox's screen runs against, as it publishes them, from a read
 * at most `DEPLOYMENT_FILE_LASTS_MS` old.
 */
export async function loadSandboxDeployment(
  screenUrl: string = SANDBOX_SCREEN_URL,
  send: typeof fetch = processFetch,
): Promise<SandboxDeployment> {
  return deploymentOf(await readDeploymentFile(screenUrl, send, DEPLOYMENT_FILE_LASTS_MS))
}

/**
 * Whether a business was made on this deployment, so its lock and registration still hold. Its
 * lock may come from an earlier factory the SDK still trusts, since a business keeps its lock when
 * the sandbox moves to a newer factory. The deployment's own factory always counts, which matters
 * only for a deployment on a factory the SDK doesn't trust, as tests use.
 */
export const madeOn = (b: StoredBusiness, d: SandboxDeployment): boolean =>
  b.chainId === d.chainId &&
  b.apiUrl === d.apiUrl &&
  (isAddressEqual(b.factory, d.factory) || trustedFactory(d.chainId, b.factory) !== null) &&
  isAddressEqual(b.token, d.token)

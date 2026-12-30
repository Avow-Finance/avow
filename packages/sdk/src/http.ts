import {
  API_PATHS,
  API_REQUEST_MAX_VALIDITY,
  type ApiRequest,
  type AvowDomain,
  CLIENT_HEADER,
  clientLabelOf,
  contestStatementHash,
  describeReason,
  type Enrollment,
  type EnrollmentRequest,
  encodeApiBody,
  isApiAudience,
  newRequestId,
  type Parsed,
  parseApiError,
  parseAskAgainAt,
  parseBidderCooldown,
  parseCancellationAnswer,
  parseContestStatementAnswer,
  parseEnrollment,
  parseReserveApproval,
  parseSandboxLimitRefusal,
  parseSponsorship,
  parseSponsorshipRefusal,
  parseStartReceiptAnswer,
  parseStartRequestAnswer,
  parseSupplierAuthorizationAnswer,
  parseWaitingRequest,
  type ReasonCode,
  type RequestKey,
  type SandboxLimitRefusal,
  type Signed,
  type SponsorshipRefusal,
  type SupplierAuthorizationAnswer,
  sandboxLimitText,
  signApiRequest,
  VERSION_HEADER,
  WAIT_AFTER_HEADER,
  WAIT_HEADER,
  WAIT_SECONDS_MAX,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import type { PrivateKeyAccount } from 'viem/accounts'
import type { Account as TempoAccount } from 'viem/tempo'
import type { AgentKey } from './agent.js'
import type { AvowApi, AvowRecords, BusinessRecords } from './avow-api.js'

/**
 * Avow's API refused a request, answered with something the client can't use, or gave no definite
 * answer in time. `status` is the HTTP status, 0 when no answer came, and `reason` the reason code
 * Avow gave, or the parser's reason for an answer that doesn't parse. `requestId` names the
 * operation. Sending the same signed bytes again is always safe, since Avow answers an identical
 * repeat without acting again.
 */
export class AvowApiError extends Error {
  readonly status: number
  readonly reason: ReasonCode | null
  readonly requestId: Hex
  /**
   * Whether Avow answered definitely, with a refusal or an answer the client can't use. When it's
   * false the client gave up with no definite answer, so Avow may still have recorded the request,
   * and a caller shouldn't treat it as refused.
   */
  readonly definite: boolean
  /**
   * What Avow's relay added to its refusal, such as when the key can ask again or which budget is
   * spent, or null for any other answer.
   */
  readonly sponsorship: SponsorshipRefusal | null
  /**
   * The limit a sandbox registration or top-up reached and when it frees up, or null for any other
   * answer. The error's message then says both in plain words, in this machine's time zone.
   */
  readonly sandboxLimit: SandboxLimitRefusal | null
  /**
   * The approval request a refusal with `approval_request.already_waiting` names, which already
   * waits on the same subject, or null for any other answer.
   */
  readonly waitingRequest: string | null
  /**
   * When a bidder's key takes bids again, in unix seconds by Avow's clock, for a refusal with
   * `auction.bidder_cooldown`, or null for any other answer.
   */
  readonly cooldownEndsAt: bigint | null
  /**
   * When this agent can ask its administrator again, in unix seconds by Avow's clock, for a refusal
   * of an ask made too soon, or null for any other answer.
   */
  readonly askAgainAt: bigint | null
  /** When Avow says the same request can be sent again, in unix seconds, or null where it doesn't. */
  readonly retryAt: bigint | null

  constructor(
    message: string,
    details: {
      status: number
      reason: ReasonCode | null
      requestId: Hex
      definite: boolean
      sponsorship?: SponsorshipRefusal | null
      sandboxLimit?: SandboxLimitRefusal | null
      waitingRequest?: string | null
      cooldownEndsAt?: bigint | null
      askAgainAt?: bigint | null
      retryAt?: bigint | null
    },
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'AvowApiError'
    this.status = details.status
    this.reason = details.reason
    this.requestId = details.requestId
    this.definite = details.definite
    this.sponsorship = details.sponsorship ?? null
    this.sandboxLimit = details.sandboxLimit ?? null
    this.waitingRequest = details.waitingRequest ?? null
    this.cooldownEndsAt = details.cooldownEndsAt ?? null
    this.askAgainAt = details.askAgainAt ?? null
    this.retryAt = details.retryAt ?? null
  }
}

/** The time a refusal gives to send the same request again, or null for one that gives none. */
function retryAtOf(json: unknown): bigint | null {
  const { error } = (json ?? {}) as { error?: { retryAt?: unknown } }
  const at = error?.retryAt
  return typeof at === 'string' && /^\d{1,20}$/.test(at) ? BigInt(at) : null
}

/**
 * Whether Avow answered that it serves no such route, which is how a deployment says it doesn't
 * carry a feature. It's a definite 404 in Avow's own words for it, so a 404 for anything else,
 * such as a record Avow doesn't hold, never reads as a feature that's absent. Every caller that
 * tells a missing feature from a refusal reads it here.
 */
export const routeAbsent = (error: unknown): boolean =>
  error instanceof AvowApiError &&
  error.definite &&
  error.status === 404 &&
  error.reason === 'request.invalid' &&
  /no such route/i.test(error.message)

/** The reason Avow gave somewhere in an error's causes, such as its relay's refusal. */
export function relayReason(error: unknown): ReasonCode | null {
  let e: unknown = error
  for (let i = 0; i < 6 && e instanceof Error; i++) {
    if (e instanceof AvowApiError && e.reason) return e.reason
    e = e.cause
  }
  return null
}

/**
 * Whether an order sent to Avow was refused outright, so Avow never held it. An answer with no
 * refusal in it that the SDK can't read leaves that open, and so does no answer, so the order is
 * kept and sent again unchanged. An error that isn't Avow's stopped it before it went.
 */
export const refusedOutright = (error: unknown): boolean =>
  !(error instanceof AvowApiError) || (error.definite && error.status >= 400)

/** One resend of the same bytes after no definite answer, as `onResend` receives it. */
export interface AvowResend {
  requestId: Hex
  /** The last answer's status, or 0 when none came. */
  status: number
  /** The last answer's reason, when Avow gave one. */
  reason: ReasonCode | null
  /** What happened to the last attempt. */
  message: string
  /** Milliseconds until the bytes go again. */
  waitMs: number
}

let requestClient: string | null = null

/**
 * Names the client every request from this process says it runs in, such as `Terminal` or the MCP
 * client that started the server. The label is the agent's own word, and the console shows it as
 * that. A label that isn't one is dropped.
 */
export function setRequestClient(label: string | null): void {
  requestClient = clientLabelOf(label)
}

/**
 * `send` with every signed request to Avow naming the client `client` gives, in place of any this
 * process set. A server that holds many agents gives each one its own, so no business's console ever
 * shows the client another person works in. With no name, the request names none.
 */
export const fetchAsClient =
  (send: typeof fetch, client: () => string | null): typeof fetch =>
  (input, init) => {
    const headers = new Headers(init?.headers)
    if (!headers.has('authorization')) return send(input, init)
    const label = clientLabelOf(client())
    if (label) headers.set(CLIENT_HEADER, label)
    else headers.delete(CLIENT_HEADER)
    return send(input, { ...init, headers })
  }

export interface AvowRequestConfig {
  /**
   * The deployment's origin, such as `https://api.testnet.avow.finance`. It is the audience every
   * request is signed for, so it can't carry a path, query or fragment.
   */
  baseUrl: string
  /** The key that signs every request: an agent's through `agentRequestKey`, or a supplier's. */
  key: RequestKey
  /** Seconds each signed request stays valid, two minutes by default. Avow refuses more than five. */
  requestValidity?: bigint
  /**
   * Seconds the client keeps sending the same bytes while no definite answer comes, ten minutes by
   * default. It keeps going past the request's expiry, since Avow answers an identical repeat of a
   * request it has recorded, and says `message.expired` about one it never started.
   */
  retryFor?: bigint
  /** Milliseconds before the first resend, doubling up to 15 seconds. */
  retryWait?: number
  /** Milliseconds one attempt may take before it's abandoned and sent again, 30 seconds by default. */
  attemptTimeout?: number
  /**
   * Which client this agent runs in, sent in the `avow-client` header so its business's console can
   * show it. The label this process set with `setRequestClient` by default, and none in a browser.
   */
  client?: string
  /** The clock, in unix seconds. The system clock by default. */
  now?: () => bigint
  fetch?: typeof fetch
  /**
   * Headers sent with every request beside the signed ones, such as one saying which parts of an
   * answer this client reads. They're outside the signature, so they never decide what Avow does.
   */
  headers?: Readonly<Record<string, string>>
  /** Receives each signed request, so the signer can keep the record of what it asked Avow. */
  onSigned?: (request: Signed<ApiRequest>) => void
  /** Hears about each resend before it waits, so a long run of them never goes unseen. */
  onResend?: (resend: AvowResend) => void
}

export interface HttpAvowApiConfig extends AvowRequestConfig {
  /** The chain and lock the agent's mandate names. Every request is signed under this domain. */
  domain: AvowDomain
}

/** One operation for Avow's API. */
export interface AvowRequest<T> {
  /** The chain and lock the request is signed under. */
  domain: AvowDomain
  path: string
  body: unknown
  /**
   * Parses the JSON body of a 2xx answer, or gives the reason it can't. Avow answers a repeat with
   * the answer it recorded, so an answer this refuses would come back the same, and it's thrown at
   * once with that reason. It gets the digest of the request it answers, which Avow's timestamps
   * name, and the audience that request was signed for.
   */
  read: (json: unknown, sent: { digest: Hex; audience: string }) => Parsed<T>
  /**
   * Where this resource's reads stand, for a read that can wait. With one, the request asks Avow
   * to hold it until its answer differs from the last one the cursor saw, and the cursor keeps the
   * new answer's version. Use one cursor for one path, and only for a read, which changes nothing.
   */
  cursor?: ReadCursor
  /**
   * The most a read with a cursor waits on Avow, in milliseconds, `WAIT_SECONDS_MAX` seconds when
   * left out and never more. With 0 Avow answers at once and still says the answer's version, for
   * a caller that only wants to know where its next wait starts.
   */
  waitMs?: number
  /** Stops the request, which then throws the signal's reason and is never sent again. */
  signal?: AbortSignal
}

/**
 * Where one resource's reads stand. `fresh` before any read. `told` once Avow's last answer
 * carried a version, so it holds the next read until there's news. `untold` when the last answer
 * carried none, from a deployment that holds no reads or one too busy to hold this one, so the
 * caller pauses before it reads again.
 */
export interface ReadCursor {
  state: 'fresh' | 'told' | 'untold'
  /** The version of the last answer that carried one, which the next read waits past. */
  version: string | null
  /** When the last answer came, in epoch milliseconds, or 0 before any. */
  readAt: number
  /**
   * Whether the last read named a version to wait past and was still answered within
   * `QUICK_ANSWER_MS`. One such answer is news that came quickly. A run of them is an answer whose
   * version never settles, so a loop rests a moment after each.
   */
  quick: boolean
}

/** How soon an answer to a read that named a version counts as quick, in milliseconds. */
export const QUICK_ANSWER_MS = 250

/** A cursor for a resource nobody has read yet. */
export const newReadCursor = (): ReadCursor => ({
  state: 'fresh',
  version: null,
  readAt: 0,
  quick: false,
})

/** How long past the seconds it asked Avow to wait an attempt is given, in milliseconds. */
const HELD_ATTEMPT_MARGIN = 10_000

/** The agent's access key as a request signer: its own address and its bare signature. */
export function agentRequestKey(key: AgentKey): RequestKey {
  return {
    address: key.accessKeyAddress,
    signDigest: (hash) => key.sign({ hash, raw: true }),
  }
}

/**
 * The business account's root key as a request signer. Its address is the account's own, and a
 * root key signs bare, so Avow reads the signature as the account's without a keychain envelope.
 * It takes a Tempo root account or a plain key, and never an access key, whose signature would
 * speak for its account through the keychain instead.
 */
export function rootRequestKey(root: TempoAccount.RootAccount | PrivateKeyAccount): RequestKey {
  return { address: root.address, signDigest: (hash) => root.sign({ hash }) }
}

/**
 * A supplier's signing key as a request signer, for the requests a supplier signs itself, such as
 * asking Avow for an authorization or quoting the test customer. It's a plain key, so it signs bare.
 */
export function signingRequestKey(key: PrivateKeyAccount): RequestKey {
  return { address: key.address, signDigest: (hash) => key.sign({ hash }) }
}

const MAX_WAIT = 15_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)
const systemClock = () => BigInt(Math.floor(Date.now() / 1000))

function readJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The audience a base URL names, or a throw when it names more than an origin. */
function audienceOf(baseUrl: string): string {
  const url = new URL(baseUrl)
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    throw new RangeError(`${baseUrl} has to be an origin, with no path, query or fragment`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new RangeError(`${baseUrl} can't carry a user name or password`)
  }
  if (!isApiAudience(url.origin)) {
    throw new RangeError(`${url.origin} isn't an http or https origin Avow can serve`)
  }
  return url.origin
}

/**
 * Sends operations to Avow's hosted API, each with a fresh request id and signed with `key` for the
 * deployment at `baseUrl`. It sends the same bytes again after no answer, an answer of any status
 * whose body isn't JSON, a 5xx or `request.in_progress`, until Avow answers definitely or
 * `retryFor` runs out. Avow answers with JSON whatever the status, so bytes that aren't JSON never
 * came whole from Avow. Avow answers an identical repeat with its first answer and does nothing
 * again, so a lost answer never turns into a second action. It never follows a redirect, so a
 * signed body goes nowhere but the deployment it was signed for. A refusal, which is any other 4xx
 * with a JSON body, a 2xx answer `read` refuses, or no definite answer in time, throws an
 * `AvowApiError` with the reason.
 */
/** Headers the SDK sets itself on every request, which `headers` may not name in any case. */
const OWN_HEADERS = new Set(['authorization', 'content-type', CLIENT_HEADER.toLowerCase()])

export function avowRequests(config: AvowRequestConfig) {
  const audience = audienceOf(config.baseUrl)
  const { key } = config
  const validity = config.requestValidity ?? 120n
  if (validity <= 0n || validity > API_REQUEST_MAX_VALIDITY) {
    throw new RangeError(`A request can stay valid for 1 to ${API_REQUEST_MAX_VALIDITY} seconds`)
  }
  const retryFor = config.retryFor ?? 600n
  const firstWait = config.retryWait ?? 1000
  const attemptTimeout = config.attemptTimeout ?? 30_000
  const now = config.now ?? systemClock
  const fetchOnce = config.fetch ?? fetch
  for (const name of Object.keys(config.headers ?? {})) {
    if (OWN_HEADERS.has(name.toLowerCase())) {
      throw new RangeError(`The ${name} header is the SDK's own, so it can't be set in headers`)
    }
  }

  return async function send<T>(sent: AvowRequest<T>): Promise<T> {
    const { domain, path, body: value, read, cursor, signal } = sent
    // A read with a cursor asks Avow to hold it. The headers are outside the signature, and a
    // deployment from before waiting reads ignores them and answers at once.
    const waitSeconds = Math.min(
      WAIT_SECONDS_MAX,
      Math.max(0, Math.ceil((sent.waitMs ?? WAIT_SECONDS_MAX * 1000) / 1000)),
    )
    const waitHeaders: Record<string, string> = cursor
      ? {
          [WAIT_HEADER]: String(waitSeconds),
          ...(cursor.version === null ? {} : { [WAIT_AFTER_HEADER]: cursor.version }),
        }
      : {}
    // An attempt Avow may hold gets the seconds it asked for and a margin before it's abandoned.
    const timeout =
      cursor?.version == null || waitSeconds === 0
        ? attemptTimeout
        : Math.max(attemptTimeout, waitSeconds * 1000 + HELD_ATTEMPT_MARGIN)
    // Read when each request goes, since an MCP server learns its client after it has started.
    const client = clientLabelOf(config.client ?? requestClient)
    const clientHeader: Record<string, string> = client ? { [CLIENT_HEADER]: client } : {}
    const body = encodeApiBody(value)
    const requestId = newRequestId()
    const { authorization, request, digest } = await signApiRequest({
      key,
      domain,
      audience,
      method: 'POST',
      path,
      body,
      requestId,
      expiry: now() + validity,
    })
    config.onSigned?.(request)
    const sentAt = Date.now()
    const namedVersion = cursor?.version != null && waitSeconds > 0
    const giveUpAt = now() + retryFor
    let wait = firstWait
    let last = 'no attempt was made'
    let lastStatus = 0
    let lastReason: ReasonCode | null = null
    for (;;) {
      try {
        const response = await fetchOnce(`${audience}${path}`, {
          method: 'POST',
          headers: {
            ...config.headers,
            ...waitHeaders,
            authorization,
            'content-type': 'application/json',
            ...clientHeader,
          },
          body,
          redirect: 'error',
          signal: signal
            ? AbortSignal.any([AbortSignal.timeout(timeout), signal])
            : AbortSignal.timeout(timeout),
        })
        const json = readJson(await response.text())
        lastStatus = response.status
        if (json === undefined) {
          // Avow answers with JSON whatever the status, its refusals included, so bytes that aren't
          // JSON were cut off or replaced on their way, as by a proxy's error page, and go again.
          last = `The last answer was unreadable, a ${response.status} whose body isn't JSON.`
          lastReason = null
        } else if (response.ok) {
          const answer = read(json, { digest, audience })
          if (answer.ok) {
            if (cursor) {
              const version = response.headers.get(VERSION_HEADER)
              cursor.state = version === null ? 'untold' : 'told'
              if (version !== null) cursor.version = version
              cursor.readAt = Date.now()
              cursor.quick = namedVersion && cursor.readAt - sentAt < QUICK_ANSWER_MS
            }
            return answer.value
          }
          throw new AvowApiError(`Avow's answer can't be used: ${describeReason(answer.reason)}`, {
            status: lastStatus,
            reason: answer.reason,
            requestId,
            definite: true,
          })
        } else {
          const error = parseApiError(json)
          lastReason = error?.reason ?? null
          last = error?.message ?? `Avow's API answered ${response.status}`
          if (response.status < 500 && lastReason !== 'request.in_progress') {
            const sandboxLimit = parseSandboxLimitRefusal(json)
            // A sandbox limit says what it counts and when it frees up, which the API's own
            // sentence leaves to its fields.
            throw new AvowApiError(
              sandboxLimit ? sandboxLimitText(sandboxLimit, { now: now() }) : last,
              {
                status: lastStatus,
                reason: lastReason,
                requestId,
                definite: true,
                sponsorship: parseSponsorshipRefusal(json),
                sandboxLimit,
                waitingRequest: parseWaitingRequest(json),
                cooldownEndsAt: parseBidderCooldown(json),
                askAgainAt: parseAskAgainAt(json),
                retryAt: retryAtOf(json),
              },
            )
          }
        }
      } catch (e) {
        if (e instanceof AvowApiError) throw e
        // Stopped by its caller, so it isn't sent again.
        if (signal?.aborted) throw signal.reason
        last = `Avow's API didn't answer: ${describe(e)}`
        lastStatus = 0
        lastReason = null
      }
      if (now() >= giveUpAt) {
        throw new AvowApiError(`No definite answer from Avow. ${last}`, {
          status: lastStatus,
          reason: lastReason,
          requestId,
          definite: false,
        })
      }
      config.onResend?.({
        requestId,
        status: lastStatus,
        reason: lastReason,
        message: last,
        waitMs: wait,
      })
      await sleep(wait)
      if (signal?.aborted) throw signal.reason
      wait = Math.min(wait * 2, MAX_WAIT)
    }
  }
}

/** Keeps a parsed answer's value as `pick` shapes it, or its refusal as it is. */
const shaped = <T, U>(parsed: Parsed<T>, pick: (value: T) => U): Parsed<U> =>
  parsed.ok ? { ok: true, value: pick(parsed.value) } : parsed

/**
 * Avow's hosted API as an `AvowApi`, for an agent whose mandate names `domain`. Each call is one
 * operation sent through `avowRequests`, so a lost answer never turns into a second approval, a
 * second co-signature or a second record. It serves the reserve check, the relay and Avow's records
 * of cancellations and job starts. Each record's answer carries Avow's timestamp, which has to name
 * the digest of the request the agent signed and the time the answer gives. A commitment already
 * cancelled answers with the first cancellation, whose timestamp names the request that carried it,
 * so `cancel` gives the first cancellation's time to every later call too.
 */
export function httpAvowApi(config: HttpAvowApiConfig): AvowApi & { records: AvowRecords } {
  const send = avowRequests(config)
  const { domain } = config
  const expected = { chainId: domain.chainId, lock: domain.verifyingContract }

  return {
    records: {
      cancel: ({ commitmentId }) =>
        send({
          domain,
          path: API_PATHS.cancellations(commitmentId),
          body: {},
          read: (json, { digest, audience }) =>
            shaped(
              parseCancellationAnswer(json, {
                ...expected,
                audience,
                commitmentId,
                requestHash: digest,
              }),
              (a) => ({ cancelledAt: a.cancelledAt }),
            ),
        }),
      requestStart: ({ commitmentId }) =>
        send({
          domain,
          path: API_PATHS.startRequests(commitmentId),
          body: {},
          read: (json, { digest }) =>
            shaped(parseStartRequestAnswer(json, { ...expected, requestHash: digest }), (a) => ({
              startRequestHash: a.startRequestHash,
              requestedAt: a.requestedAt,
            })),
        }),
      recordStart: ({ commitmentId, receipt }) =>
        send({
          domain,
          path: API_PATHS.startReceipts(commitmentId),
          body: { receipt },
          read: parseStartReceiptAnswer,
        }),
    },
    approveReserve: (body) =>
      send({
        domain,
        path: API_PATHS.reserveApprovals,
        body,
        read: (json) => parseReserveApproval(json, expected),
      }),
    sponsor: (transaction) =>
      send({
        domain,
        path: API_PATHS.sponsorships,
        body: { transaction },
        read: (json) => {
          const parsed = parseSponsorship(json)
          return parsed.ok ? { ok: true, value: parsed.value.transaction } : parsed
        },
      }),
  }
}

/**
 * Avow's hosted API as the records the business account's root key writes to, for the business
 * whose lock `domain` names. Each call is one operation sent through `avowRequests`, signed with
 * `key`, which `rootRequestKey` makes from the root key. A contest statement's answer has to name
 * the hash of the statement sent.
 */
export function httpBusinessRecords(config: HttpAvowApiConfig): BusinessRecords {
  const send = avowRequests(config)
  const { domain } = config
  return {
    postContestStatement: (request) =>
      send({
        domain,
        path: API_PATHS.contestStatements(request.statement.commitmentId),
        body: request,
        read: (json) =>
          parseContestStatementAnswer(json, {
            statementHash: contestStatementHash(request.statement),
          }),
      }),
  }
}

/**
 * Enrolls an agent with Avow once its key is on the chain with the mandate's hash. The agent signs
 * the request with that key, under the mandate's chain and lock, and gets back what Avow recorded.
 */
export function enrollAgent(
  config: AvowRequestConfig,
  enrollment: EnrollmentRequest,
): Promise<Enrollment> {
  return avowRequests(config)({
    domain: { chainId: enrollment.mandate.chainId, verifyingContract: enrollment.mandate.lock },
    path: API_PATHS.enrollments,
    body: enrollment,
    read: parseEnrollment,
  })
}

/**
 * Asks Avow for a fresh authorization for a commitment's reserve, signed with the supplier's
 * signing key under the buyer's lock. Avow answers with its authorization, the approval the reserve
 * was funded under and the buyer's mandate, which the supplier's verifier checks before it accepts,
 * or with the reason it signed none, such as a reserve not funded yet.
 */
export function requestSupplierAuthorization(
  config: AvowRequestConfig,
  commitment: { chainId: number; lock: Address; commitmentId: Hex },
): Promise<SupplierAuthorizationAnswer> {
  const expected = { chainId: commitment.chainId, lock: commitment.lock }
  return avowRequests(config)({
    domain: { chainId: commitment.chainId, verifyingContract: commitment.lock },
    path: API_PATHS.supplierAuthorizations(commitment.commitmentId),
    body: {},
    read: (json) => parseSupplierAuthorizationAnswer(json, expected),
  })
}

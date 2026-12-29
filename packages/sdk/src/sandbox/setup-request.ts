import {
  type ApprovalRequest,
  approvalTermsHash,
  describeReason,
  MANDATE_VERSIONS_READ,
  NO_SETUP_CEILINGS,
  NO_SETUP_CHOICES,
  neverAsksProblem,
  pairingCode,
  parseApprovalRequest,
  parseSetupCeilings,
  parseSetupChoices,
  type ReasonCode,
  SANDBOX_PATHS,
  type SandboxDeployment,
  SETUP_BOOKING_REFRESH_HEADER,
  SETUP_BOOKING_REFRESH_READ,
  SETUP_CANCELLATION_HEADER,
  SETUP_JOIN_HEADER,
  SETUP_JOIN_READ,
  SETUP_MOVE_READ,
  type SellerMandateTerms,
  type SetupAlternative,
  type SetupAsked,
  type SetupBooking,
  type SetupBookingAnswer,
  type SetupBookingRefresh,
  type SetupBudget,
  type SetupBusinessField,
  type SetupBuyer,
  type SetupCeilings,
  type SetupChoices,
  type SetupDraftBusiness,
  type SetupProblem,
  type SetupRequest,
  type SetupTerms,
  setupAskJson,
  setupBookingAnswerJson,
  setupBookingRefreshesFit,
  setupBusinessMissing,
  setupCeilingProblem,
  setupCountryProblem,
  setupHash,
  setupOfferedBudgetProblem,
  setupOptionFor,
  setupOptionsOf,
  setupSigningKeyDigest,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { AvowApiError, avowRequests, newReadCursor, type ReadCursor } from '../http.js'
import { platformStore } from './agent.js'
import {
  approvalLink,
  type ConnectEvent,
  openRequestKey,
  pause,
  pickUpAuthority,
  SANDBOX_CONSOLE_URL,
  waitToBeBound,
} from './connect.js'
import { loadSandboxDeployment, processFetch } from './deployment.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import { setupNameWords, shownSetupName } from './setup-words.js'
import {
  type AgentItem,
  loadAgentItem,
  readJson,
  type SandboxStore,
  whileSending,
  write,
} from './store.js'
import { momentWords } from './time-words.js'
import { pauseUnlessTold } from './told.js'
import { type WantWithdrawal, withdrawnWords, withWords } from './want-options.js'
import { wantReading } from './want-reading.js'

/**
 * Setting a business up from the agent's side. The agent makes its own key, drafts the business,
 * proposes the authority its task needs with a reason for each limit, and asks Avow for one setup.
 * Avow answers with a request the agent's person opens from one link, where they create the
 * business's passkey, review the card, adjust what they want and approve. Nothing is granted until
 * their root key signs, and what lands is what they approved. Once the setup is active the agent
 * picks up its authority the way any connected agent does.
 *
 * A person whose business has Avow already signs in to it from the page. Where the setup proposed a
 * booking they can allow it for that business, once, and the agent joins it: the setup turns active
 * naming that business, and the agent picks up its authority and books as it does for a new one.
 * Otherwise they add the agent from their console. Avow then moves
 * the setup to a request from the same key that names no business, as `connect` asks without one,
 * and the agent waits for that business's administrator to approve it, so nothing makes a second
 * business.
 *
 * The agent's key, and the signing key of an agent that sells, stay in the store, which in Node is
 * the working directory's `.avow`. Nothing here prints them, returns them or sends them anywhere.
 */

/**
 * The console link that opens a setup on its page. It names the request and grants nothing: the
 * person still creates the business's passkey and signs what the page shows, and the request lapses
 * within half an hour. A service that runs against another console names that console.
 */
export const setupLink = (requestId: string, consoleUrl: string = SANDBOX_CONSOLE_URL): string =>
  `${new URL(consoleUrl).origin}/${setupHash(requestId)}`

/**
 * What an agent proposes. The SDK makes the seller's signing key, so the terms leave it out. Avow
 * takes a setup only with a buyer's mandate for now, so a proposal always carries one, with a
 * seller's beside it when the agent sells.
 */
export interface SetupProposal {
  /**
   * The business's name and country as the person gave them. Leave out either one they didn't give,
   * and never fill it in: the person then chooses the name on the setup page. The page offers one
   * where the setup carries a booking, and it always reads the country from the browser.
   * A deployment whose setup choices don't say `businessOptional` needs both, and so does a
   * proposal with a seller's mandate, or `setUpAvow` throws `SetupBusinessNeeded`.
   */
  business: SetupDraftBusiness
  /** The name the person sees for the agent, held to `AGENT_LABEL_RULE`. */
  label: string
  buyer: SetupBuyer
  seller: Omit<SellerMandateTerms, 'signingKey'> | null
  /** One line in the agent's own words for each limit it proposes. */
  reasons: SetupTerms['reasons']
  /**
   * The one booking the setup approves, with its commitment id, salt and exact terms fixed, or
   * absent for ongoing authority alone. The page then lands a buyer's mandate held to that booking
   * and signs its `HumanApproval` too, and the agent funds it once the setup is active.
   */
  booking?: SetupBooking
  /**
   * What the person asked for, as `want` read it, when the setup is proposed for a want. The setup
   * page opens with it, and the approval binds it through the proposal's hash.
   */
  asked?: SetupAsked
  /**
   * A budget the person may choose on the page instead of allowing the booking once, beside a
   * booking only, as `wantBudget` builds it. The agent offers it and never picks.
   */
  budget?: SetupBudget
  /**
   * The other bookings the person may pick on the page instead of `booking`, each another
   * seller's, with the mandate allowing it once and its reasons, as `want` builds them when several
   * sellers fit. Absent when the setup offers one booking.
   */
  alternatives?: SetupAlternative[]
}

/**
 * What became of the link the folder's person was given before, when the agent picks a setup up
 * again: `none` when it gave none, `unchanged` when the same request still waits on it, and
 * `replaced` when Avow now holds the setup under a new request, so only the new link approves.
 * Avow takes a new request only once the earlier one ended, whether it expired, was cancelled or
 * failed, so `replaced` says the earlier link no longer works and never says why.
 */
export type EarlierLink = 'none' | 'unchanged' | 'replaced'

/** When a setup's link stops waiting, told against the link its person was given before. */
export function setupLinkWaitsSentence(
  earlier: EarlierLink,
  expiresAt: bigint,
  offsetMinutes?: number,
): string {
  const isoTime = (seconds: bigint) => momentWords(seconds, offsetMinutes)
  switch (earlier) {
    case 'replaced':
      return `This setup's earlier link no longer works. Use this one, which waits until ${isoTime(expiresAt)}.`
    case 'unchanged':
      return `Your earlier link still works. It waits until ${isoTime(expiresAt)}.`
    case 'none':
      return `It waits until ${isoTime(expiresAt)}.`
  }
}

/** What happens while a setup waits, and once it's approved, as the agent picks up its authority. */
export type SetupEvent =
  | {
      type: 'asked'
      requestId: string
      agentKey: Address
      pairingCode: string
      /**
       * The name drafted, or the one the setup page offers where the setup carries a booking. Null
       * where nobody drafted one for a setup with no booking, whose person chooses it on the page.
       */
      businessName: string | null
      label: string
      link: string
      expiresAt: bigint
      earlierLink: EarlierLink
      /**
       * Whether the agent can get a fresh quote for the setup's booking while it waits: Avow says
       * where the booking stands for refreshing, and the mandate covers every refresh, as
       * `setupBookingRefreshes` reads it. Only then is a refresh promised or asked for.
       */
      bookingRefreshes: boolean
      /**
       * The budget the setup offers beside its booking, as Avow took it, or null when it offers
       * none, so what an agent tells its person matches what the page shows.
       */
      budget: SetupBudget | null
    }
  | { type: 'waiting'; expiresAt: bigint }
  /**
   * The setup page asked for a fresh quote, and Avow took the booking the seller's new quote fixes,
   * at the same price, in place of the old one, at this revision. Only its times moved, and the
   * setup's own deadline didn't.
   */
  | { type: 'booking_refreshed'; revision: number; booking: SetupBooking }
  /** The account's root key approved, and Avow is carrying the setup out. */
  | { type: 'executing' }
  /**
   * The setup landed. `joined` says its person allowed the booking for a business they already had,
   * so the agent joined that one and nothing was set up.
   */
  | { type: 'active'; businessId: string; joined: boolean }
  /**
   * The person signed in to a business they already have from the setup page, so the agent asks
   * for authority from whichever business approves its key, with the link that opens its request.
   */
  | {
      type: 'moved'
      requestId: string
      link: string
      pairingCode: string
      /** What came of withdrawing each firm quote the setup carried, none when it carried none. */
      withdrawn: WantWithdrawal[]
    }
  | Extract<ConnectEvent, { type: 'bound' | 'approved' | 'enrolled' | 'supplier' }>

export interface SetUpOptions {
  /** What to ask for. Leave it out to resume the setup this folder started. */
  proposal?: SetupProposal
  /**
   * The deployment's setup choices, when the caller read them already, as a want does before it
   * asks any seller. Left out, they're read here.
   */
  choices?: SetupChoices
  store?: SandboxStore
  screenUrl?: string
  /** The console the link opens, testnet's by default. */
  consoleUrl?: string
  fetch?: typeof fetch
  onEvent?: (event: SetupEvent) => void
  /** Milliseconds between reads while the setup waits, five seconds by default. */
  pollEvery?: number
  /** Stops waiting. The setup stays with Avow until it lapses, and calling again resumes it. */
  signal?: AbortSignal
  /**
   * True when `want` proposed the setup for a want, which the folder keeps so a cancel can say to
   * run want again. A resume keeps what the folder held.
   */
  forWant?: boolean
  /**
   * Refreshes the booking of a setup that waits, when its page asked for a fresh quote. Called with
   * each read of a waiting setup and a way to send a refresh, it answers the setup as Avow holds it
   * once it sent one, or null when it sent nothing. Left out, a setup's booking is never refreshed.
   */
  refreshBooking?: SetupBookingRefresher
  /**
   * Hears whether Avow may hold the proposal: true just before it's sent, and false once Avow
   * definitely refused it. Never called, nothing was sent. When a call fails and true was the last
   * word, Avow may hold the setup, so nothing it carries should be taken back.
   */
  onMayHold?: (may: boolean) => void
  /**
   * Withdraws the firm quotes the setup carried and says what came of each. Called once the setup
   * is read to have ended or moved to a business its person already has, when it can never land.
   * Left out, the quotes are left to lapse.
   */
  withdrawQuotes?: (over: SetupRequest) => Promise<WantWithdrawal[]>
  /**
   * Hears the request Avow holds the proposal under, once the folder keeps its id and before any
   * event, so what a caller keeps beside the setup can name it. A failure never ends the setup.
   */
  onHeld?: (request: SetupRequest) => Promise<void>
  /**
   * Asked when Avow holds another setup from this agent for the same business and name: whether it
   * asks for what this proposal does. When it does, it's carried on in the proposal's place, with
   * its own link. Left out, it never does, and `SetupStillOpen` says it's open.
   */
  isSameAsk?: (open: SetupRequest) => Promise<boolean>
  /** The person's offset from UTC, in minutes, for the times an error says. UTC when left out. */
  offsetMinutes?: number
}

/** What a setup's person asked for, read as `wantReading` does, to stand inside a sentence. */
const askedReading = ({ words, ...asked }: SetupAsked, offsetMinutes?: number): string =>
  wantReading({
    ...asked,
    ...(words === undefined ? {} : { words }),
    ...(offsetMinutes === undefined ? {} : { offsetMinutes }),
  }).replace(/\.$/, '')

/**
 * Another setup from this agent is still open with Avow, so the one proposed wasn't sent. It says
 * where the open one stands, with its link, and ends nothing: only `cancelSetup` does.
 */
export class SetupStillOpen extends Error {
  /** Whether the open setup still waits for its person, so it can be cancelled. */
  readonly waits: boolean

  constructor(open: SetupStanding, offsetMinutes?: number) {
    const { request, link, pairingCode } = open
    const waits = request.status.state === 'waiting'
    const { asked, booking } = request.terms
    // What it was for comes first, since whoever gave up on it may remember only the ask.
    const setup = asked
      ? `Your person's earlier ask, for ${askedReading(asked, offsetMinutes)},`
      : `An earlier setup from this agent, for ${booking ? 'one booking' : 'a budget'},`
    // Once it's approved, the name in force is the one the person signed, which may not be the page's.
    const { legalName } = request.terms.business
    const business = setupNameWords(waits ? shownSetupName(request) : (legalName ?? null))
    super(
      waits
        ? `${setup} is still open, setting up ${business}, so nothing was sent for this one. To approve that one, your person opens ${link} and checks it shows pairing code ${pairingCode}. The link grants nothing by itself. It ends at ${momentWords(request.expiresAt, offsetMinutes)} if nobody approves it.`
        : `${setup} is approved, and Avow is setting up ${business} for it, so nothing was sent for this one.`,
    )
    this.name = 'SetupStillOpen'
    this.waits = waits
  }
}

/**
 * What refreshes a waiting setup's booking: given the setup as Avow last served it and a way to
 * send Avow a refresh, it answers the setup Avow then holds, or null when it sent nothing. A
 * refresher that fails leaves the setup waiting as it was.
 */
export type SetupBookingRefresher = (
  request: SetupRequest,
  send: (refresh: SetupBookingRefresh) => Promise<SetupRequest>,
) => Promise<SetupRequest | null>

/** The folder's setup: its keys, kept before anything is sent, and the request once Avow holds it. */
interface SetupItem {
  agentKey: Hex
  signingKey?: Hex
  requestId: string | null
  label: string
  /** Present when `want` proposed the setup. */
  forWant?: true
  /** When Avow took the setup `requestId` names, so an answer to an older one never replaces it. */
  requestedAt?: bigint
}

const KEY = /^0x[0-9a-fA-F]{64}$/

/**
 * The key the folder's setup asked with, which signs its firm quote asks and their withdrawals
 * until the setup is active, or null when the folder holds no setup. It never leaves the folder.
 */
export async function setupAskingKey(store: SandboxStore): Promise<Hex | null> {
  return (await loadSetupItem(store))?.agentKey ?? null
}

async function loadSetupItem(store: SandboxStore): Promise<SetupItem | null> {
  const text = await store.read('setup')
  if (text === null) return null
  const json = readJson(text, 'setup')
  if (typeof json.agentKey !== 'string' || !KEY.test(json.agentKey)) return null
  if (typeof json.label !== 'string') return null
  const requestId =
    typeof json.requestId === 'string' && /^[0-9a-f]{32}$/.test(json.requestId)
      ? json.requestId
      : null
  return {
    agentKey: json.agentKey as Hex,
    ...(typeof json.signingKey === 'string' && KEY.test(json.signingKey)
      ? { signingKey: json.signingKey as Hex }
      : {}),
    requestId,
    label: json.label,
    ...(json.forWant === true ? { forWant: true as const } : {}),
    ...(typeof json.requestedAt === 'string' && /^[0-9]+$/.test(json.requestedAt)
      ? { requestedAt: BigInt(json.requestedAt) }
      : {}),
  }
}

/**
 * The setup this folder started, as much as can be said without its keys: the request id, the name
 * it asked under, whether it sells and whether `want` proposed it. Null when it started none.
 */
export async function savedSetup(
  store: SandboxStore,
): Promise<{ requestId: string | null; label: string; sell: boolean; forWant: boolean } | null> {
  const item = await loadSetupItem(store)
  return item
    ? {
        requestId: item.requestId,
        label: item.label,
        sell: item.signingKey !== undefined,
        forWant: item.forWant === true,
      }
    : null
}

/** Where a setup stands, with the link its person opens next and its pairing code, as the SDK reads it from Avow. */
export interface SetupStanding {
  request: SetupRequest
  link: string
  pairingCode: string
}

/** Reads a setup request from Avow's answer, refusing any other kind or another agent's. */
const readSetup = (agentKey: Address) => (json: unknown) => {
  const read = parseApprovalRequest(json)
  if (!read.ok) return read
  const r = read.value
  return r.kind === 'setup' && isAddressEqual(r.agentKey, agentKey)
    ? { ok: true as const, value: r as SetupRequest }
    : { ok: false as const, reason: 'message.invalid' as const }
}

const readBookingAnswer = (json: unknown) => {
  const read = setupBookingAnswerJson.safeParse(json)
  return read.success
    ? { ok: true as const, value: read.data as SetupBookingAnswer }
    : { ok: false as const, reason: 'message.invalid' as const }
}

function setupClient(deployment: SandboxDeployment, keyHex: Hex, send: typeof fetch) {
  const key = openRequestKey(keyHex)
  // It reads why a setup was cancelled, where its booking stands for refreshing and whether it
  // joined a business its person has, so it asks Avow to say each.
  const ask = avowRequests({
    baseUrl: deployment.apiUrl,
    key,
    retryFor: 60n,
    fetch: send,
    headers: {
      [SETUP_CANCELLATION_HEADER]: SETUP_MOVE_READ,
      [SETUP_BOOKING_REFRESH_HEADER]: SETUP_BOOKING_REFRESH_READ,
      [SETUP_JOIN_HEADER]: SETUP_JOIN_READ,
    },
  })
  const domain = { chainId: deployment.chainId, verifyingContract: deployment.factory }
  const read = readSetup(key.address)
  return {
    agentKey: key.address,
    start: (body: object) => ask({ domain, path: SANDBOX_PATHS.setupRequests, body, read }),
    /** Reads the setup. With a cursor, Avow holds the read until the setup changes. */
    read: (id: string, cursor?: ReadCursor, signal?: AbortSignal) =>
      ask({
        domain,
        path: SANDBOX_PATHS.setupRequest(id),
        body: {},
        read,
        ...(cursor ? { cursor } : {}),
        ...(signal ? { signal } : {}),
      }),
    cancel: (id: string) => ask({ domain, path: SANDBOX_PATHS.setupCancel(id), body: {}, read }),
    refresh: (id: string, body: SetupBookingRefresh) =>
      ask({ domain, path: SANDBOX_PATHS.setupBookingRefresh(id), body, read }),
    booking: (id: string) =>
      ask({ domain, path: SANDBOX_PATHS.setupBooking(id), body: {}, read: readBookingAnswer }),
  }
}

/** The ask Avow takes, with the seller's signing key in its terms and its proof beside them. */
async function askOf(
  proposal: SetupProposal,
  keys: { agentKey: Address; signingHex: Hex | undefined },
  deployment: SandboxDeployment,
  /** The mandate versions this agent reads, where Avow asks agents to say so. */
  reads: readonly string[] | undefined,
) {
  const signer = keys.signingHex ? privateKeyToAccount(keys.signingHex) : null
  const seller =
    proposal.seller && signer
      ? { ...proposal.seller, signingKey: signer.address.toLowerCase() as Address }
      : null
  const proof = signer
    ? await signer.sign({
        hash: setupSigningKeyDigest(
          { agentKey: keys.agentKey, signingKey: signer.address },
          { chainId: deployment.chainId, verifyingContract: deployment.factory },
        ),
      })
    : null
  return {
    terms: {
      business: proposal.business,
      label: proposal.label,
      chainId: deployment.chainId,
      buyer: proposal.buyer,
      seller,
      reasons: proposal.reasons,
      ...(reads ? { readsMandateVersions: [...reads] } : {}),
      ...(proposal.booking ? { booking: proposal.booking } : {}),
      ...(proposal.asked ? { asked: proposal.asked } : {}),
      ...(proposal.budget ? { budget: proposal.budget } : {}),
      ...(proposal.alternatives ? { alternatives: proposal.alternatives } : {}),
    },
    reason: 'new_business',
    signingKeyProof: proof,
  }
}

/**
 * The most a setup may propose or approve on the deployment, as Avow publishes them, or
 * `NO_SETUP_CEILINGS` when it publishes none, as a deployment from before ceilings does, or the
 * answer can't be read. Reading them is a courtesy to the agent, so a proposal over them stops
 * here with the ceiling named. Avow checks the ceilings again when it takes the setup, and its
 * refusal names the same ceiling, so a missing answer here costs only the early refusal.
 */
export async function readSetupCeilings(
  deployment: Pick<SandboxDeployment, 'apiUrl'>,
  send: typeof fetch = processFetch,
): Promise<SetupCeilings> {
  try {
    const response = await send(`${deployment.apiUrl}${SANDBOX_PATHS.setupCeilings}`, {
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return NO_SETUP_CEILINGS
    const read = parseSetupCeilings(await response.json())
    return read.ok ? read.value : NO_SETUP_CEILINGS
  } catch {
    return NO_SETUP_CEILINGS
  }
}

/** The waits between tries at reading the setup choices, in milliseconds. */
const CHOICES_RETRY_WAITS = [250, 1000]

/**
 * What the deployment says it takes in a setup, or null when it couldn't be read. A deployment that
 * serves no such answer, as one from before budgets does, takes none, which is `NO_SETUP_CHOICES`.
 * A server error, a limit on reads or no answer says nothing of what Avow takes, so it's tried again
 * and then answered as unread, for the caller to say so.
 */
async function tryReadSetupChoices(
  deployment: Pick<SandboxDeployment, 'apiUrl'>,
  send: typeof fetch,
): Promise<SetupChoices | null> {
  for (let tries = 0; ; tries++) {
    try {
      const response = await send(`${deployment.apiUrl}${SANDBOX_PATHS.setupChoices}`, {
        signal: AbortSignal.timeout(5_000),
      })
      if (response.ok) return parseSetupChoices(await response.json())
      const passing = response.status >= 500 || response.status === 429 || response.status === 408
      if (!passing) return NO_SETUP_CHOICES
    } catch {
      // No answer, or one cut short, which another try may get whole.
    }
    const wait = CHOICES_RETRY_WAITS[tries]
    if (wait === undefined) return null
    await pause(wait)
  }
}

/**
 * Which choices a setup's booking may offer on the deployment, as Avow publishes them, or
 * `NO_SETUP_CHOICES` when it publishes none, as a deployment from before budgets does, or the
 * answer can't be read. Only a deployment that says it takes a budget is offered one, so an SDK
 * never sends a setup that Avow would refuse for carrying one.
 */
export async function readSetupChoices(
  deployment: Pick<SandboxDeployment, 'apiUrl'>,
  send: typeof fetch = processFetch,
): Promise<SetupChoices> {
  return (await tryReadSetupChoices(deployment, send)) ?? NO_SETUP_CHOICES
}

/**
 * The setup choices of the deployment `screenUrl` names, or null when they couldn't be read. A want
 * reads them here once, before it asks any seller, and hands the answer to every step after.
 */
export async function sandboxSetupChoices(
  o: { screenUrl?: string; fetch?: typeof fetch } = {},
): Promise<SetupChoices | null> {
  const send = o.fetch ?? processFetch
  const deployment = await loadSandboxDeployment(o.screenUrl ?? SANDBOX_SCREEN_URL, send)
  return tryReadSetupChoices(deployment, send)
}

/**
 * The proposal to send, with its budget only where the deployment takes one and the budget still
 * stands against the ceilings read just now. Otherwise the budget is dropped and the booking goes
 * as Allow once alone, so a budget never costs the person the booking.
 */
function withBudgetIfTaken(
  proposal: SetupProposal,
  c: {
    choices: SetupChoices
    now: bigint
    ceilings: SetupCeilings
  },
): SetupProposal {
  const { budget, booking, ...rest } = proposal
  if (!budget) return proposal
  // A budget stands beside every booking the person may pick, as Avow checks it.
  const bookings =
    booking === undefined ? [] : [booking, ...(proposal.alternatives ?? []).map((a) => a.booking)]
  const taken =
    booking !== undefined &&
    c.choices.budget &&
    bookings.every((b) => setupOfferedBudgetProblem(budget, b, c) === null)
  if (taken) return proposal
  return booking === undefined ? rest : { ...rest, booking }
}

/** What each field of a business draft is called when the person is asked for it. */
const BUSINESS_FIELD_WORDS: Record<SetupBusinessField, string> = {
  legalName: 'name',
  country: 'country',
}

/**
 * A proposal that needs a business name or country its person hasn't given, refused before any key
 * is made or anything is sent. `missing` names what to ask the person for.
 */
export class SetupBusinessNeeded extends Error {
  constructor(
    readonly missing: readonly SetupBusinessField[],
    why: 'deployment' | 'sells',
  ) {
    const asked = missing.map((f) => BUSINESS_FIELD_WORDS[f]).join(' and its ')
    super(
      `${
        why === 'sells'
          ? "A setup that sells needs the business's name and country"
          : 'This Avow deployment sets a business up only with its name and country'
      }, so nothing was sent. Ask your person for the business's ${asked}, and never make ${missing.length === 1 ? 'it' : 'either'} up.`,
    )
    this.name = 'SetupBusinessNeeded'
  }
}

/**
 * A proposal with no business name or country, stopped before any key is made or anything is sent,
 * since the SDK couldn't read whether this deployment takes one. Nothing says the person has to
 * give them, so the agent tries again and never asks.
 */
export class SetupChoicesUnread extends Error {
  constructor() {
    super(
      "This agent couldn't read which setups Avow takes, after trying again, so nothing was sent. Try again in a minute.",
    )
    this.name = 'SetupChoicesUnread'
  }
}

/**
 * What a proposal still needs from its person about the business, or null when it can go as it is,
 * given the deployment's setup `choices` or null when they couldn't be read. A name or country left
 * out goes only to a deployment that says it takes one, and never beside a seller's mandate. One
 * that says nothing needs both, since a deployment from before they could be left out refuses the
 * whole setup. Choices that couldn't be read say neither, so it throws `SetupChoicesUnread`.
 */
export function setupBusinessNeeded(
  proposal: Pick<SetupProposal, 'business' | 'seller'>,
  choices: SetupChoices | null,
): SetupBusinessNeeded | null {
  const missing = setupBusinessMissing(proposal.business)
  if (missing.length === 0) return null
  if (proposal.seller !== null) return new SetupBusinessNeeded(missing, 'sells')
  if (choices === null) throw new SetupChoicesUnread()
  return choices.businessOptional ? null : new SetupBusinessNeeded(missing, 'deployment')
}

/** Why a deployment takes no price to ask above, or null when it does or its choices are unread. */
export const askPriceUnavailable = (choices: SetupChoices | null): SetupProblem | null =>
  choices?.askAbovePrice === false
    ? {
        code: 'approval_request.kind_unavailable',
        detail: 'This Avow deployment takes no price to ask above yet, as its setup choices say',
      }
    : null

/**
 * Why a price a proposal asks above can't be sent, or null when it can: the deployment
 * says it doesn't take one, or beside the limits named it could never ask. Choices that couldn't be
 * read say neither, so Avow decides then.
 */
export function askPriceProblem(
  b: Pick<SetupBuyer, 'approvalAbovePrice' | 'priceLimit' | 'pricePeriodLimit'> | null,
  choices: SetupChoices | null,
): SetupProblem | null {
  if (b?.approvalAbovePrice === undefined) return null
  const unavailable = askPriceUnavailable(choices)
  if (unavailable) return unavailable
  const never = neverAsksProblem(b)
  return never === null ? null : { code: 'setup.terms_invalid', detail: never }
}

/** A proposal the SDK refused before sending, since Avow would refuse it for the same reason. */
export class SetupProposalRefused extends Error {
  readonly reason: SetupProblem['code']
  constructor(problem: SetupProblem) {
    const next =
      problem.code === 'setup.over_ceiling'
        ? " Propose a limit within it, from what your person or the task needs. Once the business exists, its administrator can change the agent's limits from the console."
        : ''
    super(`Avow would refuse this setup, so it wasn't sent. ${problem.detail}.${next}`)
    this.name = 'SetupProposalRefused'
    this.reason = problem.code
  }
}

/**
 * Whether the person moved the setup to a business they already have, so the agent's key asks for
 * authority there instead and nothing is set up.
 */
export const setupMoved = (request: ApprovalRequest): boolean =>
  request.status.state === 'cancelled' && request.status.reason === 'setup.moved_to_connect'

/** What a landed setup did, for the line that says the agent is picking up its authority. */
export const setupLandedSentence = (e: { businessId: string; joined: boolean }): string =>
  e.joined
    ? `Your person allowed the booking for a business they already have, so this agent joined ${e.businessId} for that one booking.`
    : `Set up ${e.businessId}.`

/**
 * Why a setup failed once it was approved. It can have been for a new business or for one its
 * person already has, which a failed setup doesn't say, so the words fit both. Avow ends one with
 * `setup.proof_reverted` or `setup.join_lapsed` only once the chain shows the agent's key isn't on
 * the account, and after any other reason the key may still be there.
 */
function failedSentence(reason: ReasonCode): string {
  const ended = "The setup didn't finish, so nothing was set up and this agent holds no authority."
  switch (reason) {
    case 'setup.proof_reverted':
      return `${ended} ${describeReason(reason)}.`
    case 'setup.join_lapsed':
      return `${ended} ${describeReason(reason)}. Start it again for a new link.`
    default:
      return `${ended} Its key may still have landed on the account it named, where Avow approves nothing. ${describeReason(reason)}.`
  }
}

/**
 * Why a setup that ended without being carried out ended, in words the agent passes on, or null
 * while it can still lead to authority, which a moved setup still can.
 */
export function setupEndedSentence(request: ApprovalRequest): string | null {
  if (setupMoved(request)) return null
  const s = request.status
  switch (s.state) {
    case 'expired':
      return 'The setup lapsed before anyone approved it, so nothing was set up. Start it again for a new link.'
    case 'cancelled':
      return s.reason === 'setup.cancelled_by_person'
        ? "Your person cancelled the setup from its page before it finished, which the page offers when the limits Avow had taken weren't the ones they last approved, so nothing was set up. Start it again to ask afresh."
        : 'The setup was cancelled, so nothing was set up. Start it again to ask afresh.'
    case 'stale':
      return "This agent's key took on authority some other way since it asked, so the setup can never apply."
    case 'failed':
      return failedSentence(s.reason)
    case 'declined':
      return 'The setup was declined, so nothing was set up.'
    default:
      return null
  }
}

/**
 * The reason code a setup that ended names: why Avow failed it, or that its person cancelled it
 * from its page. Null for a setup that lapsed, was declined or was taken back with no reason, and
 * for one that can still lead to authority.
 */
export function setupEndedCode(request: ApprovalRequest): ReasonCode | null {
  if (setupMoved(request)) return null
  const s = request.status
  if (s.state === 'failed') return s.reason
  return s.state === 'cancelled' ? (s.reason ?? null) : null
}

/**
 * A setup with the link its person opens next: the setup's own page, or once they moved it to a
 * business they already have, the agent's request in that business's console.
 */
const standing = (request: SetupRequest, consoleUrl: string | undefined): SetupStanding => ({
  request,
  link: setupMoved(request)
    ? approvalLink(request.agentKey, consoleUrl)
    : setupLink(request.id, consoleUrl),
  pairingCode: pairingCode(request.agentKey),
})

/**
 * The agent key the folder's next setup asks with, made and kept now when the folder holds none,
 * so the agent can sign with it before it proposes the setup, as a firm quote ask is. It's the key
 * `setUpAvow` then reuses: the folder's kept key, unless the setup it last asked for failed once
 * approved, when its key may sit on an account with no business and a fresh one is made in its
 * place. Nothing is sent but the read of that setup.
 */
export async function prepareSetupKey(
  store: SandboxStore,
  deployment: SandboxDeployment,
  send: typeof fetch,
): Promise<Hex> {
  if (await loadAgentItem(store)) {
    throw new Error('This folder already has an agent. Set up a new agent from a fresh folder.')
  }
  const held = await loadSetupItem(store)
  if (held && !(await failedOnceApproved(held, deployment, send))) return held.agentKey
  return whileSending(store, async () => {
    // Another process may have made the folder's next key since, and there's one for both.
    const now = await loadSetupItem(store)
    if (now && !sameSetup(now, held)) return now.agentKey
    const item: SetupItem = { agentKey: generatePrivateKey(), requestId: null, label: '' }
    await write(store, 'setup', item satisfies SetupItem)
    return item.agentKey
  })
}

/** Whether the folder still keeps the setup read before, by its key and the request it names. */
const sameSetup = (now: SetupItem, before: SetupItem | null): boolean =>
  now.agentKey === before?.agentKey && now.requestId === before.requestId

/**
 * Keeps the request Avow answered with, under the folder's lock. The folder is read again first: a
 * request another process kept since `sentAfter` stands when Avow took it no earlier than this one,
 * and so does another key, so an answer that comes late never replaces a newer setup.
 */
const keepRequest = (
  store: SandboxStore,
  item: SetupItem,
  sentAfter: string | null,
  request: SetupRequest,
): Promise<void> =>
  whileSending(store, async () => {
    const now = await loadSetupItem(store)
    if (now && now.agentKey !== item.agentKey) return
    const newer =
      now !== null &&
      now.requestId !== null &&
      now.requestId !== sentAfter &&
      now.requestId !== request.id &&
      (now.requestedAt === undefined || now.requestedAt >= request.requestedAt)
    if (newer) return
    const { requestId, requestedAt } = { requestId: request.id, requestedAt: request.requestedAt }
    await write(store, 'setup', { ...item, requestId, requestedAt } satisfies SetupItem)
  })

/** Whether the setup the folder last asked for failed once approved. */
const failedOnceApproved = async (
  held: SetupItem,
  deployment: SandboxDeployment,
  send: typeof fetch,
): Promise<boolean> =>
  held.requestId !== null &&
  (await setupClient(deployment, held.agentKey, send).read(held.requestId)).status.state ===
    'failed'

/**
 * Starts or resumes a setup, and waits until it's approved and carried out, then picks up the
 * agent's authority and gives back the agent item every SDK and MCP call reads.
 *
 * With a proposal it asks Avow, with a key it makes and keeps first, or the folder's key when the
 * folder started a setup before that didn't fail. A setup that failed after its approval may have
 * put its key on an account Avow made no business for, so the next one makes fresh keys. It checks
 * the request Avow answers with is the one it asked for, by this key and with these terms. Asking
 * the same again while it waits answers the same request, and Avow refuses a different ask while
 * one waits, so a person never approves a proposal the agent has since changed. That one is read back
 * then: `isSameAsk` may carry it on, and otherwise `SetupStillOpen` says where it stands. It's never
 * cancelled here. Without a proposal it resumes the setup the folder started. It refuses when the
 * folder already holds an agent. A setup its person moved to a business they already have carries
 * on as `connect` does with no business named, with the same keys.
 */
export async function setUpAvow(o: SetUpOptions): Promise<AgentItem> {
  const send = o.fetch ?? processFetch
  const store = o.store ?? platformStore()
  if (!store) throw new Error('Pass a store to keep the agent key in, outside Node.')
  if (await loadAgentItem(store)) {
    throw new Error('This folder already has an agent. Set up a new agent from a fresh folder.')
  }
  // A country that names none is refused before anything is read, made or sent.
  const country = o.proposal ? setupCountryProblem(o.proposal.business) : null
  if (country) throw new SetupProposalRefused(country)
  const deployment = await loadSandboxDeployment(o.screenUrl ?? SANDBOX_SCREEN_URL, send)
  const held = await loadSetupItem(store)
  if (!held && !o.proposal) {
    throw new Error('This folder has no setup to resume. Start one with what the business needs.')
  }
  // A proposal missing what the deployment needs, or over its ceilings, stops before any key is
  // made or anything is sent.
  let proposal = o.proposal
  let reads: readonly string[] | undefined
  if (proposal) {
    // Read once for everything that turns on them: the name and country, the budget, the price to
    // ask above, and whether to say which mandates this agent reads.
    const choices = o.choices ?? (await tryReadSetupChoices(deployment, send))
    reads = choices?.askAbovePrice ? MANDATE_VERSIONS_READ : undefined
    const needed = setupBusinessNeeded(proposal, choices)
    if (needed) throw needed
    const ceilings = await readSetupCeilings(deployment, send)
    const now = BigInt(Math.floor(Date.now() / 1000))
    const { buyer, seller } = proposal
    // The seller's signing key isn't made yet, and no ceiling reads it.
    const terms = { buyer, seller: seller ? { ...seller, signingKey: zeroAddress } : null }
    const problem =
      askPriceProblem(buyer, choices) ??
      setupCeilingProblem(terms, { now, ceilings }) ??
      (proposal.alternatives ?? [])
        .map((a) => setupCeilingProblem({ buyer: a.buyer, seller: null }, { now, ceilings }))
        .find((p) => p !== null) ??
      null
    if (problem) throw new SetupProposalRefused(problem)
    proposal = withBudgetIfTaken(proposal, {
      choices: choices ?? NO_SETUP_CHOICES,
      now,
      ceilings,
    })
  }
  const sells = o.proposal ? o.proposal.seller !== null : held?.signingKey !== undefined
  // A key kept from an earlier setup is reused, so the pairing code and the folder stay the same,
  // unless that setup failed once approved, when its key may sit on an account with no business.
  const failedBefore =
    o.proposal !== undefined && held ? await failedOnceApproved(held, deployment, send) : false
  // The keys are kept before anything is sent, so a crash after Avow holds the request loses none.
  // The folder is read again under its lock, since another process may have kept a newer setup.
  const { item, before } = await whileSending(store, async () => {
    const now = await loadSetupItem(store)
    const kept = failedBefore && now && sameSetup(now, held) ? null : now
    const next: SetupItem = {
      agentKey: kept?.agentKey ?? generatePrivateKey(),
      ...(sells ? { signingKey: kept?.signingKey ?? generatePrivateKey() } : {}),
      requestId: kept?.requestId ?? null,
      ...(kept?.requestedAt === undefined ? {} : { requestedAt: kept.requestedAt }),
      label: o.proposal?.label ?? now?.label ?? '',
      ...((o.proposal ? o.forWant : now?.forWant) ? { forWant: true as const } : {}),
    }
    await write(store, 'setup', next satisfies SetupItem)
    return { item: next, before: kept }
  })
  const client = setupClient(deployment, item.agentKey, send)

  let request: SetupRequest
  let carriesOn = false
  if (proposal) {
    const body = await askOf(
      proposal,
      { agentKey: client.agentKey, signingHex: item.signingKey },
      deployment,
      reads,
    )
    o.onMayHold?.(true)
    try {
      request = await client.start(body)
    } catch (error) {
      const open = await openSetup(error, client)
      if (!open) {
        // An answer the SDK can't use, or none in time, leaves it unknown whether Avow took the setup.
        if (error instanceof AvowApiError && error.definite && error.status >= 400) {
          o.onMayHold?.(false)
        }
        throw error
      }
      // Avow holds that one and not this one. The folder keeps its id and the keys it was asked
      // with, so it can be read, carried on or cancelled from here.
      o.onMayHold?.(false)
      await keepRequest(store, before ?? item, item.requestId, open)
      carriesOn = sameBusiness(open, proposal) && ((await o.isSameAsk?.(open)) ?? false)
      if (!carriesOn) throw new SetupStillOpen(standing(open, o.consoleUrl), o.offsetMinutes)
      request = open
    }
    // Avow's answer has to be the setup asked for, with these terms, by this key, unless it's the
    // earlier one the caller checked.
    const sent = setupAskJson.parse(toWire(body))
    const asked = { kind: 'setup' as const, reason: sent.reason, terms: sent.terms }
    if (!carriesOn && approvalTermsHash(request) !== approvalTermsHash(asked)) {
      throw new Error(
        "Avow answered with another setup than the one asked for, so it won't wait on it.",
      )
    }
  } else {
    if (item.requestId === null) {
      throw new Error('This folder started a setup that Avow never took. Start it again.')
    }
    request = await client.read(item.requestId)
    const ended = setupEndedSentence(request)
    if (ended) throw await endedError(ended, request, o)
  }
  if (!carriesOn) await keepRequest(store, item, item.requestId, request)
  if (proposal) await o.onHeld?.(request).catch(() => {})
  if (setupMoved(request)) {
    return connectInstead({ o, store, deployment, item, request, send })
  }
  const asked = standing(request, o.consoleUrl)
  o.onEvent?.({
    type: 'asked',
    requestId: request.id,
    agentKey: client.agentKey,
    pairingCode: asked.pairingCode,
    businessName: shownSetupName(request),
    label: request.terms.label,
    link: asked.link,
    expiresAt: request.expiresAt,
    earlierLink:
      item.requestId === null ? 'none' : item.requestId === request.id ? 'unchanged' : 'replaced',
    bookingRefreshes: setupBookingRefreshes(request),
    budget: request.terms.budget ?? null,
  })

  let told = false
  // Avow holds each read until the setup changes, so the approval is heard when it lands.
  const cursor = newReadCursor()
  while (request.status.state !== 'active') {
    if (setupMoved(request)) {
      return connectInstead({ o, store, deployment, item, request, send })
    }
    const ended = setupEndedSentence(request)
    if (ended) throw await endedError(ended, request, o)
    if (request.status.state === 'waiting') {
      o.onEvent?.({ type: 'waiting', expiresAt: request.expiresAt })
      request = await refreshed(request, client, o)
    } else if (!told) {
      told = true
      o.onEvent?.({ type: 'executing' })
    }
    await pauseUnlessTold(cursor, o.pollEvery ?? 5000, o.signal)
    request = await client.read(request.id, cursor, o.signal)
  }
  const businessId = request.businessId
  if (businessId === null) throw new Error('Avow answered an active setup that names no business.')
  o.onEvent?.({ type: 'active', businessId, joined: request.joined === true })

  return pickUpAuthority({
    store,
    deployment,
    keyHex: item.agentKey,
    signingHex: item.signingKey,
    businessId,
    label: request.terms.label,
    supplier: 'avow_registered',
    send,
    onEvent: (e) => {
      if (e.type === 'approved' || e.type === 'enrolled' || e.type === 'supplier') o.onEvent?.(e)
    },
    pollEvery: o.pollEvery,
    signal: o.signal,
  })
}

/**
 * The setup from this agent's key that Avow refused another for, read back, or null when the refusal
 * names none, it can't be read or it ended since.
 */
async function openSetup(
  refusal: unknown,
  client: ReturnType<typeof setupClient>,
): Promise<SetupRequest | null> {
  const id = refusal instanceof AvowApiError ? refusal.waitingRequest : null
  if (id === null) return null
  const open = await client.read(id).catch(() => null)
  const { state } = open?.status ?? {}
  return state === 'waiting' || state === 'executing' ? open : null
}

/** Whether a setup is for the business and the agent's name a proposal gives. */
const sameBusiness = ({ terms }: SetupRequest, p: SetupProposal): boolean =>
  terms.label === p.label &&
  terms.business.legalName === p.business.legalName &&
  terms.business.country === p.business.country

/** What came of withdrawing a setup's quotes once it can never land. A failure never ends the wait. */
const quotesWithdrawn = async (over: SetupRequest, o: SetUpOptions): Promise<WantWithdrawal[]> =>
  (await o.withdrawQuotes?.(over).catch(() => [])) ?? []

/** The error for a setup that ended, saying what came of the quotes it carried. */
const endedError = async (ended: string, over: SetupRequest, o: SetUpOptions): Promise<unknown> =>
  withWords(new Error(ended), withdrawnWords(await quotesWithdrawn(over, o)))

/**
 * Whether the agent can get a fresh quote for a setup's booking while it waits: Avow serves where
 * the booking stands for refreshing, so it takes refreshes, and the buyer's mandate covers every
 * refresh the setup could take, as `setupBookingRefreshesFit` reads it.
 */
export const setupBookingRefreshes = (request: SetupRequest): boolean =>
  request.bookingRefresh !== undefined && setupBookingRefreshesFit(request)

/**
 * The setup after giving `o.refreshBooking` its turn: the one Avow answered a refresh with, told as
 * an event, or `request` as it was when the refresher sent nothing or failed. A refresher that
 * fails never ends the wait, since the setup still waits for its person either way.
 */
async function refreshed(
  request: SetupRequest,
  client: ReturnType<typeof setupClient>,
  o: SetUpOptions,
): Promise<SetupRequest> {
  if (!o.refreshBooking) return request
  const answered = await o
    .refreshBooking(request, (body) => client.refresh(request.id, body))
    .catch(() => null)
  // The booking refreshed is the one the page asked about, the setup's own when it named none.
  const options = answered ? setupOptionsOf(answered.terms) : []
  const named = request.bookingRefresh?.option
  const booking = (named === undefined ? options[0] : setupOptionFor(options, named))?.booking
  const revision = answered?.bookingRefresh?.revision
  if (!answered || booking === undefined || revision === undefined) return answered ?? request
  o.onEvent?.({ type: 'booking_refreshed', revision, booking })
  return answered
}

/**
 * Carries a setup its person moved to a business they already have on as `connect` does with no
 * business named: the same key, and the signing key of an agent that sells, wait for an approval to
 * bind the request Avow holds for them, then pick up the authority that business approved. That
 * business's administrator registered any signing key in the approval, so the agent completes it.
 */
async function connectInstead(m: {
  o: SetUpOptions
  store: SandboxStore
  deployment: SandboxDeployment
  item: SetupItem
  request: SetupRequest
  send: typeof fetch
}): Promise<AgentItem> {
  const { o, item } = m
  const label = m.request.terms.label
  const signingKey = item.signingKey ? privateKeyToAccount(item.signingKey).address : undefined
  const moved = standing(m.request, o.consoleUrl)
  const withdrawn = await quotesWithdrawn(m.request, o)
  o.onEvent?.({
    type: 'moved',
    requestId: m.request.id,
    link: moved.link,
    pairingCode: moved.pairingCode,
    withdrawn,
  })
  const businessId = await waitToBeBound({
    deployment: m.deployment,
    keyHex: item.agentKey,
    label,
    signingKey,
    send: m.send,
    onEvent: (e) => {
      if (e.type === 'waiting') o.onEvent?.(e)
    },
    pollEvery: o.pollEvery,
    signal: o.signal,
  })
  o.onEvent?.({ type: 'bound', businessId })
  return pickUpAuthority({
    store: m.store,
    deployment: m.deployment,
    keyHex: item.agentKey,
    signingHex: item.signingKey,
    businessId,
    label,
    supplier: 'agent_completes',
    send: m.send,
    onEvent: (e) => {
      if (e.type === 'approved' || e.type === 'enrolled' || e.type === 'supplier') o.onEvent?.(e)
    },
    pollEvery: o.pollEvery,
    signal: o.signal,
  })
}

/** What reading or cancelling a folder's setup needs. */
export type SetupCallOptions = Pick<SetUpOptions, 'store' | 'screenUrl' | 'consoleUrl' | 'fetch'>

async function folderSetup(o: SetupCallOptions) {
  const send = o.fetch ?? processFetch
  const store = o.store ?? platformStore()
  if (!store) throw new Error('Pass a store to keep the agent key in, outside Node.')
  const item = await loadSetupItem(store)
  if (!item?.requestId) return null
  const deployment = await loadSandboxDeployment(o.screenUrl ?? SANDBOX_SCREEN_URL, send)
  return { client: setupClient(deployment, item.agentKey, send), requestId: item.requestId }
}

/**
 * Where the folder's setup stands, or null when the folder started none Avow took. Reading a setup
 * that waits on its transaction lets Avow carry it on.
 */
export async function readSetupStanding(o: SetupCallOptions = {}): Promise<SetupStanding | null> {
  const held = await folderSetup(o)
  return held ? standing(await held.client.read(held.requestId), o.consoleUrl) : null
}

/**
 * Cancels the folder's setup while it waits, so its link approves nothing. A setup already
 * approved can't be cancelled. It throws when the folder started none Avow took.
 */
export async function cancelSetup(o: SetupCallOptions = {}): Promise<SetupStanding> {
  const held = await folderSetup(o)
  if (!held) throw new Error('This folder has no setup to cancel.')
  return standing(await held.client.cancel(held.requestId), o.consoleUrl)
}

/**
 * The approval of the one booking the folder's setup approved, or null when the folder's setup
 * approved none or isn't active yet: signed by the setup page, or bound by the setup's approval,
 * which one passkey touch signed with the setup, and served with `BOUND_SIGNATURE`. Either goes back
 * to Avow unchanged. It approves that booking alone, once, and Avow's reserve check reads it again
 * with every limit when the agent funds it, a bound one against Avow's own record of the setup.
 */
export async function readSetupBooking(
  o: SetupCallOptions = {},
): Promise<SetupBookingAnswer['booking']> {
  const held = await folderSetup(o)
  return held ? (await held.client.booking(held.requestId)).booking : null
}

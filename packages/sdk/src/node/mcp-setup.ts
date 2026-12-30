import {
  offerItemOf,
  quotedText,
  type ReasonCode,
  type SetupBudget,
  type SetupBuyer,
  type SetupRequest,
  type TestSeller,
} from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import { sandboxBookingRefresher } from '../sandbox/booking-refresh.js'
import { loadSandboxDeployment, processFetch } from '../sandbox/deployment.js'
import { SANDBOX_SCREEN_URL } from '../sandbox/session.js'
import {
  type EarlierLink,
  readSetupStanding,
  type SetUpOptions,
  SetupChoicesUnread,
  type SetupProposal,
  type SetupStanding,
  SetupStillOpen,
  savedSetup,
  setUpAvow,
  setupBookingRefreshes,
  setupEndedCode,
  setupEndedSentence,
  setupLinkWaitsSentence,
  setupMoved,
} from '../sandbox/setup-request.js'
import { setupNameWords, shownSetupName } from '../sandbox/setup-words.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { readSuggestion, suggestionSentence } from '../sandbox/suggested.js'
import { toDollars } from '../sandbox/terms.js'
import { sandboxTestSellers } from '../sandbox/test-sellers.js'
import { momentWords } from '../sandbox/time-words.js'
import { readTrialProposal } from '../sandbox/trial.js'
import { type WantWithdrawal, withdrawnWords } from '../sandbox/want-options.js'
import { cancelWantSetup, personOffset, withdrawSetupQuotes } from '../sandbox/want-setup.js'
import { UNNAMED_AGENT } from './agent-name.js'
import { carryOn, readWait, WAIT_INPUT, waitFor, waitSentence } from './carry-on.js'
import { KEY_STAYS } from './mcp-host.js'
import { refusalCodeOf, refusedAnswer } from './next-step.js'
import {
  type ApprovalOpener,
  NO_OPENER,
  openedLead,
  openedSentence,
  pairingHeadline,
} from './open-approval.js'
import { readSetupInput, SETUP_INPUT_SHAPE } from './setup-input.js'
import type { ToolAnswer } from './tool-answer.js'
import { readsAsOver, unheardAnswer } from './unheard-want.js'
import {
  BUSINESS_IF_SAID,
  folderNamesDemoGpu,
  namesDemoGpu,
  onceConnected,
  SETUP_BOOKS_NOTHING,
  WANT_FIRST,
} from './want-first.js'

/**
 * The tools that set a business up from the agent's side. `set_up_avow` starts or resumes a setup
 * and keeps waiting in the background, `setup_status` reads it and `cancel_setup` takes it back
 * while it waits. They propose and read: only the new business account's root key approves, whoever
 * holds it, and what lands is what it approved.
 */
export const SETUP_TOOLS = ['set_up_avow', 'setup_status', 'cancel_setup'] as const
export type SetupTool = (typeof SETUP_TOOLS)[number]

export const SETUP_TOOL_DEFS = [
  {
    name: 'set_up_avow',
    title: 'Set up Avow for a new business',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Sets up a new Avow business with a budget and no particular purchase, behind one link your person approves with a passkey. For something your person wants to buy, call want with their words instead.',
    guidance: `${WANT_FIRST} set_up_avow is for a budget with no particular purchase. It sets up a new business on Avow's testnet when your person asks you to set up Avow, has no business yet and names nothing to buy, and the setup approves no booking. It makes this agent's key and keeps it on this machine, drafts the business from what your person told you, and proposes the mandate your task needs: a buyer's mandate is required for now, with a seller's beside it when the task sells. ${BUSINESS_IF_SAID} When the setup has a seller, or an answer says this Avow deployment needs them, ask your person for the ones they haven't told you. Give one line of your own for each limit saying why, and take every limit from your person or the task, never a guess. Leave out a limit your person didn't give. Where this Avow deployment suggests figures, the setup starts from Avow's for it, labelled as Avow's, and elsewhere the answer names the limit it needs. Avow refuses a setup that asks for more than its ceilings allow, and this tool checks them before it sends, naming the ceiling a limit passed. Propose what the task needs, since the card warns your person about a limit that looks large for it. It answers with one link and a pairing code for your person, who creates the business's passkey there, checks the code, reviews the card, changes what they want and approves with that passkey, the business account's root key. Nothing is granted until that key approves, and the limits that land are the ones it approved. It keeps waiting in the background, and setup_status says where it stands. Call it with no arguments to resume this folder's setup, or to start one when there's none to resume and your person gave you nothing to pass on. To change a proposal that waits, call cancel_setup first. For a business you know exists, call connect instead. If your person's business has Avow already, the page lets them sign in to it instead, and this agent then asks that business for authority with the same key, so nothing makes a second business.`,
    inputSchema: SETUP_INPUT_SHAPE,
  },
  {
    name: 'setup_status',
    title: 'Where the setup stands',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Says where this folder's Avow setup stands, waiting for you, being carried out, active or ended.",
    guidance:
      "Where this folder's setup stands: waiting for your person with its link and pairing code, approved and being carried out, moved to a business your person already has and waiting for its approval, active and connected, or ended as lapsed, cancelled or failed with the reason, in which case nothing was set up and the agent holds no authority. Give wait_seconds to wait for your person's approval and hear the moment this agent holds its authority, then carry on with your task.",
    inputSchema: WAIT_INPUT,
  },
  {
    name: 'cancel_setup',
    title: 'Cancel the setup',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    description: "Cancels this folder's Avow setup while it waits, so its link approves nothing.",
    guidance:
      "Cancels this folder's setup while it waits, so its link approves nothing. A setup already approved can't be cancelled. To propose afresh with the same key, call want again for a setup a want started, or set_up_avow for one it started.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const

/** Where the folder's setup stands, as the tools tell it. */
export type SetupState =
  | { at: 'none' }
  | { at: 'saved'; requestId: string | null; label: string }
  | {
      at: 'waiting'
      requestId: string
      label: string
      /** Null where the person chooses the name on the setup page, as `shownSetupName` says. */
      businessName: string | null
      pairingCode: string
      link: string
      expiresAt: number
      /** What became of a link given before, which a setup read from Avow alone can't tell. */
      earlierLink: EarlierLink
      /** Whether the agent can get a fresh quote for the setup's booking while it waits. */
      bookingRefreshes: boolean
      /** Whether the proposed buyer's mandate names Avow's demo GPU supplier, which only book reaches. */
      demoGpu: boolean
      /** The budget the setup offers beside its booking, as Avow took it, or null for none. */
      budget: SetupBudget | null
    }
  | { at: 'executing'; requestId: string }
  /** The person signed in to a business they already have, and the agent waits for its approval. */
  | {
      at: 'moved'
      requestId: string
      pairingCode: string
      link: string
      /** What came of withdrawing each firm quote the setup carried, once this server read it. */
      withdrawn?: WantWithdrawal[]
    }
  | {
      at: 'connected'
      businessId: string
      agentId: string
      expiry: number
      /** True when this server saw the agent join a business its person already had. */
      joined?: true
    }
  /** `failed` when Avow failed the setup or it can never apply, rather than a cancel, decline or lapse. */
  | {
      at: 'ended'
      requestId: string
      reason: string
      failed: boolean
      code: ReasonCode | null
      /** What came of withdrawing each firm quote the setup carried, once this server read it. */
      withdrawn?: WantWithdrawal[]
    }
  | { at: 'failed'; reason: string; code: ReasonCode | null }

function stateOf(s: SetupStanding): SetupState {
  const r = s.request
  if (setupMoved(r)) {
    return {
      at: 'moved',
      requestId: r.id,
      pairingCode: s.pairingCode,
      link: s.link,
    }
  }
  const ended = setupEndedSentence(r)
  if (ended) {
    const failed = r.status.state === 'failed' || r.status.state === 'stale'
    return { at: 'ended', requestId: r.id, reason: ended, failed, code: setupEndedCode(r) }
  }
  if (r.status.state === 'waiting') {
    return {
      at: 'waiting',
      requestId: r.id,
      label: r.terms.label,
      businessName: shownSetupName(r),
      pairingCode: s.pairingCode,
      link: s.link,
      expiresAt: Number(r.expiresAt),
      earlierLink: 'none',
      bookingRefreshes: setupBookingRefreshes(r),
      demoGpu: namesDemoGpu(r.terms.buyer?.suppliers),
      budget: r.terms.budget ?? null,
    }
  }
  return { at: 'executing', requestId: r.id }
}

/** What came of each withdrawal, as an answer's JSON carries it, and nothing for none. */
export const withdrawnFacts = (withdrawn: readonly WantWithdrawal[]): JsonFacts =>
  withdrawn.length === 0
    ? {}
    : { withdrawn: withdrawn.map((w) => ({ supplier: w.supplier, outcome: w.outcome.kind })) }

/**
 * A setup's standing as a tool's structured answer gives it, with the budget's amounts in dollars
 * and its end in unix seconds. Every answer that carries a `SetupState` goes through here.
 */
export function setupFacts(s: SetupState): JsonFacts {
  if (s.at === 'moved' || s.at === 'ended') {
    const { withdrawn, ...rest } = s
    return { ...rest, ...withdrawnFacts(withdrawn ?? []) }
  }
  if (s.at !== 'waiting') return { ...s }
  const { budget } = s
  return {
    ...s,
    budget: budget && {
      amount: toDollars(budget.amount),
      weeklyTotal: toDollars(budget.weeklyTotal),
      suppliers: budget.suppliers,
      expiry: Number(budget.expiry),
    },
  }
}

/**
 * What the model hears about the folder's setup, with every time in the person's own offset when
 * a want gave one, as `momentWords` says it everywhere else.
 */
export function setupAnswer(
  s: SetupState,
  opened = false,
  offsetMinutes?: number,
  /** Whether the folder's mandate reaches Avow's demo GPU supplier, for a setup now connected. */
  demoGpu = false,
): ToolAnswer {
  const when = (seconds: number) => momentWords(BigInt(seconds), offsetMinutes)
  // A page that opened by itself leads with its pairing code, on a line of its own.
  const lead = s.at === 'waiting' && opened ? `${openedLead(s.pairingCode)}\n\n` : ''
  const answer = (text: string | string[], isError = false): ToolAnswer => ({
    text: lead + (Array.isArray(text) ? text.join(' ') : text),
    structured:
      s.at === 'waiting'
        ? {
            ...setupFacts(s),
            opened,
            ...(opened ? { sayFirst: pairingHeadline(s.pairingCode) } : {}),
          }
        : s.at === 'none'
          ? { ...setupFacts(s), next: WANT_FIRST }
          : setupFacts(s),
    isError,
  })
  switch (s.at) {
    case 'none':
      return answer(
        `This folder has no setup. ${WANT_FIRST} Call set_up_avow only for a budget with no particular purchase, with the limits your person set. ${BUSINESS_IF_SAID}`,
      )
    case 'saved':
      return answer(
        'This folder started a setup earlier, and nothing is waiting on it in this server now. Call set_up_avow with no arguments to resume it, with the same key and pairing code.',
      )
    case 'waiting':
      return answer([
        `Proposed setting up ${setupNameWords(s.businessName)}, with this agent as ${quotedText(s.label)} and pairing code ${s.pairingCode}.`,
        ...(s.businessName === null ? ['Your person can choose its name on the setup page.'] : []),
        opened
          ? `${openedSentence(s.link)} They create the business's passkey there, check the code, review the card and approve.`
          : `Send your person this link, on their phone or anywhere else. They create the business's passkey there, check the code, review the card and approve: ${s.link}`,
        "The link grants nothing by itself. Only the business account's root key approves, as a passkey on Avow's site, and they may change any limit before it does.",
        setupLinkWaitsSentence(s.earlierLink, BigInt(s.expiresAt), offsetMinutes),
        waitSentence('setup_status', opened),
        onceConnected(s.demoGpu),
        KEY_STAYS,
      ])
    case 'executing':
      return answer(
        `The business account's root key approved the setup, and Avow is carrying it out. This agent holds no authority until every step has landed. Call setup_status with wait_seconds to hear the moment it's connected.`,
      )
    case 'moved':
      return answer([
        `Your person signed in to a business they already have instead of setting up a new one, so nothing is set up and this agent's key asks that business for authority, with the same pairing code ${s.pairingCode}.`,
        `Its administrator approves it in their console. If your person closed the page before approving, send them this link, which grants nothing by itself: ${s.link}`,
        ...withdrawnWords(s.withdrawn ?? []),
        waitSentence('setup_status'),
        KEY_STAYS,
      ])
    case 'connected':
      return answer(
        `${s.joined ? `Your person allowed the booking for a business they already have, so nothing was set up. This agent joined it for that one booking, connected` : 'Set up and connected'} to ${s.businessId} as ${s.agentId}, under a mandate that runs until ${when(s.expiry)} unless the business revokes it first. ${carryOn(demoGpu)}`,
      )
    case 'ended':
      // A cancel that worked, a decline or a lapse says where the setup stands, so it's no error.
      // A setup Avow failed, or one that can never apply, still is.
      return refusedAnswer(
        answer([s.reason, ...withdrawnWords(s.withdrawn ?? [])], s.failed),
        s.code,
      )
    case 'failed':
      return refusedAnswer(answer(`The setup didn't go through. ${s.reason}`, true), s.code)
  }
}

/** Where a setup stands, with the request it was read from when Avow served one. */
export interface Followed {
  state: SetupState
  request?: SetupRequest
}

/** What a caller that starts a setup says of it beside the proposal. */
type StartGiven = Pick<
  SetUpOptions,
  'forWant' | 'choices' | 'onMayHold' | 'onHeld' | 'isSameAsk' | 'offsetMinutes'
>

/**
 * The folder's setup for an MCP server that stays running while the person approves. `start`
 * answers as soon as Avow holds the request, with its link and pairing code, and keeps waiting in
 * the background until the agent is connected. The agent's key stays in the store the whole time,
 * and nothing here returns it.
 */
export function mcpSetup(o: { store: SandboxStore; fetch?: typeof fetch; pollEvery?: number }) {
  let running: Promise<SetupState> | null = null
  /** Settles once the setup running in this server ends, connected or failed. */
  let finished: Promise<void> | null = null
  let latest: SetupState | null = null
  /** How many setups this server has followed, the last of them the current one. */
  let runs = 0
  const calls = { store: o.store, ...(o.fetch ? { fetch: o.fetch } : {}) }

  function begin(
    proposal: SetupProposal | null,
    { forWant = false, ...given }: StartGiven = {},
  ): Promise<SetupState> {
    runs += 1
    const mine = runs
    /** Whether no later setup took this one's place, after which it says nothing of where things stand. */
    const current = () => mine === runs
    /** Whether this setup joined a business its person already had. */
    let joined = false
    return new Promise((resolve, reject) => {
      let answered = false
      const tell = (s: SetupState) => {
        if (current()) latest = s
        if (!answered) {
          answered = true
          resolve(s)
        }
      }
      // Assigned before `begin` returns, since a promise's executor runs at once.
      finished = setUpAvow({
        ...calls,
        ...(proposal ? { proposal } : {}),
        ...(forWant ? { forWant } : {}),
        ...given,
        ...(o.pollEvery ? { pollEvery: o.pollEvery } : {}),
        // A want's setup refreshes its booking's quote when its page asks, while this server runs.
        refreshBooking: sandboxBookingRefresher(calls),
        withdrawQuotes: (over) => withdrawSetupQuotes(over, calls),
        onEvent: (e) => {
          if (e.type === 'asked') {
            tell({
              at: 'waiting',
              requestId: e.requestId,
              label: e.label,
              businessName: e.businessName,
              pairingCode: e.pairingCode,
              link: e.link,
              expiresAt: Number(e.expiresAt),
              earlierLink: e.earlierLink,
              bookingRefreshes: e.bookingRefreshes,
              demoGpu: namesDemoGpu(proposal?.buyer?.suppliers),
              budget: e.budget,
            })
          } else if (e.type === 'executing' && latest?.at === 'waiting') {
            latest = { at: 'executing', requestId: latest.requestId }
          } else if (e.type === 'active') {
            joined = e.joined
          } else if (e.type === 'moved') {
            tell({
              at: 'moved',
              requestId: e.requestId,
              pairingCode: e.pairingCode,
              link: e.link,
              withdrawn: e.withdrawn,
            })
          }
        },
      })
        .then((item) => {
          const m = item.mandate.message
          tell({
            at: 'connected',
            businessId: m.businessId,
            agentId: m.agentId,
            expiry: Number(m.expiry),
            ...(joined ? { joined } : {}),
          })
        })
        .catch((error: unknown) => {
          const said = error instanceof Error ? error.message : String(error)
          const reason =
            error instanceof SetupStillOpen && error.waits
              ? `${said} To ask for something else instead, call cancel_setup first, which ends that one.`
              : said
          if (current()) {
            latest = { at: 'failed', reason, code: refusalCodeOf(error) }
            running = null
          }
          if (!answered) {
            answered = true
            reject(new Error(reason))
          }
        })
    })
  }

  /** Where the setup stands now, read from Avow when nothing in this server is waiting on it. */
  async function read(): Promise<Followed> {
    if (latest?.at === 'connected') return { state: latest }
    const item = await loadAgentItem(o.store)
    if (item) {
      const m = item.mandate.message
      return {
        state: {
          at: 'connected',
          businessId: m.businessId,
          agentId: m.agentId,
          expiry: Number(m.expiry),
        },
      }
    }
    const standing = await readSetupStanding(calls).catch(() => null)
    if (standing) return { state: stateOf(standing), request: standing.request }
    if (latest) return { state: latest }
    const saved = await savedSetup(o.store)
    return {
      state: saved
        ? { at: 'saved', requestId: saved.requestId, label: saved.label }
        : { at: 'none' },
    }
  }

  /** Where the setup stands, or its end, as `status` waits for it. */
  async function follow(waitMs: number): Promise<Followed> {
    const until = Date.now() + waitMs
    let now = await read()
    const open = (s: SetupState) => s.at === 'waiting' || s.at === 'executing' || s.at === 'moved'
    if (open(now.state) && !live()) {
      latest = null
      running = begin(null)
      const resumed = await running.catch(() => null)
      if (resumed?.at === 'connected') now = { state: resumed }
    }
    if (waitMs <= 0 || !finished || !open(now.state)) return now
    await waitFor(finished, until)
    return read()
  }

  const live = () => running !== null && latest?.at !== 'failed' && latest?.at !== 'ended'

  /**
   * Where the setup stands, with the request it was read from. A setup that waits or is being
   * carried out, with nothing in this server following it, such as one started before a restart, is
   * resumed with the same key and the proposal Avow already holds, so its approval reaches this
   * agent. Given `waitMs`, it waits that long at most for the setup to end, and answers the moment
   * the agent is connected. A setup that ended or moved can never land, so the quotes it carried
   * are withdrawn first.
   */
  async function standing(waitMs = 0): Promise<Followed> {
    const now = await follow(waitMs)
    const { state: s, request } = now
    if ((s.at !== 'moved' && s.at !== 'ended') || !request) return now
    const withdrawn = await withdrawSetupQuotes(request, calls).catch(() => [])
    return { state: { ...s, withdrawn }, request }
  }

  return {
    /**
     * Starts a setup, resumes the folder's, or answers with the one already running. `forWant`
     * marks a setup `want` proposed, so a cancel from the terminal says to run want again.
     * `onMayHold` hears whether Avow may hold the proposal, as `setUpAvow` tells it.
     */
    async start(proposal: SetupProposal | null, given: StartGiven = {}): Promise<SetupState> {
      // One that was cancelled is over, though the read that followed it may not have heard yet.
      const over = proposal !== null && latest?.at === 'ended'
      if (running && latest?.at !== 'failed' && !over) {
        if (proposal && latest?.at !== 'connected') {
          throw new Error(
            'This agent already has a setup running. Call cancel_setup first to propose afresh.',
          )
        }
        return latest ?? running
      }
      latest = null
      running = begin(proposal, given)
      return running
    },
    standing,
    /** `standing` for a caller that needs no more than where the setup is. */
    status: async (waitMs = 0): Promise<SetupState> => (await standing(waitMs)).state,
    /**
     * Cancels the folder's setup while it waits, and says what came of withdrawing each firm quote
     * a want's setup kept, which it withdraws once Avow says the setup is cancelled.
     */
    async cancel(): Promise<{ state: SetupState; withdrawn: WantWithdrawal[] }> {
      const { standing: read, withdrawn } = await cancelWantSetup(calls)
      latest = stateOf(read)
      return { state: latest, withdrawn }
    },
    /** Whether a setup is running in this server, so a connect at the same time can be refused. */
    running: live,
  }
}

/**
 * Opens the setup's page on this computer when the call that answered `s` made the request, which
 * is when it waits under an id the folder didn't hold before the call. A setup resumed, read again
 * or moved to a business the person already has is never opened.
 */
export async function openNewSetup(
  opener: ApprovalOpener,
  before: Awaited<ReturnType<typeof savedSetup>>,
  s: SetupState,
): Promise<boolean> {
  if (s.at !== 'waiting' || before?.requestId === s.requestId) return false
  return (await opener.open({ kind: 'setup', requestId: s.requestId }, s.link)).opened
}

/**
 * Why a buyer's mandate could never book with a test seller it names, or null. A test seller sells
 * only what its offers list, each a service or a job, so a mandate whose categories hold none of a
 * named test seller's would approve a supplier it can't book. A seller the sandbox doesn't list is
 * one this agent can't read, so it's left to Avow and the mandate check, as before.
 */
export function testSellerCategoryProblem(
  buyer: Pick<SetupBuyer, 'suppliers' | 'categories'>,
  sellers: readonly TestSeller[],
): string | null {
  const categories = buyer.categories
  if (categories === undefined) return null
  for (const id of buyer.suppliers) {
    const seller = sellers.find((s) => s.businessId === id)
    if (!seller || seller.offers.length === 0) continue
    const sold = [...new Set(seller.offers.map((v) => offerItemOf(v).category))]
    if (sold.some((c) => (categories as readonly string[]).includes(c))) continue
    return `buyer.categories names ${categories.join(', ')}, and ${quotedText(seller.name)}, the test business ${id}, sells only ${sold.join(' and ')}, so this mandate could never book with it. compute books a GPU through Avow's GPU adapter alone, and every test seller's offer is a service or a job, H100 hours among them. Name ${sold.join(' and ')} in categories, or leave categories out for your person to choose on the setup page. ${WANT_FIRST} Nothing was sent.`
  }
  return null
}

/** The tools' handler, for the MCP server of one folder. */
export function setupTools(o: {
  store: SandboxStore
  fetch?: typeof fetch
  screenUrl?: string
  opener?: ApprovalOpener
  /** What to call an agent nobody named, as `connect` does, by the client it runs in. */
  unnamed?: () => string
}) {
  const setup = mcpSetup(o)
  const opener = o.opener ?? NO_OPENER
  const send: typeof fetch = o.fetch ?? processFetch
  async function trialOf() {
    const screenUrl = o.screenUrl ?? SANDBOX_SCREEN_URL
    const deployment = await loadSandboxDeployment(screenUrl, send)
    return readTrialProposal({
      deployment,
      screenUrl,
      send,
      now: BigInt(Math.floor(Date.now() / 1000)),
    })
  }
  /**
   * What the deployment suggests for the limits a call leaves out, or null where it suggests none.
   * Choices that can't be read stop only a call that needs them, one that leaves out a limit every
   * setup has.
   */
  async function suggestionFor(buyer: unknown) {
    try {
      return await readSuggestion({
        screenUrl: o.screenUrl ?? SANDBOX_SCREEN_URL,
        send,
        now: BigInt(Math.floor(Date.now() / 1000)),
      })
    } catch (e) {
      const given = (buyer ?? {}) as Record<string, unknown>
      const whole = ['suppliers', 'perCommitment', 'atOnce', 'ends'].every((k) => given[k] != null)
      if (e instanceof SetupChoicesUnread && whole) return null
      throw e
    }
  }
  /**
   * Whether a call that says nothing has a setup to resume, or an agent already set up. A folder that
   * started none, or whose setup from this tool ended, has none, so the call starts one. A want's
   * setup that ended is still answered, since that answer says what came of its quotes. One that
   * can't be read now counts as there, so nothing starts beside it.
   */
  async function hasSetup(): Promise<boolean> {
    if (setup.running() || (await loadAgentItem(o.store))) return true
    const saved = await savedSetup(o.store)
    if (!saved?.requestId) return false
    // A plain read, since `status` would start following the setup.
    const held = await readSetupStanding({
      store: o.store,
      fetch: send,
      ...(o.screenUrl ? { screenUrl: o.screenUrl } : {}),
    }).catch(() => null)
    return held === null || setupEndedSentence(held.request) === null || saved.forWant
  }
  return {
    setup,
    async call(name: SetupTool, args: Record<string, unknown>): Promise<ToolAnswer> {
      // Read before a cancel can take the kept want away with the setup.
      const offset = await personOffset(o.store)
      if (name === 'setup_status') {
        const s = await setup.status(readWait(args))
        // A setup read as over may be the one before a want's that the folder hasn't heard of yet.
        const unheard = readsAsOver(s.at) ? await unheardAnswer(o.store) : null
        if (unheard) return unheard
        return setupAnswer(s, false, offset, await folderNamesDemoGpu(o.store))
      }
      if (name === 'cancel_setup') {
        const { state, withdrawn } = await setup.cancel()
        const told = setupAnswer(state, false, offset)
        if (withdrawn.length === 0) return told
        return {
          ...told,
          text: [told.text, ...withdrawnWords(withdrawn)].join(' '),
          structured: {
            ...told.structured,
            ...withdrawnFacts(withdrawn),
          },
        }
      }
      // A model may fill what it has nothing for with an empty string or null, which says nothing.
      const says = Object.values(args).some((v) => v !== undefined && v !== null && v !== '')
      const starts = says || !(await hasSetup())
      // The trial names the deployment's test businesses, so it's read before the proposal is.
      const trial = args.try === true && args.buyer === undefined ? await trialOf() : undefined
      const suggestion = starts && args.try !== true ? await suggestionFor(args.buyer) : null
      const named = args.name ? args : { ...args, name: (o.unnamed ?? (() => UNNAMED_AGENT))() }
      const drafted = starts
        ? readSetupInput(named, trial, suggestion?.context, suggestion?.choices.sellerOnly === true)
        : null
      if (drafted?.buyer && trial === undefined) {
        // A list that can't be read checks nothing here, and Avow and the mandate check still hold.
        const listed = await sandboxTestSellers({
          ...(o.screenUrl ? { screenUrl: o.screenUrl } : {}),
          fetch: send,
        }).catch(() => null)
        const problem = listed?.listed
          ? testSellerCategoryProblem(drafted.buyer, listed.sellers)
          : null
        if (problem) throw new RangeError(problem)
      }
      const before = await savedSetup(o.store)
      // Another call with nothing may have started one while this one read, and this answers with it.
      const proposal = says || !setup.running() ? drafted : null
      const s = await setup.start(
        proposal,
        suggestion ? { choices: suggestion.choices } : undefined,
      )
      const answered = setupAnswer(
        s,
        await openNewSetup(opener, before, s),
        offset,
        await folderNamesDemoGpu(o.store),
      )
      // A setup proposed here approves no booking, which want would have, so it says so, unless it
      // names Avow's demo GPU supplier, which only book reaches and want never would.
      if (!proposal || s.at !== 'waiting') return answered
      const more = [suggestionSentence(proposal), s.demoGpu ? null : SETUP_BOOKS_NOTHING]
      return { ...answered, text: [answered.text, ...more.filter((m) => m !== null)].join(' ') }
    },
  }
}

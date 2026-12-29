import {
  type ApprovalAsk,
  type ApprovalRequest,
  type AvowDomain,
  BOOKING_APPROVAL_WORDS,
  type BookingTerms,
  enforceableTerms,
  formatPeriod,
  formatUsd,
  isApprovalFinal,
  MANDATE_CHANGE_FIELDS,
  type Mandate,
  type MandateChangeField,
  type MandateChangeReasons,
  type MandateChangeTerms,
  mandateChangeCeilingProblem,
  mandateChangeProblem,
  mandateChangeTermsJson,
  type PricePeriodLimit,
  parseApprovalRequest,
  type QuotedBooking,
  quotedText,
  type RaisableLimit,
  SANDBOX_PATHS,
  type SaleContent,
  type SameItemAsk,
  type SellerMandateTerms,
  type SetupCategory,
  type SetupCeilings,
  type SetupProblem,
  saleContentProblem,
  sameEntries,
  samePeriodLimit,
  sellerMandateTermsProblem,
  termsRows,
  toWire,
} from '@avow-finance/spec'
import type { AgentKey, PreparedBooking } from '../agent.js'
import { agentRequestKey, avowRequests } from '../http.js'
import { approvalRequestLink } from './connect.js'
import { saleWords } from './sale-words.js'
import { sellerMandateWords } from './seller-mandate-words.js'
import { setupNameWords, setupWords, shownSetupName } from './setup-words.js'
import type { SandboxTestSellers } from './test-sellers.js'

/** Where the agent's requests go, and the key it signs them with. */
export interface RequestContext {
  apiUrl: string
  agentKey: AgentKey
  domain: AvowDomain
  send: typeof fetch
}

/** A request the agent made, and the link its person opens to decide it. */
export interface AskedChange {
  request: ApprovalRequest
  link: string
  /** Why the same item asked about a booking its price alone wouldn't, where the agent heard why. */
  because?: SameItemAsk
}

/**
 * The ask to raise one of the agent's limits from what its current mandate holds. The starting
 * value comes from that mandate, since Avow takes an ask only when it matches where the agent
 * stands now, and the reason is the fixed code for that limit, so the ask carries no text of the
 * agent's own.
 */
export function raiseAsk(current: Mandate, limit: RaisableLimit, to: bigint): ApprovalAsk {
  const from = limit === 'per_commitment' ? current.capPerCommitment : current.capOpenReserves
  if (to <= from) throw new RangeError('A raise has to ask for more than the limit holds now')
  return {
    kind: 'raise_limit',
    terms: { limit, from, to },
    reason: limit === 'per_commitment' ? 'over_commitment_limit' : 'reserves_limit_full',
  }
}

/** The ask to name a supplier, by its Avow business id, on the lock and in the agent's mandate. */
export function supplierAsk(supplier: string): ApprovalAsk {
  return { kind: 'name_supplier', terms: { supplier }, reason: 'new_supplier' }
}

/**
 * The ask to open the business's lock to suppliers listed in the testnet's registry, up to `cap`
 * held with them at once. It reaches every agent of the business whose limits allow a listed
 * supplier, not only the one asking.
 */
export function openModeAsk(cap: bigint): ApprovalAsk {
  if (cap <= 0n) throw new RangeError('Open mode is a cap above zero')
  return { kind: 'open_mode', terms: { cap }, reason: 'listed_suppliers' }
}

/**
 * The ask to approve one booking the mandate hands to a person, from the booking the agent and the
 * supplier agreed: the supplier and its payee, the category, the commitment id and salt, the exact
 * terms with their terms hash, the reserve and when the agreement expires, with the agreement both
 * sides signed beside them for Avow to check. The reason is the one fixed code for it, so the ask
 * carries no text of the agent's own.
 */
export function bookingAsk(p: PreparedBooking): ApprovalAsk {
  const a = p.agreement.message
  return {
    kind: 'booking',
    terms: {
      supplier: p.supplier.businessId,
      payee: p.supplier.payee,
      category: p.category,
      commitmentId: a.commitmentId,
      salt: p.salt,
      terms: p.terms,
      termsHash: a.termsHash,
      reserve: enforceableTerms(p.terms).reserve,
      agreementExpiry: a.expiry,
    },
    reason: 'booking_needs_person',
    agreement: toWire(p.agreement) as Record<string, unknown>,
  }
}

/**
 * The ask to approve one booking at a price its seller holds while the person decides: the exact
 * booking, with the seller's firm quote for it beside the terms. The seller signs its agreement once
 * the agent orders with the approval.
 */
export const heldBookingAsk = (terms: BookingTerms, quote: QuotedBooking): ApprovalAsk => ({
  kind: 'booking',
  terms,
  reason: 'booking_needs_person',
  quote,
})

/**
 * The ask for a seller's mandate with exactly these terms: the signing key it would bind and every
 * limit on what the agent sells, without the fields that say which mandate it is and whose. The
 * reason is the fixed code for a first mandate, or for other limits than the ones the key holds,
 * so the ask carries no text of the agent's own beyond the names of what it would sell.
 */
export function sellerMandateAsk(terms: SellerMandateTerms, holdsOne: boolean): ApprovalAsk {
  const problem = sellerMandateTermsProblem(terms)
  if (problem) throw new RangeError(`The terms can't be asked for: ${problem}`)
  return {
    kind: 'seller_mandate',
    terms,
    reason: holdsOne ? 'seller_limits' : 'new_seller',
  }
}

/**
 * The ask to approve one sale a seller's mandate hands to a person: the signing key that would make
 * it, the buyer, the whole offer version and the units, as the spec's `saleContentOf` builds them
 * from the sale's terms. The reason is the one fixed code for it, so the ask carries no text of the
 * agent's own beyond the offer's name, summary and what counts as delivery.
 */
export function saleAsk(sale: SaleContent): ApprovalAsk {
  if (saleContentProblem(sale))
    throw new RangeError("The sale can't be asked about: message.invalid")
  return { kind: 'sale', terms: sale, reason: 'sale_needs_person' }
}

/**
 * A change to the agent's mandate as the SDK asks for it, each value as the agent wants it after
 * the change, with one line of the agent's own for each. `test_sellers` in place of a list of
 * suppliers to add is expanded by the SDK to every test seller the sandbox lists.
 */
export interface MandateChangeInput {
  suppliers?: { add: readonly string[] | 'test_sellers'; remove: readonly string[] }
  categories?: readonly SetupCategory[]
  capPerCommitment?: bigint
  capOpenReserves?: bigint
  /** Null asks that the mandate hold no limit over a period. */
  pricePeriodLimit?: PricePeriodLimit | null
  /** The price it asks a person above. Null asks that the mandate ask about no price. */
  approvalAbovePrice?: bigint | null
  expiry?: bigint
  reasons: MandateChangeReasons
}

/** A change with the suppliers it adds named, as the ask carries it. */
export type NamedMandateChange = Omit<MandateChangeInput, 'suppliers'> & {
  suppliers?: { add: readonly string[]; remove: readonly string[] }
}

/**
 * A change with `test_sellers` in place of the suppliers to add expanded to every test seller the
 * sandbox lists, which `sellers` holds as `sandboxTestSellers` read it. It refuses `test_sellers`
 * where the sandbox lists none, and leaves a change that names its suppliers as it is.
 */
export function namedChange(
  change: MandateChangeInput,
  sellers: SandboxTestSellers | null,
): NamedMandateChange {
  const { suppliers, ...rest } = change
  if (!suppliers) return rest
  if (suppliers.add !== 'test_sellers')
    return { ...rest, suppliers: { ...suppliers, add: suppliers.add } }
  if (!sellers?.listed)
    throw new RangeError('The sandbox lists no test sellers, so there are none to add')
  return {
    ...rest,
    suppliers: { add: sellers.sellers.map((s) => s.businessId), remove: suppliers.remove },
  }
}

/** A change the SDK refused before sending, since Avow would refuse it for the same reason. */
export class MandateChangeRefused extends Error {
  readonly reason: SetupProblem['code']
  constructor(problem: SetupProblem) {
    super(
      `Avow would refuse this change, so it wasn't asked for. ${problem.detail}. Ask for a limit within it, from what your person or the task needs. Above it, your business's administrator signs a new mandate in the console.`,
    )
    this.name = 'MandateChangeRefused'
    this.reason = problem.code
  }
}

/**
 * The ask for one change to the agent's mandate, from the mandate it holds now. Each value the
 * change replaces is read from that mandate, since Avow takes an ask only when it matches where the
 * agent stands, and a value asked for that's the one the mandate holds already is left out. It
 * refuses a change the spec won't read or that can't apply, and throws `MandateChangeRefused` for
 * one that widens a limit past the deployment's ceilings, which a change is held to as a setup is,
 * before anything is sent. A change that narrows a limit is never held to a ceiling.
 */
export function mandateChangeAsk(
  current: Mandate,
  c: NamedMandateChange,
  at: { now: bigint; ceilings: SetupCeilings },
): ApprovalAsk {
  const { now } = at
  const period = current.pricePeriodLimit ?? null
  const add = c.suppliers ? c.suppliers.add.filter((s) => !current.suppliers.includes(s)) : []
  const remove = c.suppliers?.remove ?? []
  const changed = <T>(from: T, to: T | undefined, same: (a: T, b: T) => boolean) =>
    to === undefined || same(from, to) ? undefined : { from, to }
  const terms = {
    ...(add.length + remove.length > 0 ? { suppliers: { add, remove } } : {}),
    ...wrap(
      'categories',
      changed<readonly string[]>(current.categories, c.categories, sameEntries),
    ),
    ...wrap('capPerCommitment', changed(current.capPerCommitment, c.capPerCommitment, Object.is)),
    ...wrap('capOpenReserves', changed(current.capOpenReserves, c.capOpenReserves, Object.is)),
    ...wrap('pricePeriodLimit', changed(period, c.pricePeriodLimit, samePeriodLimit)),
    ...wrap(
      'approvalAbovePrice',
      changed<bigint | null>(current.approvalAbovePrice ?? null, c.approvalAbovePrice, Object.is),
    ),
    ...wrap('expiry', changed(current.expiry, c.expiry, Object.is)),
  }
  const reasons = Object.fromEntries(
    MANDATE_CHANGE_FIELDS.filter((f) => f in terms).map((f) => [f, c.reasons[f]]),
  )
  const read = mandateChangeTermsJson.safeParse(toWire({ ...terms, reasons }))
  if (!read.success) {
    throw new RangeError(
      `The change can't be asked for, since ${read.error.issues[0]?.message ?? 'the spec refuses it'}`,
    )
  }
  const problem = mandateChangeProblem(current, read.data, now)
  if (problem) throw new RangeError(`The change can't be asked for. ${problem}`)
  const over = mandateChangeCeilingProblem(current, read.data, at)
  if (over) throw new MandateChangeRefused(over)
  return { kind: 'mandate_change', terms: read.data, reason: 'other_limits' }
}

/** A field of the change under its name, or nothing when it isn't changed. */
const wrap = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }

const CHANGE_LABELS: Record<MandateChangeField, string> = {
  suppliers: 'Suppliers',
  categories: 'Commits to',
  capPerCommitment: 'Most per commitment',
  capOpenReserves: 'Most reserved at once',
  pricePeriodLimit: 'Most over a period',
  approvalAbovePrice: 'Asks you before a booking',
  expiry: 'Ends',
}

const periodWords = (p: PricePeriodLimit | null) =>
  p === null ? 'No limit' : `${formatUsd(p.amount)} over ${formatPeriod(p.period)}`

const askWords = (price: bigint | null) =>
  price === null ? 'Never' : `Price or reserve above ${formatUsd(price)}, held by the SDK and Avow`

const day = (at: bigint) => new Date(Number(at) * 1000).toISOString().slice(0, 10)

/**
 * The rows a change to a mandate shows: each change with the value it replaces beside the value
 * asked for, then the agent's reason for it in quotes, as the agent's own words.
 */
export function mandateChangeRows(t: MandateChangeTerms): ChangeRow[] {
  const rows: ChangeRow[] = []
  const why = (f: MandateChangeField) => {
    const reason = t.reasons[f]
    if (reason !== undefined) rows.push({ label: "The agent's reason", value: quotedText(reason) })
  }
  for (const f of MANDATE_CHANGE_FIELDS) {
    const label = CHANGE_LABELS[f]
    if (f === 'suppliers' && t.suppliers) {
      if (t.suppliers.add.length > 0)
        rows.push({ label: 'Suppliers added', value: t.suppliers.add.join(', ') })
      if (t.suppliers.remove.length > 0) {
        rows.push({ label: 'Suppliers removed', value: t.suppliers.remove.join(', ') })
      }
    } else if (f === 'categories' && t.categories) {
      rows.push({
        label,
        before: t.categories.from.join(', ') || 'Any',
        after: t.categories.to.join(', '),
      })
    } else if (f === 'capPerCommitment' && t.capPerCommitment) {
      rows.push({
        label,
        before: formatUsd(t.capPerCommitment.from),
        after: formatUsd(t.capPerCommitment.to),
      })
    } else if (f === 'capOpenReserves' && t.capOpenReserves) {
      rows.push({
        label,
        before: formatUsd(t.capOpenReserves.from),
        after: formatUsd(t.capOpenReserves.to),
      })
    } else if (f === 'pricePeriodLimit' && t.pricePeriodLimit) {
      rows.push({
        label,
        before: periodWords(t.pricePeriodLimit.from),
        after: periodWords(t.pricePeriodLimit.to),
      })
    } else if (f === 'approvalAbovePrice' && t.approvalAbovePrice) {
      rows.push({
        label,
        before: askWords(t.approvalAbovePrice.from),
        after: askWords(t.approvalAbovePrice.to),
      })
    } else if (f === 'expiry' && t.expiry) {
      rows.push({ label, before: day(t.expiry.from), after: day(t.expiry.to) })
    } else continue
    why(f)
  }
  return rows
}

/**
 * One row a request's card shows. A change sets a value that stands now beside the one asked for.
 * A request that changes nothing that stood before, such as one sale, states each fact once.
 */
export type ChangeRow =
  | { label: string; before: string; after: string }
  | { label: string; value: string }

/** What a request asks for, in words any card or page can show the same way. */
export interface ChangeWords {
  title: string
  rows: ChangeRow[]
}

const LIMIT_LABELS = {
  per_commitment: 'Most per commitment',
  open_reserves: 'Most reserved at once',
} as const

/**
 * What a request changes, with each value as it stands now beside the value asked for. A request
 * for agent authority has no rows, since the administrator sets its limits when approving. A
 * request for a seller's mandate has a row for every limit it would set, and says only whether
 * each replaces one signed before, since the request carries the earlier mandate's hash alone.
 * Nothing enforces a seller's mandate yet, and a card that shows these before Avow does says so.
 */
export function changeWords(request: ApprovalRequest): ChangeWords {
  switch (request.kind) {
    case 'agent_authority':
      return { title: `Connect ${quotedText(request.terms.label)}`, rows: [] }
    case 'raise_limit':
      return {
        title: 'Raise a limit',
        rows: [
          {
            label: LIMIT_LABELS[request.terms.limit],
            before: formatUsd(request.terms.from),
            after: formatUsd(request.terms.to),
          },
        ],
      }
    case 'name_supplier':
      return {
        title: 'Name a supplier',
        rows: [{ label: 'Supplier', before: 'Not named', after: request.terms.supplier }],
      }
    case 'mandate_change':
      return { title: "Change the agent's mandate", rows: mandateChangeRows(request.terms) }
    case 'open_mode':
      return {
        title: 'Open the lock to listed suppliers',
        rows: [
          {
            label: 'Most held with listed suppliers at once',
            before: request.basis.openCap === 0n ? 'Closed' : formatUsd(request.basis.openCap),
            after: formatUsd(request.terms.cap),
          },
        ],
      }
    case 'sale':
      // One sale, good once. It changes no limit, and every limit of the mandate still holds it.
      return {
        title: 'Approve one sale',
        rows: saleWords(request.terms),
      }
    case 'booking':
      // One booking, funded once. It changes no limit, since every limit held it before the
      // mandate's rule handed it to a person. Its rows read in UTC, as they stood when it was asked.
      return {
        title: 'Approve one booking',
        rows: [
          { label: 'Approves', value: BOOKING_APPROVAL_WORDS },
          ...termsRows(request.terms.terms, 'UTC', {
            supplier: request.terms.supplier,
            now: request.requestedAt,
          }),
        ],
      }
    case 'setup':
      // A setup sets no limit that stood before, so each row states a fact once.
      return {
        title: `Set up ${setupNameWords(shownSetupName(request))}`,
        rows: setupWords(request),
      }
    case 'seller_mandate': {
      const first = request.basis.sellerMandate === null
      const before = first ? 'Not set' : 'Set by the mandate this replaces'
      return {
        title: first ? 'Let the agent sell' : 'Change what the agent may sell',
        rows: sellerMandateWords(request.terms).map(({ label, value }) => ({
          label,
          before,
          after: value,
        })),
      }
    }
  }
}

const readRequest = (json: unknown) => parseApprovalRequest(json)

/**
 * Asks the agent's business for a change to its authority, signed with the agent's own key. It
 * asks and nothing more: only the business's administrator decides, with their passkey, on the
 * page the link opens. Asking again while the same request waits answers with that request.
 */
export async function askForChange(c: RequestContext, ask: ApprovalAsk): Promise<AskedChange> {
  const send = avowRequests({
    baseUrl: c.apiUrl,
    key: agentRequestKey(c.agentKey),
    fetch: c.send,
  })
  const request = await send({
    domain: c.domain,
    path: SANDBOX_PATHS.approvalRequests,
    body: ask,
    read: readRequest,
  })
  return { request, link: approvalRequestLink(request.id) }
}

/** Where one of the agent's own requests stands, as Avow holds it. */
export async function readOwnRequest(c: RequestContext, id: string): Promise<AskedChange> {
  const send = avowRequests({
    baseUrl: c.apiUrl,
    key: agentRequestKey(c.agentKey),
    retryFor: 10n,
    fetch: c.send,
  })
  const request = await send({
    domain: c.domain,
    path: SANDBOX_PATHS.approvalRequest(id),
    body: {},
    read: readRequest,
  })
  return { request, link: approvalRequestLink(request.id) }
}

/**
 * Whether the agent can act on what it asked for. For a change, approved isn't enough, since the
 * change still has to land, and only an active request is. One sale or one booking has no change
 * to land, so it can be made while its request is approved, and an active one was made already.
 */
export const isUsable = (request: ApprovalRequest): boolean =>
  request.status.state ===
  (request.kind === 'sale' || request.kind === 'booking' ? 'approved' : 'active')

/** Whether a request has stopped moving, so reading it again won't change it. */
export const hasSettled = (request: ApprovalRequest): boolean =>
  isApprovalFinal(request.status.state)

/** One row of a change in a line of text, as a tool's answer or a terminal says it. */
export const changeRowText = (r: ChangeRow): string =>
  'value' in r ? `${r.label} ${r.value}` : `${r.label} from ${r.before} to ${r.after}`

/**
 * Reads one of the agent's own requests until the agent can act on it, it settles or the signal
 * stops it, and answers with where it stood last. `first` is where it stood when it was asked,
 * judged before any read, and `onRead` sees every state the request is found in, that one first.
 */
export async function awaitRequest(o: {
  read: () => Promise<AskedChange>
  first?: AskedChange
  /** Waits between reads. */
  pause: () => Promise<void>
  onRead?: (asked: AskedChange) => void
  signal?: AbortSignal
}): Promise<AskedChange> {
  let asked = o.first ?? (await o.read())
  for (;;) {
    o.onRead?.(asked)
    const { request } = asked
    if (hasSettled(request) || isUsable(request) || o.signal?.aborted) return asked
    await o.pause()
    if (o.signal?.aborted) return asked
    asked = await o.read()
  }
}

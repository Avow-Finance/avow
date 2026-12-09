import {
  describeReason,
  formatUsd,
  quotedText,
  refusalSentence,
  type ServiceOrder,
} from '@avow-finance/spec'
import type { ServiceBuyOutcome, ServiceBuyStep, WantOutcome } from '../sandbox/services.js'
import { sandboxServices } from '../sandbox/services.js'
import { setUpAvow, setupLinkWaitsSentence } from '../sandbox/setup-request.js'
import { loadAgentItem } from '../sandbox/store.js'
import { fromDollars } from '../sandbox/terms.js'
import {
  type PassedOver,
  type Want,
  type WantCandidate,
  type WantChange,
  type WantChoice,
  type WantReceipt,
  type WantRefusal,
  wantReceipt,
} from '../sandbox/want.js'
import { proposeForWant } from '../sandbox/want-setup.js'
import { iso, readSearchInput, STRANGERS_WORDS } from './offer-search.js'
import { fileStore } from './platform.js'
import { orderLink, orderSentence, outcomeSentence, span } from './services.js'
import { changeSaid } from './try-ask.js'
import { approvesWords, readWantDraft, unproposedLines } from './want-setup.js'

/**
 * What `want` says, from the MCP server and from `avow-sandbox want`, and how both read a want. A
 * person says "I want 4 test GPU hours by tomorrow, no more than $20", the model or the developer
 * turns it into four fields, and the SDK's `want` finds, checks and books. The words here only read
 * the fields and say what came back.
 */

/** A want's fields, as the MCP tool takes them. Each is the person's, and none has a default. */
export interface WantInput {
  what?: unknown
  quantity?: unknown
  deliver_by?: unknown
  max_total?: unknown
}

/** Every field a want needs, in the order an answer names the missing ones. */
export const WANT_FIELDS = ['what', 'quantity', 'deliver_by', 'max_total'] as const

/** What each field is, in the words an answer asks the person with. */
const FIELD_WORDS: Record<(typeof WANT_FIELDS)[number], string> = {
  what: 'what they want',
  quantity: 'how many units',
  deliver_by: 'the latest delivery they accept',
  max_total: 'the most they pay in total',
}

/** An exact time with its offset, so "by Friday" can't be read in the wrong zone. */
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * A want read from its fields at `now`, or why it can't be. A field left out is named, so the
 * agent asks its person for that one alone. The rest is held to the rules a search of Avow's
 * directory is held to, and the delivery has to be an exact time with its offset, after now.
 */
export function readWantInput(input: WantInput, now: bigint): Want | { error: string } {
  const missing = WANT_FIELDS.filter((f) => input[f] === undefined || input[f] === null)
  if (missing.length > 0) {
    return {
      error: `Ask your person for ${missing.map((f) => FIELD_WORDS[f]).join(' and ')}, then call want again with ${missing.join(', ')}. Nothing was booked.`,
    }
  }
  const { what, deliver_by: deliverBy } = input
  if (typeof what !== 'string' || what.trim() === '') {
    return { error: 'what is the words for what your person wants, such as test GPU hour.' }
  }
  if (typeof deliverBy !== 'string' || !EXACT_TIME.test(deliverBy)) {
    return {
      error:
        'deliver_by is an exact time with its offset, such as 2026-12-11T17:00:00+09:00, so turn "by Friday" into the time your person means in their zone.',
    }
  }
  const read = readSearchInput({
    query: what,
    budget: input.max_total,
    kind: 'service',
    quantity: input.quantity,
    deliver_by: deliverBy,
  })
  if ('error' in read) return read
  if (read.deliverBy === null || read.deliverBy === undefined || read.deliverBy <= now) {
    return { error: 'deliver_by has to be later than now.' }
  }
  return {
    what: what.trim(),
    quantity: read.quantity ?? 1,
    deliverBy: read.deliverBy,
    maxTotal: read.budget,
  }
}

/** The flags `avow-sandbox want` takes, each with the field it sets. */
const WANT_FLAGS: Record<string, [keyof WantInput, 'text' | 'number']> = {
  '--what': ['what', 'text'],
  '--quantity': ['quantity', 'number'],
  '--by': ['deliver_by', 'text'],
  '--max-total': ['max_total', 'number'],
}

/** A want read from `avow-sandbox want`'s flags, or why it can't run. */
export function readWantArgs(args: readonly string[], now: bigint): Want | { error: string } {
  const input: WantInput = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const known = Object.hasOwn(WANT_FLAGS, flag) ? WANT_FLAGS[flag] : undefined
    if (!known) return { error: `want doesn't take ${flag}` }
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    if (known[1] === 'number' && !/^[0-9]+(\.[0-9]+)?$/.test(value)) {
      return { error: `${flag} takes a number` }
    }
    input[known[0]] = known[1] === 'number' ? Number(value) : value
  }
  const read = readWantInput(input, now)
  if ('error' in read && WANT_FIELDS.some((f) => input[f] === undefined)) {
    return { error: 'want needs --what, --quantity, --by and --max-total' }
  }
  return read
}

const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`

/**
 * Who sells an offer, as every answer names it. A test seller is a test business, and any other
 * seller is a sandbox business no check has verified, whose name is its own words in quotes.
 */
export function sellerWords(c: WantCandidate): string {
  return c.testBusiness
    ? `${c.supplier.name} (${c.version.supplier})`
    : `sandbox business ${quotedText(c.supplier.name)} (${c.version.supplier}), which no check has verified`
}

/** One fitting offer as a sentence, with its price, its reserve and when it delivers. */
export function candidateWords(c: WantCandidate, quantity: number): string {
  return `${units(quantity)} of ${quotedText(c.version.item.name)} from ${sellerWords(c)} costs ${formatUsd(c.quote.total)} and reserves ${formatUsd(c.quote.reserve)}, with delivery due by ${iso(c.deliverBy)} if booked when it was found.`
}

/** A refusal in plain words, with its amounts when the check had them. */
function refusalWords(r: WantRefusal): string {
  return r.amounts
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts })
    : `${describeReason(r.code)}.`
}

/** What the administrator would do to let a refused offer through, in a few words. */
export function wantChangeSaid(c: WantChange): string {
  switch (c.kind) {
    case 'name_supplier':
    case 'raise_limit':
      return changeSaid(c)
    case 'allow_category':
      return 'add services to what your agent may commit to'
    case 'raise_price_limit':
      return `raise the price limit for one commitment to ${formatUsd(fromDollars(c.to))}, a limit the SDK's check and Avow's API hold your agent to`
    case 'raise_price_period_limit':
      return `raise the limit on prices committed over the mandate's period to ${formatUsd(fromDollars(c.to))}, a limit the SDK's check and Avow's API hold your agent to`
    case 'raise_payment_limit':
      return `raise the mandate's payment limit to ${formatUsd(fromDollars(c.to))}`
    case 'extend_mandate':
      return `sign a mandate that lasts until at least ${iso(c.until)}`
  }
}

/** How many better fits the mandate refused before the one booked, when any were. */
function passedOverWords(passed: readonly PassedOver[]): string[] {
  if (passed.length === 0) return []
  return [
    `Your mandate refused ${passed.length === 1 ? 'a cheaper or sooner fit' : `${passed.length} cheaper or sooner fits`} first, so this is the best that passed.`,
  ]
}

/**
 * How to cancel or dispute what was booked. The agent's key can't cancel on the lock, so the
 * business does, and a charge the business disputes is contested on its own lock, which pauses the
 * charge for a ruling.
 */
export function cancelAndDisputeWords(r: WantReceipt): string[] {
  const charges = [
    r.lateCancellation > 0n
      ? `a late cancellation can be charged up to ${formatUsd(r.lateCancellation)} of the reserve`
      : null,
    r.noShow > 0n ? `a no-show up to ${formatUsd(r.noShow)}` : null,
  ].filter((c): c is string => c !== null)
  return [
    `To cancel, your person cancels from your business before ${iso(r.freeCancelBy)} and the whole reserve comes back. Your agent's key can't cancel on the lock.${charges.length ? ` After that, ${charges.join(', and ')}.` : ''}`,
    `If the seller reports a charge your business disputes, the business contests it on its own lock within ${span(r.contestWindow)} of Avow confirming it, which pauses the charge for a ruling. With nothing charged, the reserve comes back at ${iso(r.releaseDate)}.`,
  ]
}

/** What a want booked, with the reserve first, then what, from whom, the proof and the way out. */
export function bookedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
): string[] {
  const r = wantReceipt(order)
  if (!r) return [orderSentence(order)]
  const link = orderLink(order)
  return [
    `Reserved ${formatUsd(r.reserve)} in your business's lock for ${sellerWords(choice.candidate)}.`,
    `Bought ${units(r.quantity)} of ${quotedText(r.item)} for ${formatUsd(r.price)}, ${formatUsd(r.unitPrice)} a unit, with delivery due by ${iso(r.deliverBy)}. The price is paid outside the lock, by the route the offer names, and the reserve backs only the charges below.`,
    order.status === 'accepted'
      ? 'The seller accepted on the lock, so the commitment stands.'
      : `The seller has until ${iso(r.acceptBy)} to accept on the lock, and the reserve comes back if it doesn't.`,
    ...(link ? [`Anyone can check the commitment at ${link}`] : []),
    ...cancelAndDisputeWords(r),
    ...passedOverWords(choice.passedOver),
    STRANGERS_WORDS,
  ]
}

/** What a want says when nothing was sent: what needs approval, what was refused, or no fit. */
export function unsentLines(choice: Exclude<WantChoice, { kind: 'book' }>, want: Want): string[] {
  switch (choice.kind) {
    case 'needs_approval': {
      const { best } = choice
      return [
        `Needs approval. The best fit is this. ${candidateWords(best.candidate, want.quantity)}`,
        `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
        `To book it, your business's administrator would have to ${wantChangeSaid(best.change)}. Nothing was booked and nothing was asked, so tell your person.`,
        STRANGERS_WORDS,
      ]
    }
    case 'refused': {
      const { best } = choice
      return [
        `${candidateWords(best.candidate, want.quantity)}`,
        `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
        `No change your business's administrator approves lifts that${choice.passedOver.length > 1 ? `, for this or the ${choice.passedOver.length - 1} other fit${choice.passedOver.length === 2 ? '' : 's'} checked` : ''}. Nothing was booked.`,
        STRANGERS_WORDS,
      ]
    }
    case 'no_fit':
      return [
        `No standing offer fits ${units(want.quantity)} of ${quotedText(want.what)} delivered by ${iso(want.deliverBy)} for at most ${formatUsd(want.maxTotal)} in total. Nothing was booked.`,
        ...(choice.listed
          ? []
          : ["This sandbox's directory listed nothing, so only test sellers were read."]),
        ...(choice.testSellers ? [] : ['This sandbox lists no test sellers.']),
        'Fewer units, a later delivery, a higher total or other words may find one.',
      ]
  }
}

/** What a want says once it chose an offer and its order ended without a funded reserve. */
export function unfundedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  outcome: ServiceBuyOutcome,
): string[] {
  return [
    `Ordered ${units(choice.terms.subject.quantity)} of ${quotedText(choice.candidate.version.item.name)} from ${sellerWords(choice.candidate)}.`,
    outcomeSentence(outcome),
  ]
}

/** The facts a want's answer carries as JSON, the same as its text says. */
export function wantFacts(choice: WantChoice, order: ServiceOrder | null): Record<string, unknown> {
  const candidate = (c: WantCandidate) => ({
    offer: c.id,
    item: c.version.item.name,
    supplier: c.version.supplier,
    supplierName: c.supplier.name,
    testBusiness: c.testBusiness,
    price: Number(c.quote.total) / 1_000_000,
    reserve: Number(c.quote.reserve) / 1_000_000,
    deliverBy: Number(c.deliverBy),
  })
  const passed = (p: PassedOver) => ({
    ...candidate(p.candidate),
    refusal: { code: p.refusal.code, layer: p.refusal.layer },
    change: p.change && {
      ...p.change,
      ...('until' in p.change ? { until: Number(p.change.until) } : {}),
    },
  })
  if (choice.kind === 'no_fit') return { status: 'no_fit', listed: choice.listed }
  if (choice.kind !== 'book') {
    return {
      status: choice.kind,
      best: passed(choice.best),
      passedOver: choice.passedOver.map(passed),
    }
  }
  const r = order ? wantReceipt(order) : null
  return {
    status: r ? 'booked' : 'ordered',
    chosen: candidate(choice.candidate),
    passedOver: choice.passedOver.map(passed),
    order: order?.orderId ?? null,
    orderStatus: order?.status ?? null,
    reserved: r && Number(r.reserve) / 1_000_000,
    price: r && Number(r.price) / 1_000_000,
    freeCancelBy: r && Number(r.freeCancelBy),
    link: order ? orderLink(order) : null,
  }
}

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

/** What `avow-sandbox want` prints at each step of its order. */
const stepLine = (step: ServiceBuyStep): string =>
  step.step === 'ordered' || step.step === 'ordered_again'
    ? orderSentence(step.order)
    : step.step === 'quoted'
      ? 'Quoted. Checking the terms against the order.'
      : step.step === 'reserved'
        ? 'Funded. Waiting for the seller to accept.'
        : 'Accepted.'

/** What a want came to, as `avow-sandbox want` prints it at the end. */
export function wantOutcomeLines(outcome: WantOutcome, want: Want): string[] {
  if (outcome.kind !== 'booked') return unsentLines(outcome, want)
  const { choice } = outcome
  return outcome.outcome.ok || wantReceipt(outcome.outcome.order)
    ? bookedLines(choice, outcome.outcome.order)
    : unfundedLines(choice, outcome.outcome)
}

/** The flags a want with no business drafts its setup from, apart from the want's own. */
const SETUP_FLAGS: Record<string, 'business_name' | 'country' | 'name'> = {
  '--business': 'business_name',
  '--country': 'country',
  '--name': 'name',
}

/** `avow-sandbox want`'s arguments split into the want's flags and the setup's draft. */
export function splitSetupFlags(
  args: readonly string[],
): { rest: string[]; draft: Record<string, string> } | { error: string } {
  const rest: string[] = []
  const draft: Record<string, string> = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    const field = Object.hasOwn(SETUP_FLAGS, flag) ? SETUP_FLAGS[flag] : undefined
    if (!field) {
      rest.push(flag, ...(value === undefined ? [] : [value]))
      continue
    }
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    draft[field] = value
  }
  return { rest, draft }
}

/**
 * Sets a business up for a want from a folder with no agent, printing the link and pairing code and
 * waiting for the person's approval, then answers true once the agent holds its authority, or the
 * lines to print when nothing was proposed.
 */
async function setUpForWant(
  store: ReturnType<typeof fileStore>,
  want: Want,
  args: Record<string, string>,
  signal: AbortSignal,
): Promise<true | string[]> {
  const draft = readWantDraft(args)
  if ('error' in draft) {
    return [
      'This folder has no agent, so want sets a business up first. Give --business <legal name> and --country <two letters>, and --name for this agent if you like.',
    ]
  }
  const choice = await proposeForWant(want, draft)
  if (choice.kind !== 'propose') return unproposedLines(choice, want)
  console.log(`The best fit is this. ${candidateWords(choice.candidate, want.quantity)}`)
  await setUpAvow({
    store,
    proposal: choice.proposal,
    signal,
    onEvent: (event) => {
      if (event.type === 'asked') {
        console.log(
          [
            '',
            `  Pairing code  ${event.pairingCode}`,
            '',
            `Send your person this link. On that page they create the business's passkey and check the page shows the same code. ${approvesWords(choice)}`,
            '',
            `  ${event.link}`,
            '',
            `${setupLinkWaitsSentence(event.earlierLink, event.expiresAt)} The link grants nothing by itself. Waiting for the approval, then this books the want with the mandate check run again first.`,
          ].join('\n'),
        )
      } else if (event.type === 'executing') {
        console.log(
          "Approved. Avow is carrying the setup out, and the agent holds nothing until it's done.",
        )
      } else if (event.type === 'active') {
        console.log(`Set up ${event.businessId}. Picking up the agent's authority.`)
      }
    },
  })
  return true
}

/**
 * `avow-sandbox want --what <words> --quantity <n> --by <time> --max-total <dollars>`. Finds the
 * standing offers that fit, checks them against the agent's mandate and books the best that
 * passes, or says what needs approval. It approves nothing and asks for nothing. From a folder with
 * no agent it takes `--business`, `--country` and `--name`, proposes a setup built from the best
 * test seller's fit, waits for the person's passkey to approve it, and then books the same way.
 */
export async function wantCommand(args: readonly string[]): Promise<void> {
  const split = splitSetupFlags(args)
  if ('error' in split) return fail(split.error)
  const want = readWantArgs(split.rest, BigInt(Math.floor(Date.now() / 1000)))
  if ('error' in want) return fail(want.error)
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const store = fileStore()
  // A folder with no agent sets a business up for the want first, then books it the same way.
  if (!(await loadAgentItem(store))) {
    const ready = await setUpForWant(store, want, split.draft, stop.signal)
    if (ready !== true) return fail(ready.join('\n'))
  }
  const services = await sandboxServices({ store })
  const outcome = await services.want(want, {
    signal: stop.signal,
    onChoice: (choice) =>
      console.log(`Booking. ${candidateWords(choice.candidate, want.quantity)}`),
    onStep: (step) => console.log(stepLine(step)),
  })
  const lines = wantOutcomeLines(outcome, want)
  if (outcome.kind === 'booked' && wantReceipt(outcome.outcome.order)) {
    console.log(lines.join('\n'))
    return
  }
  fail(lines.join('\n'))
}

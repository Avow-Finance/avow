import {
  type AvowDomain,
  canonicalJson,
  offerVersionId,
  SANDBOX_PATHS,
  type SetupAsked,
  sameHex,
  setupAskedWordsJson,
  setupOptionFacts,
  setupReasonJson,
  type ThreadOrder,
  toWire,
  type WantLink,
  type WantPickedBy,
  type WantReport,
  type WantReportOption,
  wantReportJson,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { type AvowRequestConfig, avowRequests } from '../http.js'
import type { NamedMandateChange } from './requests.js'
import { inTurn, readJson, type SandboxStore, write } from './store.js'
import type { Want, WantCandidate, WantChoice, WantRanked } from './want.js'
import type { BookedWant } from './want-setup.js'

/**
 * An agent's report of each want to Avow, which keeps it for the people of its business to
 * read: what was asked, which offers were checked, which was picked and why, as this agent
 * says it. `want-report.ts` in the spec holds its form.
 *
 * It carries the agent's one-line phrasing of the request and the fields read from it, and nothing
 * else the person wrote. A report grants nothing and decides nothing, so nothing here ever throws,
 * holds a booking back or changes what a want answers. Avow refusing one, or a deployment that
 * keeps none, leaves the want as it was.
 */

/** A want's report on its way, and what the want led to. */
export interface WantTrace {
  readonly wantId: string
  /** Names a commitment or a request the want led to, once Avow holds the report. */
  followed(link: WantLink): void
  /** Settles once all that was sent has an answer, or after `SENT_WITHIN`. It never rejects. */
  sent(): Promise<void>
}

/** Sends a report, or answers null for one whose form Avow wouldn't take. */
export type ReportWant = (report: WantReport) => WantTrace | null

/** The longest a finished want waits on its report, in milliseconds. */
const SENT_WITHIN = 5_000

/** Where an agent's reports go, and the key and the lock they're signed with and under. */
type Reach = Pick<AvowRequestConfig, 'baseUrl' | 'key' | 'fetch'> & { domain: AvowDomain }

/** Sends a report or a link, and answers whether Avow took it. It never throws. */
function poster({ domain, ...reach }: Reach): (path: string, body: unknown) => Promise<boolean> {
  const send = avowRequests({ ...reach, retryFor: 5n, attemptTimeout: SENT_WITHIN })
  return (path, body) =>
    send({ domain, path, body, read: () => ({ ok: true, value: true }) }).catch(() => false)
}

/** What names one more thing under a want Avow holds. */
export function wantLinker(c: Reach): (wantId: string, link: WantLink) => Promise<boolean> {
  const post = poster(c)
  return (wantId, link) => post(SANDBOX_PATHS.wantLinks(wantId), link)
}

/** What sends an agent's reports, signed with its own key under its business's lock. */
export function wantReporter(c: Reach): ReportWant {
  const post = poster(c)
  return (report) => {
    if (!wantReportJson.safeParse(toWire(report)).success) return null
    const { wantId } = report
    const reported = post(SANDBOX_PATHS.wants, report)
    let all: Promise<unknown> = reported
    return {
      wantId,
      followed(link) {
        // One at a time after the report, since Avow takes a link only for a want it holds.
        all = all.then(async () => {
          if (await reported) await post(SANDBOX_PATHS.wantLinks(wantId), link)
        })
      },
      sent: async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<void>((done) => {
          timer = setTimeout(done, SENT_WITHIN)
        })
        await Promise.race([all, late])
        clearTimeout(timer)
      },
    }
  }
}

/** The commitment a thread is about, which its opening proposal fixes, as a link. */
export function commitmentOfThread({ thread }: ThreadOrder): WantLink {
  const [opening] = thread.moves
  if (!opening) throw new Error('A thread order holds no proposal')
  return { commitmentId: opening.move.commitmentId }
}

/** The person's ask as a report carries it, with the agent's words for it only where they fit. */
function askedOf(want: Want): SetupAsked {
  const { what, quantity, deliverBy, maxTotal } = want
  const words = setupAskedWordsJson.safeParse(want.words)
  return { what, quantity, deliverBy, maxTotal, ...(words.success ? { words: words.data } : {}) }
}

const candidateOption = (c: WantCandidate): WantReportOption => ({
  offerId: c.id as Hex,
  seller: c.version.supplier,
  item: c.version.item.name,
  total: c.quote.total,
  deliverBy: c.deliverBy,
})

const howOf = (picked: WantRanked | null): WantPickedBy =>
  picked ? { by: picked.by, rule: picked.pick } : { by: 'ranking' }

const PICKED_FOR = {
  cheapest: 'It was the cheapest',
  soonest: 'It delivers soonest',
} as const
const RULE_FROM = {
  asked: ', as you asked',
  preference: ', the way you told me to pick',
  budget_default: '',
} as const

/**
 * Why the agent picked the seller, in one line said to its person and written from the choice it
 * made, as `choice-words.ts` writes the longer one an answer gives. Never by a model.
 */
export function pickedSaid(
  choice: Extract<WantChoice, { kind: 'book' | 'bargain' }>,
  { seller }: Pick<Want, 'seller'> = {},
): string {
  const { picked } = choice
  if (seller !== undefined) {
    return choice.kind === 'bargain'
      ? 'You named this seller, and it was open to bargaining under your budget.'
      : 'You named this seller.'
  }
  const why = picked
    ? `${PICKED_FOR[picked.pick]}${RULE_FROM[picked.by]}`
    : 'It had the lowest total your limits allowed'
  return choice.kind === 'bargain'
    ? `${why}, and it was open to bargaining under your budget.`
    : `${why}.`
}

/**
 * The report of what a want found, under `wantId`. `setup` is the setup that already holds what was
 * asked, for a want carried on from one, so its words are kept once.
 */
export function wantReport(
  wantId: string,
  want: Want,
  choice: WantChoice,
  setup?: string,
): WantReport {
  const chosen = choice.kind === 'book' || choice.kind === 'bargain' ? choice : null
  const refused =
    choice.kind === 'no_fit'
      ? []
      : choice.passedOver.map((p) => ({
          option: candidateOption(p.candidate),
          refused: p.refusal.code,
        }))
  const behind = (chosen?.picked?.behind ?? []).map((c) => ({
    option: candidateOption(c),
    refused: null,
  }))
  const passedOver = [...behind, ...refused]
  const named = passedOver.length + (chosen ? 1 : 0)
  return {
    wantId,
    asked: setup === undefined ? { want: askedOf(want) } : { setup },
    searched: {
      directory: choice.listed !== false,
      testSellers: choice.testSellers !== false,
      fits: Math.max(named, choice.fits ?? 0),
    },
    picked: chosen && {
      option: candidateOption(chosen.candidate),
      how: howOf(chosen.picked),
      said: saidOf(pickedSaid(chosen, want)),
    },
    passedOver,
  }
}

/** A line as a report takes one, or null for a line it wouldn't. */
const saidOf = (line: string): string | null => {
  const read = setupReasonJson.safeParse(line)
  return read.success ? read.data : null
}

const bookedOption = ({ offer, booking }: BookedWant): WantReportOption | null => {
  const { total, deliverBy } = setupOptionFacts(booking)
  if (deliverBy === null) return null
  return {
    offerId: offerVersionId(offer),
    seller: booking.supplier,
    item: offer.item.name,
    total,
    deliverBy,
  }
}

/**
 * The report of a want whose setup its person approved, under the setup's own id, so a booking
 * carried on after a restart is reported once. `offered` holds every booking the setup carried.
 * Where it carried several the person picked one on the page. The folder keeps the offers the setup
 * carried and not how many more fitted, so the report counts those.
 */
export function setupWantReport(
  setup: string,
  want: Pick<Want, 'pick'>,
  booked: BookedWant,
  offered: readonly BookedWant[],
): WantReport | null {
  const option = bookedOption(booked)
  if (!option) return null
  const others = offered.flatMap((o) => {
    if (sameHex(o.booking.commitmentId, booked.booking.commitmentId)) return []
    const passed = bookedOption(o)
    return passed ? [{ option: passed, refused: null }] : []
  })
  const how: WantPickedBy =
    offered.length > 1
      ? { by: 'person' }
      : want.pick
        ? { by: 'asked', rule: want.pick }
        : { by: 'ranking' }
  return {
    wantId: setup,
    asked: { setup },
    searched: { directory: false, testSellers: true, fits: others.length + 1 },
    picked: { option, how, said: null },
    passedOver: others,
  }
}

// The change a refused want would need, kept so the request that asks for it is named under it.

/** A change by what it changes, whatever reasons go with it. */
const changeKey = ({ reasons: _, ...change }: NamedMandateChange): string =>
  canonicalJson(toWire(change))

/** Keeps the change the folder's last refused want found it needs. */
export const keepWantChange = (
  store: SandboxStore,
  wantId: string,
  change: NamedMandateChange,
): Promise<void> =>
  inTurn(store, () => write(store, 'want-change', { wantId, change: changeKey(change) })).catch(
    () => {},
  )

/** The want that found it needs exactly this change, or null when the folder's last one didn't. */
export async function wantOfChange(
  store: SandboxStore,
  change: NamedMandateChange,
): Promise<string | null> {
  const text = await store.read('want-change').catch(() => null)
  if (text === null) return null
  try {
    const kept = readJson(text, 'want-change')
    return kept.change === changeKey(change) && typeof kept.wantId === 'string' ? kept.wantId : null
  } catch {
    return null
  }
}

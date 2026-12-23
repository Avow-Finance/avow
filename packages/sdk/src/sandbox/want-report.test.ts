import {
  dollars,
  isWantId,
  offerVersionId,
  SANDBOX_PATHS,
  type SetupBooking,
  serviceOfferTerms,
  termsHash,
  toWire,
  type WantReport,
  wantReportJson,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { signingRequestKey } from '../http.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { testPing } from '../test/test-sellers.js'
import { memoryStore } from './store.js'
import type { Want, WantCandidate, WantChoice } from './want.js'
import {
  keepWantChange,
  pickedSaid,
  setupWantReport,
  wantOfChange,
  wantReport,
  wantReporter,
} from './want-report.js'
import type { BookedWant } from './want-setup.js'

const WANT_ID = 'ab'.repeat(16)
const SETUP = 'cd'.repeat(16)
const now = 1_800_000_000n
const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: now + 86_400n,
  maxTotal: dollars(400),
  words: '8 H100s for 24 hours by Friday, no more than $400',
}
const fit = (byte: string, total: number, item = 'Test H100 hour'): WantCandidate =>
  ({
    id: `0x${byte.repeat(32)}`,
    version: {
      ...testPing,
      supplier: `sandbox-${byte.repeat(20)}`,
      item: { ...testPing.item, name: item },
    },
    supplier: { name: 'Kestrel, verified by Avow' },
    quote: { total: dollars(total), reserve: dollars(40) },
    deliverBy: now + 3600n,
    testBusiness: true,
  }) as unknown as WantCandidate
const book = (o: Record<string, unknown> = {}) =>
  ({
    kind: 'book',
    listed: true,
    testSellers: true,
    fits: 7,
    candidate: fit('01', 384),
    picked: { pick: 'cheapest', by: 'asked', behind: [fit('02', 396)] },
    passedOver: [
      {
        candidate: fit('03', 360),
        refusal: { code: 'mandate.supplier_not_allowed', layer: 'sdk', amounts: null },
        change: null,
      },
    ],
    ...o,
  }) as unknown as Extract<WantChoice, { kind: 'book' }>

/** Whether Avow's reader takes a report as it goes on the wire. */
const reads = (report: WantReport) => wantReportJson.safeParse(toWire(report)).success

describe("a want's report", () => {
  it('says what was asked, checked and picked, and names each seller by its id alone', () => {
    const report = wantReport(WANT_ID, want, book())
    expect(reads(report)).toBe(true)
    expect(report).toMatchObject({
      asked: { want: { what: 'H100 hour', quantity: 192, words: want.words } },
      searched: { directory: true, testSellers: true, fits: 7 },
      picked: {
        option: { seller: `sandbox-${'01'.repeat(20)}`, total: dollars(384) },
        how: { by: 'asked', rule: 'cheapest' },
        said: 'It was the cheapest, as you asked.',
      },
      passedOver: [
        { option: { total: dollars(396) }, refused: null },
        { option: { total: dollars(360) }, refused: 'mandate.supplier_not_allowed' },
      ],
    })
    expect(JSON.stringify(toWire(report))).not.toContain('Kestrel')
  })

  it("carries the agent's line and the fields alone, and no line Avow wouldn't take", () => {
    const more = { ...want, offsetMinutes: 540, pick: 'cheapest' } as Want
    const asked = wantReport(WANT_ID, more, book()).asked as { want: object }
    expect(Object.keys(asked.want).sort()).toEqual([
      'deliverBy',
      'maxTotal',
      'quantity',
      'what',
      'words',
    ])
    for (const words of ['two\nlines', 'a "quoted" line', 'x'.repeat(161)]) {
      const report = wantReport(WANT_ID, { ...want, words }, book())
      expect(report.asked).toMatchObject({ want: { what: 'H100 hour' } })
      expect(JSON.stringify(toWire(report.asked))).not.toContain('words')
      expect(reads(report)).toBe(true)
    }
  })

  it('names the setup in place of the words it already holds', () => {
    expect(wantReport(WANT_ID, want, book(), SETUP).asked).toEqual({ setup: SETUP })
  })

  it('says nothing was picked when every fit was refused, or none fitted', () => {
    const refused = book({ kind: 'refused', candidate: undefined, picked: undefined })
    expect(wantReport(WANT_ID, want, refused)).toMatchObject({
      picked: null,
      passedOver: [{ refused: 'mandate.supplier_not_allowed' }],
    })
    const none = { kind: 'no_fit', listed: false, testSellers: true } as WantChoice
    const report = wantReport(WANT_ID, want, none)
    expect(report).toMatchObject({
      searched: { directory: false, testSellers: true, fits: 0 },
      picked: null,
      passedOver: [],
    })
    expect(reads(report)).toBe(true)
  })

  it('gives the reason the choice was made on, and no other', () => {
    expect(pickedSaid(book({ picked: null }))).toBe('It had the lowest total your limits allowed.')
    const soonest = { pick: 'soonest', by: 'preference', behind: [] }
    expect(pickedSaid(book({ kind: 'bargain', picked: soonest }))).toBe(
      'It delivers soonest, the way you told me to pick, and it was open to bargaining under your budget.',
    )
  })
})

describe("a setup's report", () => {
  const booked = (byte: string, unitPrice: number): BookedWant => {
    const offer = {
      ...testPing,
      supplier: `sandbox-${byte.repeat(20)}`,
      unitPrice: dollars(unitPrice),
      rules: { ...testPing.rules, maxPerBooking: 2 },
    }
    const terms = serviceOfferTerms(offer, 2, now, {
      arbiter: deployment.arbiter,
      day90SupplierShareBps: deployment.day90SupplierShareBps,
    })
    const salt = `0x${byte.repeat(32)}` as const
    const booking = {
      supplier: offer.supplier,
      payee: LOCK,
      category: 'services',
      commitmentId: salt,
      salt,
      terms,
      termsHash: termsHash(terms, salt),
      reserve: terms.backing.amount,
    } as SetupBooking
    return { offer, quantity: 2, builtAt: now, booking }
  }

  it('says the person picked where the setup carried several, under the setup’s own id', () => {
    const [one, two] = [booked('01', 1), booked('02', 2)]
    const report = setupWantReport(SETUP, want, two, [one, two])
    expect(report).toMatchObject({
      wantId: SETUP,
      asked: { setup: SETUP },
      picked: {
        option: { offerId: offerVersionId(two.offer), total: dollars(4) },
        how: { by: 'person' },
        said: null,
      },
      passedOver: [{ option: { total: dollars(2) }, refused: null }],
    })
    expect(report && reads(report)).toBe(true)
    expect(setupWantReport(SETUP, want, one, [one])?.picked?.how).toEqual({ by: 'ranking' })
    const asked = { ...want, pick: 'soonest' as const }
    const alone = setupWantReport(SETUP, asked, one, [one])
    expect(alone?.picked?.how).toEqual({ by: 'asked', rule: 'soonest' })
  })
})

describe('sending a report', () => {
  const key = signingRequestKey(privateKeyToAccount(generatePrivateKey()))
  const domain = { chainId: deployment.chainId, verifyingContract: LOCK }
  const reporter = (answer: (path: string) => Response | Promise<Response>) => {
    const paths: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      const { pathname } = new URL(String(input))
      paths.push(pathname)
      return answer(pathname)
    }) as typeof globalThis.fetch
    return { paths, send: wantReporter({ baseUrl: deployment.apiUrl, key, domain, fetch }) }
  }
  const taken = () => Response.json({ recorded: true })
  const link = { commitmentId: `0x${'05'.repeat(32)}` } as const

  it('sends the report, then each thing that followed', async () => {
    const { paths, send } = reporter(taken)
    const trace = send(wantReport(WANT_ID, want, book()))
    trace?.followed(link)
    trace?.followed({ requestId: SETUP })
    await trace?.sent()
    const links = SANDBOX_PATHS.wantLinks(WANT_ID)
    expect(paths).toEqual([SANDBOX_PATHS.wants, links, links])
  })

  it('names nothing under a report Avow refused, and never throws', async () => {
    const refuse = () =>
      Response.json(
        { error: { reason: 'request.invalid', message: 'No such route' } },
        { status: 404 },
      )
    const { paths, send } = reporter(refuse)
    const trace = send(wantReport(WANT_ID, want, book()))
    trace?.followed(link)
    await expect(trace?.sent()).resolves.toBeUndefined()
    expect(paths).toEqual([SANDBOX_PATHS.wants])
  })

  it("sends no report whose form Avow wouldn't take", () => {
    const { paths, send } = reporter(taken)
    const odd = book({ candidate: fit('01', 384, 'two\nlines') })
    expect(send(wantReport(WANT_ID, want, odd))).toBeNull()
    expect(paths).toEqual([])
  })
})

describe('the change a want needs', () => {
  it('is known again by what it changes, whatever reason goes with it', async () => {
    const store = memoryStore()
    const change = { capPerCommitment: dollars(80), reasons: { capPerCommitment: 'One reason' } }
    expect(await wantOfChange(store, change)).toBeNull()
    await keepWantChange(store, WANT_ID, change)
    expect(isWantId(WANT_ID)).toBe(true)
    const again = { ...change, reasons: { capPerCommitment: 'Another' } }
    expect(await wantOfChange(store, again)).toBe(WANT_ID)
    expect(await wantOfChange(store, { ...change, capPerCommitment: dollars(90) })).toBeNull()
  })
})

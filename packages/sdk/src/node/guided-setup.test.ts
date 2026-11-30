import {
  type ApprovalRequest,
  dollars,
  JOB_CATEGORY,
  SERVICE_CATEGORY,
  type SellerMandateTerms,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import type { AskedChange } from '../sandbox/requests.js'
import { type SellerTermsAnswers, sellerTermsFor, sellingOf } from '../sandbox/seller-terms.js'
import {
  type GuidedDeps,
  type GuidedInput,
  guidedCommandFor,
  guidedSetup,
  guidedUntilSigned,
  readGuidedInput,
  soldCategory,
} from './guided-setup.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const KEY = `0x${'5e'.repeat(20)}` as Address
const offer: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 4,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
}
const selling = { category: SERVICE_CATEGORY, offer, currency: 'USD' } as const
const whole: GuidedInput = {
  sells: 'item',
  lowest_price: '40',
  most_outstanding: '2000',
  horizon_hours: '48',
  ends: '2029-12-31',
  buyers: 'any',
  decides: 'agent',
}

const request = (state: ApprovalRequest['status']['state']) =>
  ({
    request: {
      id: 'ab'.repeat(16),
      kind: 'seller_mandate',
      expiresAt: NOW + 86_400n,
      status: { state },
    },
    link: 'https://avow.example/a/abab',
  }) as unknown as AskedChange

/** A selling agent's folder as guided setup reads it, with what it was asked to do. */
function folder(o: {
  state?: 'off' | 'missing'
  kept?: { terms?: SellerMandateTerms; asked: AskedChange | null } | null
  published?: ServiceOfferVersion[]
  refuse?: Error
  typed?: (string | null)[]
  input?: GuidedInput
  byName?: boolean
}) {
  const asks: SellerMandateTerms[] = []
  const said: string[] = []
  const asked: string[] = []
  const typed = [...(o.typed ?? [])]
  const published = o.published ?? [offer]
  const deps: GuidedDeps = {
    services: {
      sellerStanding: async () => ({ state: o.state ?? 'missing', notice: '' }),
      keptSellAsk: async () =>
        o.kept
          ? { terms: o.kept.terms ?? ({} as SellerMandateTerms), asked: o.kept.asked, orders: [] }
          : null,
      published: async () => published,
      termsToSell: async (answers: SellerTermsAnswers, category) => {
        const sold = sellingOf(published, category)
        if ('ok' in sold) return sold
        return sellerTermsFor({
          selling: sold,
          signingKey: KEY,
          business: { businessId: SELLER, account: `0x${'ac'.repeat(20)}` as Hex },
          answers,
          now: NOW,
        })
      },
      askToSell: async (terms) => {
        if (o.refuse) throw o.refuse
        asks.push(terms)
        return { ok: true, asked: request('waiting') }
      },
    },
    category: soldCategory(published),
    input: o.input ?? {},
    ask: o.typed
      ? async (question) => {
          asked.push(question)
          return typed.shift() ?? null
        }
      : null,
    log: (line) => said.push(line),
    now: () => NOW,
    byName: o.byName ?? false,
  }
  return { deps, asks, said, asked }
}

describe('guided setup’s answers', () => {
  it('read into the terms’ units, with who decides as a plain choice', () => {
    const read = readGuidedInput({ ...whole, may_bargain: 'lead-time,price' }, selling, NOW)
    expect(read).toEqual({
      ok: true,
      answers: {
        item: 'Transcript',
        minUnitPrice: dollars(40),
        maxOutstanding: dollars(2000),
        maxDeliveryHorizon: 48n * HOUR,
        // The last second of the day named, in UTC.
        expiry: 1_893_455_999n,
        buyers: [],
        approvalRule: { kind: 'never' },
        negotiable: ['unitPrice', 'leadTime'],
      },
    })
    expect(readGuidedInput({ ...whole, decides: 'person' }, selling, NOW)).toMatchObject({
      answers: { approvalRule: { kind: 'always' } },
    })
    expect(readGuidedInput({ ...whole, sells: 'every' }, selling, NOW)).toMatchObject({
      answers: { item: null },
    })
  })

  it('name every answer still missing, and never fill one in', () => {
    expect(readGuidedInput({ lowest_price: '40' }, selling, NOW)).toEqual({
      ok: false,
      missing: ['sells', 'most_outstanding', 'horizon_hours', 'ends', 'buyers', 'decides'],
    })
    // A job sold from no offer has no offer to read, so it asks for what one would fix.
    const job = { category: JOB_CATEGORY, offer: null, currency: 'USD' } as const
    expect(readGuidedInput(whole, job, NOW)).toEqual({
      ok: false,
      missing: ['per_day', 'most_per_order', 'late_cancellation_percent', 'no_show_percent'],
    })
  })

  it('refuse an answer that doesn’t read, with what would', () => {
    for (const [change, said] of [
      [{ lowest_price: 'cheap' }, /lowest price in dollars/],
      [{ ends: '2029-02-31' }, /last day as YYYY-MM-DD/],
      [{ ends: '2020-01-01' }, /today or later/],
      [{ decides: 'whoever' }, /person or agent/],
      [{ sells: 'Other' }, /Type item for "Transcript" alone, or every/],
      [{ may_bargain: 'colour' }, /price, quantity and lead-time/],
    ] as const) {
      const read = readGuidedInput({ ...whole, ...change }, selling, NOW)
      expect('error' in read ? read.error : '', JSON.stringify(change)).toMatch(said)
    }
  })

  it('make the exact command, with the answers given and a place for each one missing', () => {
    expect(guidedCommandFor({ sells: 'item', lowest_price: '40' }, ['ends', 'decides'])).toBe(
      'npx avow-sandbox ask-to-sell --sells "item" --lowest-price "40" --ends <ends> --decides <decides>',
    )
  })
})

describe('guided setup', () => {
  it('does nothing where the deployment holds no seller’s mandates', async () => {
    const { deps, asks, said } = folder({ state: 'off', typed: [] })
    expect(await guidedSetup(deps)).toEqual({ at: 'ready' })
    expect(asks).toEqual([])
    expect(said).toEqual([])
  })

  it('asks each question, again for an answer that doesn’t read, shows the terms and asks once', async () => {
    const typed = ['item', 'cheap', '40', '2000', '48', '2029-12-31', 'any', 'agent', '']
    const { deps, asks, said, asked } = folder({ typed })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asked).toHaveLength(9)
    expect(said.join('\n')).toMatch(/Give the lowest price in dollars/)
    expect(said.join('\n')).toMatch(/The service "Transcript": From \$40 a unit/)
    expect(said.join('\n')).toMatch(/are your answers\..+are what your offer already fixes/)
    expect(said.join('\n')).toMatch(/Send your person this link.+https:\/\/avow\.example/)
    expect(asks).toHaveLength(1)
    expect(asks[0]?.limits[0]).toMatchObject({ item: 'Transcript', minUnitPrice: dollars(40) })
  })

  it('takes flags for the answers, and asks only what they leave out', async () => {
    const { deps, asks, asked } = folder({
      input: { ...whole, decides: undefined },
      typed: ['person', ''],
    })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asked).toHaveLength(2)
    expect(asked[0]).toMatch(/Who decides each sale/)
    expect(asks[0]?.approvalRule).toEqual({ kind: 'always' })
  })

  it('reads an ask the folder kept and never makes it twice', async () => {
    const open = folder({ kept: { asked: request('waiting') }, typed: [] })
    expect(await guidedSetup(open.deps)).toMatchObject({ at: 'open' })
    expect(open.asks).toEqual([])
    expect(open.asked).toEqual([])
    const declined = folder({ kept: { asked: request('declined') }, typed: [] })
    expect(await guidedSetup(declined.deps)).toMatchObject({ at: 'ended' })
    expect(declined.asks).toEqual([])
    expect(declined.said.join('\n')).toMatch(/declined it, so this agent sells nothing/)
  })

  it('asks again after an ask ended only when a person runs it by name', async () => {
    const typed = ['item', '40', '2000', '48', '2029-12-31', 'any', 'agent', '']
    const { deps, asks } = folder({ kept: { asked: request('declined') }, typed, byName: true })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asks).toHaveLength(1)
  })

  it('sends once more the ask whose answer never came back, with no question', async () => {
    const terms = { signingKey: KEY } as SellerMandateTerms
    const { deps, asks, asked } = folder({ kept: { terms, asked: null }, typed: [] })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asks).toEqual([terms])
    expect(asked).toEqual([])
  })

  it('says so and asks nothing more when Avow takes no ask, as within a day of a decline', async () => {
    const refuse = new AvowApiError('Cooling down', {
      status: 409,
      reason: 'approval_request.cooling_down',
      requestId: `0x${'00'.repeat(32)}`,
      definite: true,
    })
    const { deps, said } = folder({ input: whole, refuse })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'refused' })
    expect(said.join('\n')).toMatch(/approval_request\.cooling_down.+nothing asks again by itself/)
  })

  it('names the command for terms written whole where the folder sells more than one thing', async () => {
    const other = { ...offer, item: { ...offer.item, name: 'Summary' } }
    const { deps, asks, said } = folder({ published: [offer, other], typed: [] })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'refused' })
    expect(said.join('\n')).toMatch(/npx avow-sandbox ask-to-sell --terms <file>/)
    expect(asks).toEqual([])
  })

  it('waits for the decision where a command sells one thing, and carries on only once it is signed', async () => {
    for (const [state, ready] of [
      ['active', true],
      ['declined', false],
    ] as const) {
      const { deps, said } = folder({ input: whole })
      const waited: string[] = []
      const signed = await guidedUntilSigned({
        ...deps,
        services: {
          ...deps.services,
          awaitSellRequest: async (id) => {
            waited.push(id)
            return request(state)
          },
        },
      })
      expect(signed, state).toBe(ready)
      expect(waited).toEqual(['ab'.repeat(16)])
      expect(said.join('\n')).toMatch(/Waiting for the decision/)
    }
  })
})

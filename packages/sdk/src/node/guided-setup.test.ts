import {
  type ApprovalRequest,
  dollars,
  JOB_CATEGORY,
  SERVICE_CATEGORY,
  type SellerMandateTerms,
  type ServiceOfferVersion,
  toWire,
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
  guidedNeeds,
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
/** The same offer opening its price and its lead time, from 12 hours to 2 days, to bargaining. */
const bargained: ServiceOfferVersion = {
  ...offer,
  negotiation: { open: ['unitPrice', 'leadTime'], leadTime: { min: 12n * HOUR, max: 48n * HOUR } },
}
const sellingBargained = { category: SERVICE_CATEGORY, offer: bargained, currency: 'USD' } as const
const whole: GuidedInput = {
  sells: 'item',
  lowest_price: '40',
  most_outstanding: '2000',
  horizon_hours: '48',
  ends: '2029-12-31',
  buyers: 'any',
  decides: 'agent',
}

/** The terms an ask the folder kept carries: this item alone, from $40, sold by the agent. */
const KEPT = (() => {
  const made = sellerTermsFor({
    selling,
    signingKey: KEY,
    business: { businessId: SELLER, account: `0x${'ac'.repeat(20)}` as Hex },
    answers: {
      item: 'Transcript',
      minUnitPrice: dollars(40),
      maxOutstanding: dollars(2000),
      maxDeliveryHorizon: 48n * HOUR,
      expiry: 1_893_455_999n,
      buyers: [],
      approvalRule: { kind: 'never' },
    },
    now: NOW,
  })
  if (!made.ok) throw new Error('the answers build terms')
  return made.terms
})()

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
  /** The accept-at price an earlier run kept. */
  priceKept?: bigint
}) {
  const asks: SellerMandateTerms[] = []
  const said: string[] = []
  const asked: string[] = []
  const prices: [string, bigint | null][] = []
  const typed = [...(o.typed ?? [])]
  const published = o.published ?? [offer]
  const deps: GuidedDeps = {
    services: {
      sellerStanding: async () => ({ state: o.state ?? 'missing', notice: '' }),
      keptSellAsk: async () =>
        o.kept ? { terms: o.kept.terms ?? KEPT, asked: o.kept.asked, orders: [] } : null,
      published: async () => published,
      setAcceptAt: async (item, price) => {
        prices.push([item, price])
      },
      keptAcceptAts: async () =>
        o.priceKept === undefined ? [] : [{ item: 'Transcript', acceptAt: o.priceKept }],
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
  return { deps, asks, said, asked, prices }
}

describe('guided setup’s answers', () => {
  it('read into the terms’ units, with who decides as a plain choice', () => {
    const read = readGuidedInput(
      { ...whole, may_bargain: 'lead-time,price' },
      sellingBargained,
      NOW,
    )
    expect(read).toEqual({
      ok: true,
      acceptAt: undefined,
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
    // An offer that opens nothing leaves nothing to bargain over, and no question about it.
    expect(readGuidedInput(whole, selling, NOW)).toMatchObject({ answers: { negotiable: [] } })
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
      [{ may_bargain: 'price' }, /opens no term to bargaining/],
    ] as const) {
      const read = readGuidedInput({ ...whole, ...change }, selling, NOW)
      expect('error' in read ? read.error : '', JSON.stringify(change)).toMatch(said)
    }
    // The answer is yes or no, or the terms the offer opens, and nothing else reads.
    for (const [bargain, said] of [
      ['colour', /Type yes or no\. Your offer opens the price and the lead time to bargaining/],
      ['quantity', /Type yes or no/],
      ['price,quantity', /Type yes or no/],
      // A no, or naming fewer than the offer opens, ends guided setup with why.
      ['no', /keeps any of them fixed stops the agent selling it, so nothing was asked/],
      ['none', /Publish a version of the offer without the terms it may not bargain over/],
      ['price', /keeps any of them fixed/],
    ] as const) {
      const read = readGuidedInput({ ...whole, may_bargain: bargain }, sellingBargained, NOW)
      expect('error' in read ? read.error : '', bargain).toMatch(said)
    }
    expect(readGuidedInput({ ...whole, may_bargain: 'none' }, selling, NOW)).toMatchObject({
      answers: { negotiable: [] },
    })
  })

  it('ask whether the agent may bargain over what the offer opens whenever it opens any, and never assume', () => {
    expect(readGuidedInput(whole, sellingBargained, NOW)).toEqual({
      ok: false,
      missing: ['may_bargain'],
    })
    for (const yes of ['yes', 'Yes', 'price,lead-time']) {
      expect(readGuidedInput({ ...whole, may_bargain: yes }, sellingBargained, NOW)).toMatchObject({
        answers: { negotiable: ['unitPrice', 'leadTime'] },
      })
    }
  })

  it('make the exact command, with the answers given and a place for each one missing', () => {
    // A price given is never printed back, since a terminal's output often goes to a log.
    expect(guidedCommandFor({ sells: 'item', accept_at: '45' }, ['ends'])).toBe(
      'npx avow-sandbox ask-to-sell --sells "item" --accept-at <accept-at> --ends <ends>',
    )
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
    const typed = ['item', 'cheap', '40', '2000', '48', '2029-12-31', 'any', 'agent']
    const { deps, asks, said, asked } = folder({ typed })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    // The offer opens nothing to bargaining, so nothing asks about it and the terms say so.
    expect(asked).toHaveLength(8)
    expect(asked.join('\n')).not.toMatch(/bargain/)
    expect(said.join('\n')).toMatch(
      /opens no term to bargaining, so the agent may bargain over none/,
    )
    expect(asks[0]?.negotiable).toEqual([])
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
      typed: ['person'],
    })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/Who decides each sale/)
    expect(asks[0]?.approvalRule).toEqual({ kind: 'always' })
  })

  it('asks whether the agent may bargain over the terms the offer opens, again until it reads', async () => {
    const { deps, asks, said, asked } = folder({
      published: [bargained],
      input: whole,
      typed: ['', 'quantity', 'yes'],
    })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    // The optional accept-at price is asked last, and nobody typed one.
    expect(asked).toHaveLength(4)
    expect(asked[0]).toMatch(
      /Your offer opens the price and the lead time to bargaining\. May your agent bargain over them\? Type yes or no\./,
    )
    expect(asked[0]).toMatch(/keeps any of them fixed stops the agent selling this offer/)
    expect(said.join('\n')).toMatch(/Type yes or no\. Your offer opens the price and the lead time/)
    expect(said.join('\n')).toMatch(
      /the terms it may bargain over and the end date are your answers/,
    )
    expect(asks[0]?.negotiable).toEqual(['unitPrice', 'leadTime'])
  })

  it('ends at the question when the person says no, with why, and asks nothing', async () => {
    const given = folder({ published: [bargained], input: { ...whole, may_bargain: 'no' } })
    const end = await guidedSetup(given.deps)
    expect(end).toMatchObject({ at: 'refused' })
    expect('why' in end ? end.why : '').toMatch(/so nothing was asked/)
    expect(given.asks).toEqual([])
    // Typed at the question, a no ends it there too, and nothing is asked again.
    const typed = folder({ published: [bargained], input: whole, typed: ['no', 'yes'] })
    expect(await guidedSetup(typed.deps)).toMatchObject({ at: 'refused' })
    expect(typed.asked).toHaveLength(1)
    expect(typed.asks).toEqual([])
  })

  it('asks under a mandate in force only to let the agent bargain, with every other limit as it stands', async () => {
    const current = {
      ...KEPT,
      mandateId: `0x${'00'.repeat(31)}01` as Hex,
      businessId: SELLER,
      account: `0x${'ac'.repeat(20)}` as Address,
      nonce: 1n,
      replaces: null,
    }
    const inForce = (input: GuidedInput, published = [offer]) => {
      const made = folder({ input, byName: true, published })
      made.deps.services.sellerStanding = async () =>
        ({
          state: 'in_force',
          notice: '',
          chain: { current: { signed: { message: current }, hash: `0x${'aa'.repeat(32)}` } },
        }) as unknown as Awaited<ReturnType<GuidedDeps['services']['sellerStanding']>>
      return made
    }
    const one = inForce({ may_bargain: 'lead-time, price' })
    expect(await guidedSetup(one.deps)).toMatchObject({ at: 'open' })
    expect(one.asks).toEqual([{ ...KEPT, negotiable: ['unitPrice', 'leadTime'] }])
    expect(one.said.join('\n')).toMatch(/replaces it, with every other limit as it stands/)
    // A word it doesn't know asks nothing, and neither does naming nothing new.
    const bad = inForce({ may_bargain: 'colour' })
    expect(await guidedSetup(bad.deps)).toMatchObject({ at: 'refused' })
    const none = inForce({ may_bargain: 'none' })
    expect(await guidedSetup(none.deps)).toEqual({ at: 'ready' })
    expect([...bad.asks, ...none.asks]).toEqual([])
    // Yes means exactly the terms the folder's offer opens, here and for a first mandate alike.
    const yes = inForce({ may_bargain: 'yes' }, [bargained])
    expect(await guidedSetup(yes.deps)).toMatchObject({ at: 'open' })
    expect(yes.asks).toEqual([{ ...KEPT, negotiable: ['unitPrice', 'leadTime'] }])
    const nothingOpen = inForce({ may_bargain: 'yes' })
    expect(await guidedSetup(nothingOpen.deps)).toMatchObject({ at: 'refused' })
    expect(nothingOpen.said.join('\n')).toMatch(/yes names none and nothing was asked/)
    expect(nothingOpen.asks).toEqual([])
    // The other answers given beside it aren't used, and guided setup says which.
    const extra = inForce({ may_bargain: 'price', lowest_price: '45', ends: '2030-01-01' })
    expect(await guidedSetup(extra.deps)).toMatchObject({ at: 'open' })
    expect(extra.said.join('\n')).toMatch(/ignored --lowest-price, --ends\. To change those limits/)
    expect(extra.asks).toEqual([{ ...KEPT, negotiable: ['unitPrice'] }])
    // The accept-at price is the folder's own, so it's set by itself and nothing is asked.
    const price = inForce({ accept_at: '45' }, [bargained])
    price.deps.services.sellerStanding = yes.deps.services.sellerStanding
    expect(await guidedSetup(price.deps)).toMatchObject({ at: 'refused' })
    expect(price.said.join()).toMatch(/keeps the price fixed/)
    expect([...price.asks, ...price.prices]).toEqual([])
    // Without the answer, a mandate in force leaves nothing for guided setup to do.
    const plain = inForce(whole)
    expect(await guidedSetup(plain.deps)).toEqual({ at: 'ready' })
    expect(plain.asks).toEqual([])
  })
  it('names the bargaining answer as missing where nobody can type', async () => {
    const { deps, asks } = folder({ published: [bargained], input: whole })
    const end = await guidedSetup(deps)
    expect(end).toMatchObject({ at: 'unanswered' })
    expect('command' in end ? end.command : '').toMatch(/--may-bargain <may-bargain>/)
    expect(asks).toEqual([])
  })

  it('reads an ask the folder kept and never makes it twice', async () => {
    const open = folder({ kept: { asked: request('waiting') }, typed: [] })
    expect(await guidedSetup(open.deps)).toMatchObject({ at: 'open' })
    expect(open.asks).toEqual([])
    expect(open.asked).toEqual([])
    expect(open.said.join('\n')).toMatch(/already waits.+so nothing more was asked/)
    const declined = folder({ kept: { asked: request('declined') }, typed: [] })
    expect(await guidedSetup(declined.deps)).toMatchObject({ at: 'ended' })
    expect(declined.asks).toEqual([])
    expect(declined.said.join('\n')).toMatch(/declined it, so this agent sells nothing/)
  })

  it('says the answers given now were not asked while an ask waits, and shows what the waiting one carries', async () => {
    // Run by name with another lowest price, $45, while the ask for $40 still waits.
    const input = { ...whole, lowest_price: '45' }
    const { deps, asks, said } = folder({
      kept: { asked: request('waiting') },
      input,
      byName: true,
    })
    expect(await guidedSetup(deps)).toMatchObject({ at: 'open' })
    expect(asks).toEqual([])
    const text = said.join('\n')
    expect(text).toMatch(/nothing more was asked and no answer given now was sent/)
    expect(text).toMatch(/The service "Transcript": From \$40 a unit/)
    expect(text).not.toMatch(/\$45/)
    expect(text).toMatch(/your administrator declines it, or it lapses, and then you ask again/)
    expect(text).toMatch(/Send your person this link/)
  })

  it('never says a mandate is in force from an ask the folder kept, while Avow holds none', async () => {
    // The kept ask reads as signed, and Avow still answers that it holds no mandate for the key.
    const kept = { asked: request('active') }
    const found = folder({ kept, typed: [] })
    expect(await guidedSetup(found.deps)).toMatchObject({ at: 'ended' })
    const text = found.said.join('\n')
    expect(text).toMatch(/reads as signed, and Avow holds no seller's mandate.+sells nothing/)
    expect(text).not.toMatch(/is in force/)
    expect(found.asks).toEqual([])
    // A person who runs guided setup by name asks again.
    const typed = ['item', '40', '2000', '48', '2029-12-31', 'any', 'agent', '']
    const named = folder({ kept, typed, byName: true })
    expect(await guidedSetup(named.deps)).toMatchObject({ at: 'open' })
    expect(named.asks).toHaveLength(1)
  })

  it('finds the mandate in force when the signature lands between its two reads', async () => {
    // Guided setup reads the standing first and the kept ask second. The administrator signs
    // between the two, and Avow records the mandate and marks the request active in one step.
    let signed = false
    const reads: string[] = []
    const { deps, said, asks } = folder({ kept: { asked: request('active') }, typed: [] })
    const end = await guidedSetup({
      ...deps,
      services: {
        ...deps.services,
        sellerStanding: async () => {
          reads.push(`standing ${signed ? 'in_force' : 'missing'}`)
          return signed
            ? ({ state: 'in_force', notice: '' } as never)
            : { state: 'missing', notice: '' }
        },
        keptSellAsk: async () => {
          signed = true
          reads.push('kept ask active')
          return { terms: KEPT, asked: request('active'), orders: ['cd'.repeat(16)] }
        },
      },
    })
    // The standing read after the request is the one that counts, so nothing ended.
    expect(reads).toEqual(['standing missing', 'kept ask active', 'standing in_force'])
    expect(end).toEqual({ at: 'ready' })
    expect(said.join('\n')).toMatch(/It is signed, and the seller's mandate is in force/)
    expect(said.join('\n')).not.toMatch(/sells nothing/)
    expect(asks).toEqual([])
  })

  it('refuses a person deciding a job’s sale, in the question and in the answer', async () => {
    const job = { category: JOB_CATEGORY, offer: null, currency: 'USD' } as const
    const unlisted = {
      ...whole,
      sells: 'every',
      per_day: '3',
      most_per_order: '150',
      late_cancellation_percent: '10',
      no_show_percent: '25',
    }
    const refused = readGuidedInput({ ...unlisted, decides: 'person' }, job, NOW)
    expect('error' in refused ? refused.error : '').toMatch(
      /No person can approve a job's sale yet.+person is refused.+Type agent/,
    )
    expect(readGuidedInput(unlisted, job, NOW)).toMatchObject({ ok: true })
    // The question says so before anyone answers it, and typing person is refused with why.
    const typed = ['every', '100', '3', '150', '10', '25', '2000', '48', '2029-12-31', 'any']
    const run = folder({ published: [], typed: [...typed, 'person', 'agent', ''] })
    expect(await guidedSetup(run.deps)).toMatchObject({ at: 'open' })
    expect(run.asked.find((q) => q.startsWith('Who decides each sale'))).toMatch(
      /No person can approve a job's sale yet/,
    )
    expect(run.said.join('\n')).toMatch(/person is refused/)
    expect(run.asks[0]?.approvalRule).toEqual({ kind: 'never' })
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
    // The request reading as signed isn't enough: Avow has to serve the mandate too.
    for (const [state, served, ready, says] of [
      ['active', true, true, /is in force/],
      ['active', false, false, /reads as signed, and Avow holds no seller's mandate/],
      ['declined', false, false, /declined it/],
    ] as const) {
      const { deps, said } = folder({ input: whole })
      const waited: string[] = []
      let decided = false
      const signed = await guidedUntilSigned({
        ...deps,
        services: {
          ...deps.services,
          sellerStanding: async () =>
            decided && served
              ? ({ state: 'in_force', notice: '' } as never)
              : { state: 'missing', notice: '' },
          awaitSellRequest: async (id) => {
            waited.push(id)
            decided = true
            return request(state)
          },
        },
      })
      expect(signed, `${state} ${served}`).toBe(ready)
      expect(waited).toEqual(['ab'.repeat(16)])
      expect(said.join('\n')).toMatch(/Waiting for the decision/)
      expect(said.join('\n')).toMatch(says)
      if (!ready) expect(said.join('\n')).not.toMatch(/is in force/)
    }
  })
})

describe('the accept-at price in guided setup', () => {
  const said = (f: ReturnType<typeof folder>) => f.said.join('\n')
  const answers = { ...whole, may_bargain: 'yes' }

  it('is asked on a terminal as optional, says what leaving it out does, and is kept and never sent', async () => {
    const typed = folder({ published: [bargained], input: answers, typed: ['40', '60', '45'] })
    expect(await guidedSetup(typed.deps)).toMatchObject({ at: 'open' })
    // Under the lowest price or over the listed one is asked again with why.
    expect(typed.asked).toHaveLength(3)
    expect(typed.asked[0]).toMatch(
      /This is optional\. Left out, a price you set before stays.+Press Enter to leave it out: $/,
    )
    expect(said(typed)).toMatch(/has to be above the lowest price/)
    expect(said(typed)).toMatch(/can't be over your listed \$50/)
    expect(typed.prices).toEqual([['Transcript', dollars(45)]])
    expect(JSON.stringify(toWire(typed.asks[0]))).not.toContain('45000000')

    const blank = folder({ published: [bargained], input: answers, typed: [''] })
    expect(await guidedSetup(blank.deps)).toMatchObject({ at: 'open' })
    expect(blank.prices).toEqual([])
    expect(said(blank)).toMatch(/picks its own accept-at price/)
  })

  it('keeps a price set earlier when the question is left out, and says so', async () => {
    const earlier = { published: [bargained], input: answers, priceKept: dollars(45) }
    const blank = folder({ ...earlier, typed: [''] })
    expect(await guidedSetup(blank.deps)).toMatchObject({ at: 'open' })
    expect(blank.prices).toEqual([])
    expect(said(blank)).toMatch(/price you set earlier for "Transcript" stays/)
    expect(said(blank)).not.toContain('$45')
    // Only none goes back to the agent's own pick.
    const none = folder({ ...earlier, typed: ['none'] })
    expect(await guidedSetup(none.deps)).toMatchObject({ at: 'open' })
    expect(none.prices).toEqual([['Transcript', null]])
  })

  it('is set while an ask already waits, and the ask stays as it is', async () => {
    const waits = folder({
      published: [bargained],
      kept: { asked: request('waiting') },
      input: { accept_at: '45' },
    })
    expect(await guidedSetup(waits.deps)).toMatchObject({ at: 'open' })
    expect(waits.prices).toEqual([['Transcript', dollars(45)]])
    expect(waits.asks).toEqual([])
  })

  it('is never missing, is named as optional to a model, and is refused outside its two prices', () => {
    expect(readGuidedInput(answers, sellingBargained, NOW)).toMatchObject({
      ok: true,
      acceptAt: undefined,
    })
    expect(readGuidedInput({ ...answers, accept_at: 'none' }, sellingBargained, NOW)).toMatchObject(
      { ok: true, acceptAt: null },
    )
    expect(readGuidedInput({ ...answers, accept_at: 45 }, sellingBargained, NOW)).toMatchObject({
      ok: true,
      acceptAt: dollars(45),
    })
    for (const accept_at of [39, 60, '-1', 'cheap', 0]) {
      expect(readGuidedInput({ ...answers, accept_at }, sellingBargained, NOW)).toHaveProperty(
        'error',
      )
    }
    // An offer that keeps its price fixed takes none.
    expect(readGuidedInput({ ...whole, accept_at: 45 }, selling, NOW)).toHaveProperty('error')
    const needs = guidedNeeds({}, sellingBargained, ['ends'])
    expect(needs.text).toMatch(/Your person may also give accept_at\. .+This is optional/)
    expect(needs.structured.call.arguments.guided).not.toHaveProperty('accept_at')
    expect(guidedNeeds({}, selling, ['ends']).text).not.toContain('accept_at')
  })
})

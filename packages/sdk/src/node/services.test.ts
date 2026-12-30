import { dollars, offerVersionId, toWire } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { SaleAskOutcome, SellAskOutcome } from '../sandbox/services.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import {
  type AskToSellDeps,
  askToApproveSaleCommand,
  askToSellCommand,
  bookingSentence,
  offerSentences,
  orderedAgainSentence,
  outcomeSentence,
  readAskToSellArgs,
  readDeclineArgs,
  readOfferArgs,
  readOfferInput,
  readPublishArgs,
  readServiceOrderArgs,
  readSharedOffer,
  readTermsText,
} from './services.js'

const asked = {
  name: ' Transcript ',
  summary: 'One hour of audio transcribed into English text',
  price: 50,
  evidence: 'The transcript is delivered to the buyer as a text file',
  late_cancellation_percent: 20,
  no_show_percent: 50,
}

describe("an offer's inputs", () => {
  it('turn dollars, percentages, hours and days into the draft the template takes', () => {
    const draft = readOfferInput({ ...asked, free_cancel_hours: 2, max_per_booking: 10 })
    if ('error' in draft) throw new Error(draft.error)
    expect(draft).toEqual({
      item: { name: 'Transcript', summary: asked.summary },
      currency: 'USD',
      unitPrice: dollars(50),
      rules: {
        evidence: asked.evidence,
        leadTime: 86_400n,
        maxPerBooking: 10,
        dailyCapacity: 10,
        freeCancelWindow: 7_200n,
        lateCancellationBps: 2_000,
        noShowBps: 5_000,
        payment: { route: 'transfer', dueAfterDelivery: 604_800n },
      },
    })
  })

  it('ask for both charges, which set the reserve, and never assume one', () => {
    const { no_show_percent: _, ...oneCharge } = asked
    expect(readOfferInput(oneCharge)).toMatchObject({ error: expect.stringMatching(/both/) })
    expect(readOfferInput({ ...asked, no_show_percent: 120 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, price: 0 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, payment: 'card' })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, lead_hours: '24' })).toHaveProperty('error')
  })

  it('refuse a number the folder could never read back, or one that would be rounded', () => {
    // Each of the first four once published and then made the folder's services file unreadable.
    expect(readOfferInput({ ...asked, lead_hours: 1e17 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, price: 1e80 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, price: 1e305 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, payment_due_days: 1e9 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, late_cancellation_percent: 12.345 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, price: 0.0000001 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, max_per_booking: 1.5 })).toHaveProperty('error')
    expect(readOfferInput({ ...asked, per_day: 0 })).toHaveProperty('error')
    // Halves and cents are exact, so they pass.
    expect(
      readOfferInput({ ...asked, price: 12.5, no_show_percent: 12.5, lead_hours: 0.5 }),
    ).toMatchObject({ unitPrice: 12_500_000n, rules: { noShowBps: 1_250, leadTime: 1_800n } })
  })

  it('open the terms a seller names to bargaining, checked with the spec’s own rule', () => {
    const plain = readOfferInput({ ...asked, free_cancel_hours: 2 })
    if ('error' in plain) throw new Error(plain.error)
    // An offer that opens nothing has no negotiation field at all, so its id never changes.
    expect(plain).not.toHaveProperty('negotiation')
    const none = readOfferInput({ ...asked, free_cancel_hours: 2, bargain: 'none' })
    expect(none).toEqual(plain)
    expect(offerVersionId({ ...(none as typeof plain), supplier: 's' })).toBe(
      offerVersionId({ ...plain, supplier: 's' }),
    )
    expect(
      readOfferInput({
        ...asked,
        free_cancel_hours: 2,
        bargain: 'lead-time, price',
        lead_hours_min: 12,
        lead_hours_max: 72,
      }),
    ).toMatchObject({
      negotiation: { open: ['unitPrice', 'leadTime'], leadTime: { min: 43_200n, max: 259_200n } },
    })
    expect(readOfferInput({ ...asked, bargain: ['quantity'] })).toMatchObject({
      negotiation: { open: ['quantity'], leadTime: null },
    })
  })

  it('refuse terms open to bargaining that the spec refuses, in its own words', () => {
    const lead = { bargain: 'lead-time', lead_hours_min: 12, lead_hours_max: 72 }
    for (const [change, said] of [
      [{ bargain: 'colour' }, /Type none, or any of price, quantity and lead-time/],
      [{ bargain: 'lead-time' }, /shortest and the longest lead time/],
      [{ ...lead, lead_hours_max: undefined }, /shortest and the longest lead time/],
      [{ lead_hours_min: 12, lead_hours_max: 72 }, /opens lead-time to bargaining/],
      [{ bargain: 'none', lead_hours_min: 12 }, /opens lead-time to bargaining/],
      // The spec's own words, from offerNegotiationProblem.
      [{ bargain: 'price', lead_hours_min: 12, lead_hours_max: 72 }, /exactly when the lead time/],
      [{ ...lead, lead_hours_min: 30 }, /holds the offer's own lead time/],
      [{ ...lead, lead_hours_max: 12 }, /holds the offer's own lead time/],
      [{ ...lead, lead_hours_min: 0.1 }, /time to accept/],
      [{ ...lead, free_cancel_hours: 13 }, /outlasts free cancellation/],
    ] as const) {
      const read = readOfferInput({ ...asked, ...change })
      expect('error' in read ? read.error : '', JSON.stringify(change)).toMatch(said)
    }
  })

  it('read from the flags of offer publish', () => {
    expect(
      readPublishArgs(['--name', 'Transcript', '--price', '12.5', '--no-show', '50', '--max', '4']),
    ).toEqual({ name: 'Transcript', price: 12.5, no_show_percent: 50, max_per_booking: 4 })
    expect(readPublishArgs(['--price', 'fifty'])).toEqual({ error: '--price takes a number' })
    expect(
      readPublishArgs([
        '--bargain',
        'price,lead-time',
        '--lead-hours-min',
        '12',
        '--lead-hours-max',
        '72',
      ]),
    ).toEqual({ bargain: 'price,lead-time', lead_hours_min: 12, lead_hours_max: 72 })
    expect(readPublishArgs(['--lead-hours-min', 'soon'])).toEqual({
      error: '--lead-hours-min takes a number',
    })
    expect(readPublishArgs(['--name'])).toEqual({ error: '--name needs a value' })
    expect(readPublishArgs(['--supplier', 'x'])).toHaveProperty('error')
    expect(readPublishArgs(['toString', 'x'])).toHaveProperty('error')
  })
})

describe('an offer in words', () => {
  const draft = readOfferInput({ ...asked, free_cancel_hours: 2, max_per_booking: 10 })
  if ('error' in draft) throw new Error(draft.error)
  const offer = { ...draft, supplier: 'sandbox-seller' }

  it('says every rule that sets what a booking costs and reserves', () => {
    const words = offerSentences(offer).join(' ')
    expect(words).toContain('"Transcript" from sandbox-seller.')
    expect(words).toContain('$50 a unit, up to 10 units a booking, delivered within 1 day')
    expect(words).toContain('20% for cancelling late and 50% for not being there to take delivery')
    expect(words).toContain("the reserve doesn't secure it")
    expect(words).toContain('Cancelling is free for 2 hours after booking.')
    // The words Avow keeps out of product text.
    expect(words).not.toMatch(/bond|coverage|premium|guarantee|escrow|\bclaim/i)
    expect(bookingSentence(offer, 2)).toBe(
      '2 units of "Transcript" from sandbox-seller costs $100 and reserves $50.',
    )
  })

  it("shows its seller's words as words alone, with no link a chat would open", () => {
    const words = 'See [this](https://a.example/b)'
    const said = offerSentences({
      ...offer,
      item: { ...offer.item, name: words, summary: words },
      rules: { ...offer.rules, evidence: words },
    }).join(' ')
    expect(said.match(/\[this\]\[U\+0028\]/g)).toHaveLength(3)
    expect(said).not.toMatch(/\]\(|:\/\//)
  })

  it('says which terms are open to bargaining and their bounds, and that orders book at the listed terms', () => {
    // An offer that opens nothing says nothing about bargaining.
    expect(offerSentences(offer).join(' ')).not.toMatch(/bargain/)
    const words = offerSentences({
      ...offer,
      negotiation: {
        open: ['unitPrice', 'quantity', 'leadTime'],
        leadTime: { min: 12n * 3600n, max: 72n * 3600n },
      },
    }).join(' ')
    expect(words).toContain(
      'It opens the price, the quantity and the lead time to bargaining. A bargained price is never above the listed $50, a bargained quantity stays from 1 to 10 units and a bargained lead time stays from 12 hours to 3 days.',
    )
    expect(words).toContain('An order books at the listed terms')
    expect(words).toContain('opening a thread order with negotiate')
    expect(words).not.toMatch(/bond|coverage|premium|guarantee|escrow|\bclaim|—/i)
    expect(
      offerSentences({ ...offer, negotiation: { open: ['unitPrice'], leadTime: null } }).join(' '),
    ).toContain(
      'It opens the price to bargaining. A bargained price is never above the listed $50.',
    )
  })

  it('states a spec, each value in quotes, and says nothing of one for an offer without it', () => {
    expect(offerSentences(offer).join(' ')).not.toMatch(/spec/)
    const words = offerSentences({
      ...offer,
      spec: { region: 'us-east', gpu: 'H100-80GB' },
    }).join(' ')
    expect(words).toContain('Its spec is gpu "H100-80GB", region "us-east"')
    expect(words).not.toMatch(/—/)
  })

  it('says every rule that sets what a job costs and reserves, for a job offer', () => {
    const words = offerSentences({
      template: 'job/1',
      supplier: 'sandbox-seller',
      work: { kind: 'fine-tuning', summary: 'Fine-tune a small model on the dataset sent' },
      compute: { gpu: 'H100', count: 2, region: 'demo' },
      currency: 'USD',
      price: dollars(120),
      rules: {
        startAfter: 3600n,
        turnaround: 7200n,
        gracePeriod: 600n,
        dailyCapacity: 3,
        lateCancellationBps: 2_000,
        noShowBps: 0,
      },
    }).join(' ')
    expect(words).toContain('A job of "fine-tuning" from sandbox-seller.')
    expect(words).toContain('$120 a job, run on 2 H100s in demo.')
    expect(words).toContain('Work starts 1 hour after the order and is delivered within 2 hours')
    expect(words).toContain('up to 3 jobs a day')
    expect(words).toContain('within 10 minutes of the start')
    expect(words).toContain('20% for cancelling late, as a share of the price')
    expect(words).not.toMatch(/bond|coverage|premium|guarantee|escrow|\bclaim/i)
  })

  it('reads back from what its supplier shared, as an object or as text, and nothing else', () => {
    const shared = toWire(offer)
    expect(offerVersionId(readSharedOffer(shared) ?? offer)).toBe(offerVersionId(offer))
    expect(readSharedOffer(JSON.stringify(shared))).toEqual(offer)
    expect(readSharedOffer('{')).toBeNull()
    expect(readSharedOffer({ ...(shared as object), unitPrice: '0' })).toBeNull()
    expect(readSharedOffer(undefined)).toBeNull()
  })
})

describe('avow-sandbox offer', () => {
  const id = `0x${'ab'.repeat(32)}`

  it('reads each verb, the ones that act on one version taking its id and nothing else', () => {
    expect(readOfferArgs(['list'])).toEqual({ verb: 'list' })
    expect(readOfferArgs(['listed-with-avow'])).toEqual({ verb: 'listed-with-avow' })
    for (const verb of ['withdraw', 'list-with-avow', 'withdraw-from-avow']) {
      expect(readOfferArgs([verb, id])).toEqual({ verb, id })
      expect(readOfferArgs([verb])).toEqual({ error: `offer ${verb} takes the id of an offer` })
      expect(readOfferArgs([verb, '0x12'])).toHaveProperty('error')
      expect(readOfferArgs([verb, id, id])).toHaveProperty('error')
    }
    expect(readOfferArgs(['listed-with-avow', id])).toHaveProperty('error')
  })

  it('names every verb when given one it has none of', () => {
    expect(readOfferArgs(['find'])).toEqual({
      error:
        'offer takes publish, list, withdraw, list-with-avow, withdraw-from-avow, listed-with-avow or search',
    })
    expect(readOfferArgs([])).toHaveProperty('error')
  })

  it('reads a search from its flags, before the folder is read', () => {
    expect(readOfferArgs(['search', '--budget', '200', '--query', 'transcript'])).toEqual({
      verb: 'search',
      search: {
        query: 'transcript',
        budget: 200_000_000n,
        category: null,
        quantity: 1,
        deliverBy: null,
        needingApproval: false,
      },
    })
    expect(readOfferArgs(['search'])).toEqual({ error: 'offer search needs --budget, in dollars' })
  })

  it('reads an offer to publish from its flags', () => {
    const read = readOfferArgs([
      'publish',
      '--name',
      'Transcript',
      '--summary',
      'One hour of audio transcribed into English text',
      '--price',
      '50',
      '--evidence',
      'The transcript is delivered to the buyer as a text file',
      '--late-cancellation',
      '20',
      '--no-show',
      '50',
    ])
    expect(read).toMatchObject({ verb: 'publish', draft: { unitPrice: dollars(50) } })
    expect(read).not.toHaveProperty('draft.negotiation')
    expect(
      readOfferArgs([
        'publish',
        '--name',
        'Transcript',
        '--summary',
        'One hour of audio transcribed into English text',
        '--price',
        '50',
        '--evidence',
        'The transcript is delivered to the buyer as a text file',
        '--late-cancellation',
        '20',
        '--no-show',
        '50',
        '--bargain',
        'quantity',
      ]),
    ).toMatchObject({ draft: { negotiation: { open: ['quantity'], leadTime: null } } })
    expect(readOfferArgs(['publish', '--colour', 'red'])).toHaveProperty('error')
  })
})

describe('order --offer', () => {
  it('takes the offer file and a whole quantity', () => {
    expect(readServiceOrderArgs(['--offer', 'transcript.offer.json'])).toEqual({
      offer: 'transcript.offer.json',
      quantity: 1,
      expiresIn: null,
    })
    expect(readServiceOrderArgs(['--offer', 'a.json', '--quantity', '3'])).toMatchObject({
      quantity: 3,
    })
    expect(readServiceOrderArgs(['--offer', 'a.json', '--quantity', '1.5'])).toHaveProperty('error')
    expect(readServiceOrderArgs(['--offer', 'a.json', '--supplier', 'x'])).toHaveProperty('error')
    expect(readServiceOrderArgs(['--quantity', '2'])).toHaveProperty('error')
  })

  it("says only that the supplier hasn't answered yet when an order lapses unanswered", () => {
    const order = { status: 'expired', orderId: 'ab'.repeat(16), expiry: 1_800_000_600n } as never
    const words = [
      outcomeSentence({
        ok: false,
        reason: 'order.expired',
        lapse: 'unanswered',
        money: NOTHING_HELD,
        order,
        againFor: 'cd'.repeat(16),
        orderAgainBefore: 1_800_003_600n,
      }),
      orderedAgainSentence({
        step: 'ordered_again',
        order,
        replaces: 'cd'.repeat(16),
        purchase: 'cd'.repeat(16),
      }),
    ]
    expect(words[0]).toBe(
      `The supplier hasn't answered yet, and nothing was reserved. You can send the same order again for purchase ${'cd'.repeat(16)} before 2027-01-15T09:00:00.000Z.`,
    )
    expect(words[1]).toMatch(/^The supplier hadn't answered order/)
    for (const w of words) expect(w).not.toMatch(/approv|person|limit|threshold|rule/i)
    expect(
      outcomeSentence({ ok: false, reason: 'order.expired', order, money: NOTHING_HELD }),
    ).toBe('The order lapsed, and nothing was reserved.')
  })
})

describe('avow-sandbox ask-to-sell', () => {
  const TERMS = {
    signingKey: `0x${'5e'.repeat(20)}`,
    currency: 'USD',
    limits: [
      {
        category: 'service',
        item: null,
        minUnitPrice: '40000000',
        maxUnitsPerOrder: 4,
        maxUnitsPerDay: 10,
      },
    ],
    maxOrderValue: '500000000',
    maxOutstanding: '2000000000',
    maxDeliveryHorizon: '604800',
    minLateCancellationBps: 2000,
    minNoShowBps: 5000,
    maxFreeCancelWindow: '86400',
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: [],
    approvalRule: { kind: 'never' },
    expiry: '1900000000',
  }
  const request = (state: string) => ({
    id: 'ab'.repeat(16),
    status: state === 'active' ? { state, at: 1n, transaction: null } : { state },
  })

  /** Runs the command with what it reads and asks replaced, and answers with what it said. */
  async function run(
    args: string[],
    o: {
      file?: string | null | undefined
      outcome?: SellAskOutcome
      states?: string[]
      /** Whether Avow serves the agent a mandate once the request is read, which it does unless told. */
      served?: boolean
    } = {},
  ) {
    const said: string[] = []
    const failed: string[] = []
    let asked = 0
    let decided = false
    const standings: string[] = []
    const states = [...(o.states ?? ['waiting', 'active'])]
    const deps: AskToSellDeps = {
      readFile: () => {
        if (o.file === null) throw new Error('no such file')
        return o.file ?? JSON.stringify(TERMS)
      },
      log: (line) => said.push(line),
      fail: (message) => {
        failed.push(message)
      },
      signal: new AbortController().signal,
      services: async () => ({
        askToSell: async () => {
          asked++
          return (o.outcome ?? {
            ok: true,
            asked: { request: request('waiting'), link: 'https://avow.example/a/ab' },
          }) as never
        },
        awaitSellRequest: async (_id, w) => {
          let last = request('waiting')
          for (const state of states) {
            last = request(state)
            w?.onRead?.({ request: last, link: '' } as never)
          }
          decided = true
          return { request: last, link: '' } as never
        },
        // The standing is asked for after the request is read, which is the read that counts.
        sellerStanding: async () => {
          standings.push(decided ? 'after' : 'before')
          return { state: o.served === false ? 'missing' : 'in_force', notice: '' } as never
        },
      }),
    }
    await askToSellCommand(args, deps)
    return { said, failed, asked, standings }
  }

  it('reads one --terms file and nothing else', () => {
    expect(readAskToSellArgs(['--terms', 'terms.json'])).toEqual({ file: 'terms.json' })
    expect(readAskToSellArgs([])).toHaveProperty('error')
    expect(readAskToSellArgs(['--terms'])).toHaveProperty('error')
    expect(readAskToSellArgs(['--terms', '--wait'])).toHaveProperty('error')
    expect(readAskToSellArgs(['--terms', 'terms.json', '--wait'])).toHaveProperty('error')
    expect(readAskToSellArgs(['terms.json'])).toHaveProperty('error')
  })

  it('reads the terms as the spec writes them, and says which way a file is wrong', () => {
    expect(readTermsText('t.json', JSON.stringify(TERMS))).toHaveProperty('terms')
    expect(readTermsText('t.json', '{ not json')).toEqual({ error: "t.json doesn't hold JSON" })
    expect(readTermsText('t.json', JSON.stringify({ ...TERMS, maxOrderValue: 500 }))).toEqual({
      error: expect.stringMatching(/doesn't hold a seller's mandate's terms/),
    })
  })

  it('asks for nothing when its arguments or its file are wrong', async () => {
    for (const [args, file, said] of [
      [[], undefined, /takes --terms/],
      [['--terms', 't.json', '--now'], undefined, /takes --terms/],
      [['--terms', 't.json'], null, /can't be read/],
      [['--terms', 't.json'], '{ not json', /doesn't hold JSON/],
      [['--terms', 't.json'], '{}', /doesn't hold a seller's mandate's terms/],
    ] as const) {
      const r = await run([...args], { file })
      expect(r.failed, JSON.stringify(args)).toEqual([expect.stringMatching(said)])
      expect(r.asked).toBe(0)
    }
  })

  it("says plainly that the deployment doesn't take the ask, and waits for nothing", async () => {
    const notice =
      "This Avow deployment doesn't take seller's mandate requests, so nothing was asked."
    const r = await run(['--terms', 't.json'], {
      outcome: { ok: false, reason: 'approval_request.kind_unavailable', notice },
    })
    expect(r.said).toEqual([notice])
    expect(r.failed).toEqual([])
  })

  it('prints the link, then each state the request moves to, until it is in force', async () => {
    const r = await run(['--terms', 't.json'], {
      states: ['waiting', 'waiting', 'approved', 'active'],
    })
    expect(r.said[0]).toMatch(/request ab/)
    expect(r.said[1]).toContain('https://avow.example/a/ab')
    expect(r.said.filter((l) => l.startsWith('The request is'))).toEqual([
      'The request is waiting.',
      'The request is approved.',
      'The request is active.',
    ])
    expect(r.said.at(-1)).toMatch(/in force/)
    // A request goes active only where Avow holds seller's mandates, so it says Avow checks too.
    expect(r.said.at(-1)).toMatch(/Avow checks each service or job sale against it too/)
    expect(r.said.at(-1)).not.toMatch(/doesn't enforce/)
    // It says so from what Avow serves, read after the request read as signed.
    expect(r.standings).toEqual(['after'])
  })

  it('never says in force from the request alone, while Avow serves the agent no mandate', async () => {
    const r = await run(['--terms', 't.json'], { states: ['waiting', 'active'], served: false })
    expect(r.said.at(-1)).toMatch(/reads as signed, and Avow holds no seller's mandate/)
    expect(r.said.join('\n')).not.toMatch(/is in force/)
    // A request that ended another way says nothing of a mandate, and reads no standing.
    const declined = await run(['--terms', 't.json'], { states: ['waiting', 'declined'] })
    expect(declined.said.join('\n')).not.toMatch(/in force|reads as signed/)
    expect(declined.standings).toEqual([])
  })
})

describe('avow-sandbox ask-to-approve-sale', () => {
  const ORDER = 'cd'.repeat(16)
  async function run(args: string[], outcome: SaleAskOutcome, status = 'requested') {
    const said: string[] = []
    const failed: string[] = []
    const sent: unknown[] = []
    await askToApproveSaleCommand(args, {
      services: async () => ({
        inbox: async () => [{ orderId: ORDER, status }] as never,
        askToApproveSale: async (order) => {
          sent.push(order)
          return outcome
        },
      }),
      log: (line) => said.push(line),
      fail: (line) => failed.push(line),
    })
    return { said, failed, sent }
  }
  const link = `https://console.example/#sign-${'ab'.repeat(16)}`
  const taken: SaleAskOutcome = {
    ok: true,
    asked: { request: { id: 'ab'.repeat(16), status: { state: 'waiting' } } as never, link },
    askedNow: true,
  }

  it('asks about the new order named, and prints the request and the link for the person', async () => {
    const { said, sent } = await run([ORDER], taken)
    expect(sent).toEqual([{ orderId: ORDER, status: 'requested' }])
    expect(said.join('\n')).toContain(link)
    expect(said[0]).toContain(`request ${'ab'.repeat(16)}`)
    expect(said.join('\n')).toMatch(/buyer hears nothing new/)
  })

  it('says what Avow or the agent answered when nothing was asked', async () => {
    const notice = 'Nothing was asked.'
    const { said } = await run([ORDER], {
      ok: false,
      reason: 'approval_request.cooling_down',
      notice,
    })
    expect(said).toEqual([notice])
  })

  it('takes one order id, and asks about no order that isn’t new', async () => {
    expect((await run([], taken)).failed).toEqual(['ask-to-approve-sale takes <order>'])
    expect((await run([ORDER, 'more'], taken)).failed).toHaveLength(1)
    const quoted = await run([ORDER], taken, 'quoted')
    expect(quoted.sent).toHaveLength(0)
    expect(quoted.failed[0]).toMatch(/No new order/)
  })
})

describe('the decline command', () => {
  it('takes an order, a reason a buyer may hear and the fields it takes', () => {
    expect(
      readDeclineArgs(['ab'.repeat(16), '--reason', 'capacity.exhausted', '--retry-minutes', '30']),
    ).toEqual({
      order: 'ab'.repeat(16),
      reason: 'capacity.exhausted',
      retryMinutes: 30,
      available: null,
    })
    expect(readDeclineArgs(['ab', '--reason', 'approval.human_required'])).toHaveProperty('error')
    expect(readDeclineArgs(['ab', '--reason', 'order.withdrawn'])).toHaveProperty('error')
    expect(
      readDeclineArgs(['ab', '--reason', 'capacity.exhausted', '--note', 'hi']),
    ).toHaveProperty('error')
    expect(
      readDeclineArgs(['ab', '--reason', 'capacity.exhausted', '--retry-minutes', '-1']),
    ).toHaveProperty('error')
    expect(readDeclineArgs(['--reason', 'capacity.exhausted'])).toHaveProperty('error')
  })
})

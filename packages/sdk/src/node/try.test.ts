import {
  type ApprovalRequest,
  type RefusalAmounts,
  SERVICE_CATEGORY,
  type SellerMandateTerms,
  type ServiceOfferVersion,
  type ServiceOrder,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  Refusal,
  type SandboxAgent,
  type SandboxBooking,
  type SandboxCommitment,
  type SandboxPreflight,
} from '../sandbox/agent.js'
import { type LoopOutcome, LoopStopped } from '../sandbox/loop.js'
import type { AskedChange } from '../sandbox/requests.js'
import { sellerTermsFor, sellingOf } from '../sandbox/seller-terms.js'
import type { ServiceBuyOutcome, ServiceBuyStep } from '../sandbox/services.js'
import { SELLER, testPing, testSellersList } from '../test/test-sellers.js'
import { readTryArgs } from './try.js'
import { liftingChange, type WaitDeps } from './try-ask.js'
import { DEAL_GOES_WRONG, runDealGoesWrong } from './try-deal-goes-wrong.js'
import { runFirstDeal } from './try-first-deal.js'
import { runLimits } from './try-limits.js'
import { runSalesperson, SAMPLE_OFFER, type SalespersonDeps } from './try-salesperson.js'

const DEMO = 'sandbox-demo-gpu'
const NOW = 1_800_000_000n
const micros = (dollars: number) => BigInt(Math.round(dollars * 1_000_000))

/** A request as Avow holds it, moving through the states the test lists, one per read. */
function requests() {
  const made: { kind: string; terms: Record<string, unknown> }[] = []
  const kinds = new Map<string, string>()
  const states = new Map<string, ApprovalRequest['status']['state'][]>()
  const asked = (id: string, kind: string, terms: Record<string, unknown>): AskedChange =>
    ({
      request: {
        id,
        kind,
        terms,
        basis: { openCap: 0n },
        expiresAt: NOW + 86_400n,
        status: { state: states.get(id)?.[0] ?? 'waiting' },
      },
      link: `https://try.testnet.avow.finance/approve#${id}`,
    }) as unknown as AskedChange
  return {
    made,
    /** Each new request goes through these states, the first when it's made. */
    path: ['waiting', 'waiting', 'active'] as ApprovalRequest['status']['state'][],
    ask(kind: string, terms: Record<string, unknown>): AskedChange {
      const id = `${made.length + 1}`.repeat(32)
      made.push({ kind, terms })
      kinds.set(id, kind)
      states.set(id, [...this.path])
      return asked(id, kind, terms)
    },
    read: async (id: string) => {
      const left = states.get(id) ?? []
      if (left.length > 1) left.shift()
      return asked(id, kinds.get(id) ?? 'raise_limit', made[Number(id[0]) - 1]?.terms ?? {})
    },
  }
}

function waiting(r: ReturnType<typeof requests>) {
  const said: string[] = []
  const wait: WaitDeps = {
    read: (id) => r.read(id),
    sleep: async () => {},
    log: (line) => said.push(line),
  }
  return { said, wait }
}

/**
 * An agent whose mandate holds a cap per commitment and on what it holds at once, checked as the
 * SDK checks them, and raised once the administrator's change is active.
 */
function limitedAgent(o: { cap: number; authority: number; held?: number; names?: boolean }) {
  const r = requests()
  const limits = { cap: micros(o.cap), authority: micros(o.authority), names: o.names ?? true }
  const held = micros(o.held ?? 0)
  const booked: SandboxBooking[] = []
  const amounts = (needed: bigint): RefusalAmounts => ({
    needed,
    left: limits.authority - held,
    authority: limits.authority,
    capPerCommitment: limits.cap,
    price: null,
    priceCapPerCommitment: null,
    pricePeriodLimit: null,
    dailyLimit: null,
    dailyLeft: null,
  })
  const check = async (b: SandboxBooking): Promise<SandboxPreflight> => {
    const needed = micros(b.reserve)
    const refused = (code: Refusal['code']) =>
      ({ passes: false, code, layer: 'sdk', amounts: amounts(needed) }) as const
    if (!limits.names) return refused('mandate.supplier_not_allowed')
    if (needed > limits.cap) return refused('mandate.over_commitment_cap')
    if (needed > limits.authority - held) return refused('mandate.over_open_reserves_cap')
    return { passes: true, needsAdministrator: false, amounts: amounts(needed) }
  }
  // A change lands once its request reads as active, as Avow's newest mandate reaches the agent.
  const land = (kind: string, terms: Record<string, unknown>) => {
    const asked = r.ask(kind, terms)
    const read = r.read
    r.read = async (id) => {
      const now = await read(id)
      if (id === asked.request.id && now.request.status.state === 'active') {
        if (kind === 'name_supplier') limits.names = true
        if (terms.limit === 'per_commitment') limits.cap = terms.to as bigint
        if (terms.limit === 'open_reserves') limits.authority = terms.to as bigint
      }
      return now
    }
    return asked
  }
  const agent = {
    check,
    left: async () => Number(limits.authority - held) / 1_000_000,
    dailyLeft: async () => null,
    bookable: async () => (limits.names ? [{ id: DEMO, url: 'https://supplier.test' }] : []),
    // Avow holds a raise in micros, from the limit the mandate holds when it's asked.
    askToRaise: async (raise: { limit: string; to: number }) =>
      land('raise_limit', {
        limit: raise.limit,
        from: raise.limit === 'per_commitment' ? limits.cap : limits.authority,
        to: micros(raise.to),
      }),
    askToNameSupplier: async (supplier: string) => land('name_supplier', { supplier }),
    book: async (b: SandboxBooking): Promise<SandboxCommitment> => {
      const checked = await check(b)
      if (!checked.passes) throw new Refusal(checked)
      booked.push(b)
      return {
        reference: { commitmentId: `0x${'cc'.repeat(32)}` },
        link: 'https://try.testnet.avow.finance/#verify=raised',
        amount: b.reserve,
        left: 0,
        commitment: { terms: { backing: { releaseDate: NOW + 480n } } },
        verify: async () => [],
        accepted: async () => true,
      } as unknown as SandboxCommitment
    },
  } satisfies Partial<Record<keyof SandboxAgent, unknown>>
  return { agent, r, booked, limits }
}

describe('avow-sandbox try', () => {
  it('takes one of the four scenarios, and a reserve only for the late cancellation', () => {
    expect(readTryArgs(['first-deal'])).toEqual({ scenario: 'first-deal', reserve: 10 })
    expect(readTryArgs(['deal-goes-wrong', '--reserve', '4'])).toEqual({
      scenario: 'deal-goes-wrong',
      reserve: 4,
    })
    expect(readTryArgs(['limits', '--reserve', '4'])).toHaveProperty('error')
    expect(readTryArgs(['deal-goes-wrong', '--approve'])).toHaveProperty('error')
    expect(readTryArgs([])).toEqual({
      error: 'try takes one of first-deal, limits, deal-goes-wrong, salesperson',
    })
  })

  it('asks only for the change that lifts a refusal, and nothing for the key’s daily limit', () => {
    const amounts = {
      needed: micros(30),
      left: micros(20),
      authority: micros(100),
    } as RefusalAmounts
    const refused = (code: Refusal['code']) => ({ passes: false as const, code, amounts })
    expect(liftingChange(refused('mandate.over_commitment_cap'), DEMO)).toEqual({
      kind: 'raise_limit',
      limit: 'per_commitment',
      to: 30,
    })
    // What the lock holds stays held, so the new limit makes room for it and the booking.
    expect(liftingChange(refused('mandate.over_open_reserves_cap'), DEMO)).toEqual({
      kind: 'raise_limit',
      limit: 'open_reserves',
      to: 110,
    })
    expect(liftingChange(refused('mandate.supplier_not_allowed'), DEMO)).toEqual({
      kind: 'name_supplier',
      supplier: DEMO,
    })
    expect(liftingChange(refused('keychain.over_daily_limit'), DEMO)).toBeNull()
    expect(liftingChange(refused('mandate.expired'), DEMO)).toBeNull()
  })
})

describe('try limits', () => {
  const supplier = { id: DEMO, name: "Avow's demo GPU supplier (test business)" }

  it('shows the refusal, asks for the raise, waits for the person and books once it is active', async () => {
    const { agent, r, booked } = limitedAgent({ cap: 10, authority: 100 })
    const { said, wait } = waiting(r)
    const end = await runLimits({ supplier, agent, wait })
    expect(end).toEqual({ ok: true })
    const text = said.join('\n')
    // It says first what it spends and what it asks for, before any refusal or request.
    expect(said[0]).toContain('a dollar over the $10')
    expect(said[0]).toContain('(test business)')
    expect(said[1]).toContain('to raise the most one commitment may reserve to $11')
    expect(said[1]).toContain('this scenario approves nothing')
    expect(said[2]).toContain('$11')
    expect(text).toContain('The reason code is mandate.over_commitment_cap.')
    // The refusal the booking showed isn't said again when the agent asks.
    expect(text).not.toContain('Refused with mandate.over_commitment_cap')
    expect(text).toContain('https://try.testnet.avow.finance/approve#')
    expect(text).toContain('sign in, check the console shows the same change, and approve')
    expect(text).toContain('It waits for your administrator.')
    expect(text).toContain('The change is active.')
    expect(text).toContain('#verify=raised')
    expect(r.made).toEqual([
      { kind: 'raise_limit', terms: { limit: 'per_commitment', from: micros(10), to: micros(11) } },
    ])
    // The refused booking moved nothing, so the one booking made is the one after the raise.
    expect(booked).toEqual([{ supplier: DEMO, resource: expect.any(Object), reserve: 11 }])
  })

  it('asks for what it may hold at once too, when the raised booking would not fit', async () => {
    const { agent, r, booked } = limitedAgent({ cap: 10, authority: 10, held: 0 })
    const { said, wait } = waiting(r)
    expect(await runLimits({ supplier, agent, wait })).toEqual({ ok: true })
    expect(said[1]).toContain('then to raise the most held at once to $11')
    expect(r.made.map((m) => m.terms.limit)).toEqual(['per_commitment', 'open_reserves'])
    expect(booked).toHaveLength(1)
  })

  it('names the supplier first when the mandate does not, and asks for each change it said', async () => {
    const { agent, r, booked } = limitedAgent({ cap: 10, authority: 10, names: false })
    const { said, wait } = waiting(r)
    expect(await runLimits({ supplier, agent, wait })).toEqual({ ok: true })
    expect(said[1]).toContain(`to name ${DEMO} among your agent's suppliers, then to raise`)
    expect(r.made.map((m) => m.kind)).toEqual(['name_supplier', 'raise_limit', 'raise_limit'])
    // The supplier's refusal wasn't printed by a booking, so it's said when the agent asks.
    expect(said.join('\n')).toContain('Refused with mandate.supplier_not_allowed.')
    expect(booked).toHaveLength(1)
  })

  it('stops with nothing booked when the administrator declines', async () => {
    const { agent, r, booked } = limitedAgent({ cap: 10, authority: 100 })
    r.path = ['waiting', 'declined']
    const { said, wait } = waiting(r)
    const end = await runLimits({ supplier, agent, wait })
    expect(end).toMatchObject({ ok: false, reason: null })
    expect(!end.ok && end.why).toContain('ended declined')
    expect(said.join('\n')).toContain('Your administrator declined it.')
    expect(booked).toEqual([])
  })

  it('stops before asking anything when the key cannot move the booking today', async () => {
    const { agent, r } = limitedAgent({ cap: 10, authority: 100 })
    const { said, wait } = waiting(r)
    const end = await runLimits({
      supplier,
      agent: { ...agent, dailyLeft: async () => 5 },
      wait,
    })
    expect(end).toMatchObject({ ok: false, reason: 'keychain.over_daily_limit' })
    expect(r.made).toEqual([])
    expect(said).toEqual([])
  })
})

describe('try first-deal', () => {
  const orderOf = (status: ServiceOrder['status']) =>
    ({
      orderId: 'order-1',
      status,
      quantity: 1,
      offer: testPing,
      buyer: { businessId: 'sandbox-buyer' },
      expiry: NOW + 600n,
      commitmentId: `0x${'d1'.repeat(32)}`,
      reserve: { acceptBy: NOW + 300n },
    }) as unknown as ServiceOrder

  function deal(
    o: {
      names?: boolean
      outcome?: ServiceBuyOutcome
      listed?: boolean
      again?: boolean
      unfinished?: string
    } = {},
  ) {
    const r = requests()
    const names = { now: o.names ?? true }
    const asked = r.ask.bind(r)
    const steps: ServiceBuyStep[] = [
      { step: 'ordered', order: orderOf('requested') },
      ...(o.again
        ? [
            {
              step: 'ordered_again' as const,
              order: { ...orderOf('requested'), orderId: 'order-2' },
              replaces: 'order-1',
              purchase: 'order-1',
            },
          ]
        : []),
      { step: 'quoted', order: orderOf('quoted') },
      { step: 'reserved', fundedIn: null },
      { step: 'accepted', acceptedIn: null },
    ]
    const bought: ({ offer: ServiceOfferVersion; quantity: number } | { resume: string })[] = []
    const { said, wait } = waiting(r)
    const read = wait.read
    wait.read = async (id) => {
      const now = await read(id)
      if (now.request.status.state === 'active') names.now = true
      return now
    }
    const end = runFirstDeal({
      sellers: async () =>
        o.listed === false
          ? { listed: false }
          : { listed: true, sellers: [{ ...testSellersList[0], offers: [testPing] }] as never },
      agent: {
        checkOrder: async () =>
          names.now
            ? ({ passes: true } as never)
            : ({
                passes: false,
                code: 'mandate.supplier_not_allowed',
                layer: 'sdk',
                amounts: null,
              } as never),
        askToNameSupplier: async (supplier) => asked('name_supplier', { supplier }),
        askToRaise: async () => {
          throw new Error('no raise is asked for')
        },
        commitments: async () =>
          [
            {
              reference: { commitmentId: `0x${'D1'.repeat(32)}` },
              link: 'https://try.testnet.avow.finance/#verify=deal',
            },
          ] as never,
      },
      services: {
        // An order the folder kept for the same unit of the same offer, sent by a run that stopped.
        unfinished: async () =>
          o.unfinished
            ? ([{ orderId: o.unfinished, quantity: 1, offer: testPing, expiry: NOW * 2n }] as never)
            : [],
        buy: async (b) => {
          bought.push(
            'offer' in b ? { offer: b.offer, quantity: b.quantity } : { resume: b.resume },
          )
          for (const step of steps) b.onStep?.(step)
          return o.outcome ?? { ok: true, order: orderOf('accepted') }
        },
      },
      wait,
    })
    return { end, said, r, bought }
  }

  it('orders one unit from a labelled test seller and ends with the link to check it', async () => {
    const { end, said, r, bought } = deal()
    expect(await end).toEqual({ ok: true })
    expect(said[0]).toContain('Test Seller One (test business)')
    expect(said[0]).toContain('no check has verified it')
    expect(said[1]).toContain("reserves $1 of test dollars in your business's own lock")
    expect(said[2]).toContain('This scenario approves nothing')
    expect(bought).toEqual([{ offer: testPing, quantity: 1 }])
    const text = said.join('\n')
    expect(text).toContain('The seller accepted on the lock.')
    expect(text).toContain('The supplier accepted, so the commitment stands.')
    expect(text).toContain('https://try.testnet.avow.finance/#verify=deal')
    expect(r.made).toEqual([])
  })

  it('asks to name the seller when its mandate does not, and orders once that is active', async () => {
    const { end, said, r, bought } = deal({ names: false })
    expect(await end).toEqual({ ok: true })
    expect(r.made).toEqual([{ kind: 'name_supplier', terms: { supplier: SELLER } }])
    expect(said.join('\n')).toContain('Refused with mandate.supplier_not_allowed.')
    expect(bought).toHaveLength(1)
  })

  it('says when the seller had not answered and the same order went again as one purchase', async () => {
    const { end, said, bought } = deal({ again: true })
    expect(await end).toEqual({ ok: true })
    expect(said.join('\n')).toContain(
      "The supplier hadn't answered order order-1 yet, so it was withdrawn and the same order was sent again as order order-2",
    )
    // The resending is buy's own, so the scenario asks it to buy once.
    expect(bought).toEqual([{ offer: testPing, quantity: 1 }])
  })

  it('picks up an order a stopped run left unfinished instead of sending another', async () => {
    const { end, said, bought } = deal({ unfinished: 'order-0' })
    expect(await end).toEqual({ ok: true })
    expect(bought).toEqual([{ resume: 'order-0' }])
    expect(said.join('\n')).toContain('Picking up order order-0, sent before this agent stopped.')
  })

  it('says why it stopped when the seller declines, when it lapses and when none is listed', async () => {
    const lapsed = deal({
      outcome: { ok: false, reason: 'order.expired', order: orderOf('expired') },
    })
    expect(await lapsed.end).toMatchObject({
      ok: false,
      why: 'The order lapsed, and nothing was reserved.',
    })
    const declined = deal({
      outcome: {
        ok: false,
        reason: 'supplier.not_authorized',
        order: {
          ...orderOf('declined'),
          decline: { reason: 'supplier.not_authorized', retryAt: null, available: null },
        } as unknown as ServiceOrder,
      },
    })
    const why = await declined.end
    expect(why).toMatchObject({ ok: false, reason: null })
    expect(!why.ok && why.why).toContain(
      'The supplier declined the order, and nothing was reserved.',
    )
    const none = deal({ listed: false })
    expect(await none.end).toMatchObject({ ok: false })
    expect(none.bought).toEqual([])
  })
})

describe('try deal-goes-wrong', () => {
  const outcome = (held: bigint, state: 'charged' | 'confirmed'): LoopOutcome =>
    ({
      kept: null,
      cancelled: {
        link: 'https://try.testnet.avow.finance/#verify=late',
        reference: { commitmentId: `0x${'01'.repeat(32)}` },
        reserve: micros(10),
        cancelledAt: NOW + 160n,
        charge: {
          amount: micros(5),
          transaction: `0x${'ee'.repeat(32)}`,
          outcome: state,
          paysAt: NOW + 900n,
          held,
        },
      },
    }) as unknown as LoopOutcome

  it('runs one booking cancelled late, until paid, and says what came back', async () => {
    const said: string[] = []
    const shapes: unknown[] = []
    const end = await runDealGoesWrong({
      reserve: 10,
      log: (line) => said.push(line),
      run: async (o = {}) => {
        shapes.push(o.shape)
        o.onStep?.({ type: 'waiting', until: NOW + 910n, for: 'payment' })
        return outcome(0n, 'charged')
      },
    })
    expect(end).toEqual({ ok: true })
    expect(shapes).toEqual([DEAL_GOES_WRONG])
    expect(said[0]).toContain("Avow's demo GPU supplier (test business)")
    expect(said[1]).toContain('spends $5 of its test dollars, and the other $5 comes back')
    expect(said[1]).toContain('10-minute contest window')
    expect(said[2]).toContain('Nobody is asked to approve anything')
    expect(said[3]).toContain('past the close of the contest window')
    expect(said[4]).toContain('has paid the supplier')
    expect(said[4]).toContain('the other $5 of the $10 reserve is back with your business')
  })

  it('says what the lock holds while the charge waits for the window to close', async () => {
    const said: string[] = []
    await runDealGoesWrong({
      reserve: 10,
      log: (line) => said.push(line),
      run: async () => outcome(micros(5), 'confirmed'),
    })
    expect(said.at(-1)).toContain(
      'the lock gave $5 of the $10 reserve back to your business and holds $5 for the charge',
    )
  })

  it('stops with the reason code and what the lock holds when the run stops', async () => {
    const end = await runDealGoesWrong({
      reserve: 10,
      log: () => {},
      run: async () => {
        throw new LoopStopped('No supplier', 'mandate.supplier_not_allowed')
      },
    })
    expect(end).toEqual({
      ok: false,
      why: 'No supplier\nThe reason code is mandate.supplier_not_allowed.\nThe run booked nothing, so nothing is held.',
      reason: 'mandate.supplier_not_allowed',
    })
  })
})

describe('try salesperson', () => {
  const KEY = `0x${'5e'.repeat(20)}` as Address
  const BUSINESS = 'sandbox-seller'

  function seller(o: { sells?: boolean; typed?: (string | null)[] } = {}) {
    const said: string[] = []
    const asks: SellerMandateTerms[] = []
    const typed = [...(o.typed ?? [])]
    let published: ServiceOfferVersion | null = null
    let signed = false
    let listened = 0
    const deps: SalespersonDeps = {
      services: {
        businessId: BUSINESS,
        sells: o.sells ?? true,
        publish: async (draft) => {
          published = { ...draft, supplier: BUSINESS } as ServiceOfferVersion
          return { version: published, id: `0x${'0f'.repeat(32)}` as Hex, standing: null }
        },
        published: async () => (published ? [published] : []),
        sellerStanding: async () =>
          ({ state: signed ? 'in_force' : 'missing', notice: '' }) as never,
        keptSellAsk: async () => null,
        termsToSell: async (answers) => {
          const selling = sellingOf(published ? [published] : [], SERVICE_CATEGORY)
          if ('ok' in selling) return selling
          return sellerTermsFor({
            selling,
            signingKey: KEY,
            business: { businessId: BUSINESS, account: `0x${'ac'.repeat(20)}` as Hex },
            answers,
            now: NOW,
          })
        },
        askToSell: async (terms) => {
          asks.push(terms)
          return {
            ok: true,
            asked: {
              request: {
                id: 'ab'.repeat(16),
                kind: 'seller_mandate',
                expiresAt: NOW + 86_400n,
                status: { state: 'waiting' },
              },
              link: 'https://try.testnet.avow.finance/approve#abab',
            } as unknown as AskedChange,
          }
        },
        // The administrator signs in the console while the agent waits.
        awaitSellRequest: async (id) => {
          signed = true
          return {
            request: { id, kind: 'seller_mandate', status: { state: 'active' } },
            link: 'https://try.testnet.avow.finance/approve#abab',
          } as unknown as AskedChange
        },
      },
      writeOffer: () => '/work/try-out-ping.json',
      ask: async () => typed.shift() ?? null,
      log: (line) => said.push(line),
      now: () => NOW,
      listen: async () => {
        listened++
      },
    }
    return { deps, said, asks, listens: () => listened }
  }

  it('publishes the sample offer, runs guided setup until signed, says how to order, then listens', async () => {
    const s = seller({ typed: ['item', '1', '20', '24', '2029-12-31', 'any', 'agent'] })
    expect(await runSalesperson(s.deps)).toEqual({ ok: true })
    expect(s.said[0]).toContain('a sandbox business that sells for test dollars')
    expect(s.said[0]).toContain('no check has verified')
    const text = s.said.join('\n')
    expect(text).toContain('this scenario approves nothing')
    expect(text).toContain("Selling reserves none of your business's test dollars")
    expect(text).toContain('/work/try-out-ping.json')
    expect(s.asks).toHaveLength(1)
    expect(s.asks[0]?.limits.map((l) => l.minUnitPrice)).toContain(1_000_000n)
    expect(text).toContain('npx avow-sandbox order --offer /work/try-out-ping.json --quantity 1')
    expect(text).toContain('Nothing orders from your agent by itself')
    expect(s.listens()).toBe(1)
    expect(SAMPLE_OFFER.item.summary).toContain('Nothing is delivered and nothing is billed')
  })

  it('listens to nothing when nobody answers guided setup, and asks nothing', async () => {
    const s = seller()
    const end = await runSalesperson({ ...s.deps, ask: null })
    expect(end).toMatchObject({ ok: false })
    expect(s.asks).toEqual([])
    expect(s.listens()).toBe(0)
    expect(s.said.join('\n')).toContain('npx avow-sandbox ask-to-sell')
  })

  it('publishes nothing in a folder that sells another offer and holds no mandate', async () => {
    const s = seller()
    const other = { ...testPing, supplier: BUSINESS }
    const end = await runSalesperson({
      ...s.deps,
      services: { ...s.deps.services, published: async () => [other] },
    })
    expect(!end.ok && end.why).toContain('Nothing was published')
    expect(s.said).toEqual([])
    expect(s.asks).toEqual([])
    expect(s.listens()).toBe(0)
  })

  it('stops before publishing for an agent that holds no signing key', async () => {
    const s = seller({ sells: false })
    const end = await runSalesperson(s.deps)
    expect(!end.ok && end.why).toContain('connect --sell')
    expect(s.said).toEqual([])
  })
})

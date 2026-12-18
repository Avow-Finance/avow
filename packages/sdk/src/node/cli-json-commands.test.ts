import type { ServiceOrder } from '@avow-finance/spec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectOptions } from '../sandbox/connect.js'
import type { SetUpOptions } from '../sandbox/setup-request.js'
import { h100 } from '../test/want-setup-avow.js'
import { forgetTold, told } from './cli-output.js'

/**
 * The commands that reach Avow through the folder alone, run whole against a stand-in for the SDK,
 * so the document each prints under `--json` is pinned from the command itself. The stand-in
 * records every call that would sign or send, so a dry run can be shown to make none.
 */

const NOW = 1_800_000_000n
const LINK = 'https://try.testnet.avow.finance/#approve-1'
const mandate = {
  message: { businessId: 'sandbox-zushi', agentId: 'agt_1', expiry: NOW + 86_400n },
}
const asked = { link: LINK, request: { id: 'req_1', status: { state: 'waiting' } } }

const order = (status: string, more: object = {}) =>
  ({
    orderId: 'b'.repeat(32),
    status,
    offer: h100,
    quantity: 2,
    expiry: NOW + 600n,
    buyer: { businessId: 'sandbox-zushi', chainId: 42431, lock: `0x${'00'.repeat(19)}c4` },
    ...more,
  }) as unknown as ServiceOrder

/** What the stand-in SDK answers, and every call it took that would sign or send. */
const sdk = vi.hoisted(() => ({
  sent: [] as string[],
  check: null as unknown,
  buy: null as unknown,
  topUp: null as unknown,
}))

vi.mock('../sandbox/agent.js', async (original) => ({
  ...(await original<typeof import('../sandbox/agent.js')>()),
  agentTopUp: async () => sdk.topUp,
  sandboxAgent: async () => ({
    checkOrder: async () => sdk.check,
    askToChange: async () => {
      sdk.sent.push('askToChange')
      return asked
    },
  }),
}))

vi.mock('../sandbox/services.js', async (original) => ({
  ...(await original<typeof import('../sandbox/services.js')>()),
  sandboxServices: async () => ({
    sells: false,
    published: async () => [h100],
    withdraw: async () => true,
    withdrawFromAvow: async () => ({ id: `0x${'cd'.repeat(32)}`, withdrawnAt: NOW }),
    listedWithAvow: async () => [{ id: `0x${'cd'.repeat(32)}`, version: h100 }],
    listWithAvow: async () => ({
      ok: false,
      reason: 'offer.listing_unavailable',
      notice: 'This sandbox lists no offers.',
    }),
    unfinished: async () => [],
    read: async () => order('requested'),
    buy: async () => {
      sdk.sent.push('buy')
      return sdk.buy
    },
    decline: async () => {
      sdk.sent.push('decline')
      return order('declined', {
        decline: { reason: 'capacity.exhausted', retryAt: null, available: null, current: null },
      })
    },
    withdrawThread: async () => null,
    withdrawOrder: async () => {
      sdk.sent.push('withdrawOrder')
      return order('withdrawn')
    },
  }),
}))

vi.mock('../sandbox/mailbox.js', async (original) => ({
  ...(await original<typeof import('../sandbox/mailbox.js')>()),
  sandboxMailbox: async () => ({
    unfinished: async () => [],
    buy: async () => {
      sdk.sent.push('mailbox.buy')
      throw new Error('a dry run orders nothing')
    },
  }),
}))

vi.mock('../sandbox/connect.js', async (original) => ({
  ...(await original<typeof import('../sandbox/connect.js')>()),
  connectToBusiness: async (o: ConnectOptions) => {
    o.onEvent?.({
      type: 'asked',
      agentKey: `0x${'11'.repeat(20)}`,
      pairingCode: 'KQ7-2MX',
      businessId: null,
      label: 'your agent',
    } as never)
    return { mandate }
  },
}))

vi.mock('../sandbox/setup-request.js', async (original) => {
  const standing = (state: string) => ({
    link: 'https://try.testnet.avow.finance/#setup-1',
    pairingCode: 'KQ7-2MX',
    request: {
      id: 'req_s',
      status: { state },
      expiresAt: NOW + 1800n,
      terms: { business: { legalName: 'Zushi Labs' } },
    },
  })
  return {
    ...(await original<typeof import('../sandbox/setup-request.js')>()),
    readSetupStanding: async () => standing('waiting'),
    cancelSetup: async () => standing('cancelled'),
    setUpAvow: async (o: SetUpOptions) => {
      o.onEvent?.({
        type: 'asked',
        link: 'https://try.testnet.avow.finance/#setup-1',
        pairingCode: 'KQ7-2MX',
        label: 'your agent',
        expiresAt: NOW + 1800n,
        earlierLink: false,
      } as never)
      return { mandate }
    },
  }
})

// The request in these tests is a stand-in with no terms, so its rows of words are left out.
vi.mock('../sandbox/requests.js', async (original) => ({
  ...(await original<typeof import('../sandbox/requests.js')>()),
  changeWords: () => ({ rows: [] }),
}))

vi.mock('./try-first-deal.js', async (original) => ({
  ...(await original<typeof import('./try-first-deal.js')>()),
  runFirstDeal: async () => ({ ok: false, why: 'No test seller.', reason: 'supplier.unknown' }),
}))

const { askToChangeCommand } = await import('./ask-to-change.js')
const { connectCommand } = await import('./connect.js')
const { orderCommand } = await import('./mailbox.js')
const { sellCommand } = await import('./sell-setup.js')
const {
  askToApproveSaleCommand,
  askToSellCommand,
  declineCommand,
  offerCommand,
  orderServiceCommand,
  withdrawCommand,
} = await import('./services.js')
const { setUpCommand } = await import('./set-up.js')
const { topUpCommand } = await import('./top-up.js')
const { tryCommand } = await import('./try.js')

const exit = vi.spyOn(process, 'exit')
const log = vi.spyOn(console, 'log')
const error = vi.spyOn(console, 'error')
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const files: Record<string, string> = {
    'h100.offer.json': JSON.stringify({
      ...((await import('@avow-finance/spec')).toWire(
        (await import('../test/want-setup-avow.js')).h100,
      ) as object),
    }),
    'change.json': JSON.stringify({
      add_suppliers: 'all_test_sellers',
      reasons: { suppliers: 'To buy from the test sellers' },
    }),
  }
  const named = (path: unknown) =>
    Object.keys(files).find((name) => typeof path === 'string' && path.endsWith(name))
  return {
    ...real,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      const name = named(path)
      return name ? files[name] : (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)
    }) as typeof real.readFileSync,
    writeFileSync: (() => {}) as typeof real.writeFileSync,
  }
})

beforeEach(() => {
  forgetTold()
  sdk.sent.length = 0
  process.exitCode = undefined
  exit.mockImplementation((() => {
    throw new Error('exit')
  }) as never)
  log.mockImplementation(() => {})
  error.mockImplementation(() => {})
})
afterEach(() => {
  process.exitCode = undefined
  vi.clearAllMocks()
})

/** The fields that name something by a 32-byte digest. A key is 32 bytes of hex too. */
const DIGEST_FIELDS = new Set(['offer', 'order', 'transaction', 'commitmentId'])
function holdsNoKey(value: unknown, key = ''): void {
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) holdsNoKey(v, Array.isArray(value) ? key : k)
    return
  }
  if (typeof value === 'string' && /(0x)?[0-9a-fA-F]{64}/.test(value)) {
    expect(DIGEST_FIELDS.has(key), `${key} holds 32 bytes of hex`).toBe(true)
  }
}

/** The facts told, as they go through JSON, with no field but a digest's holding 32 bytes of hex. */
function result(): Record<string, unknown> {
  const facts = JSON.parse(JSON.stringify(told().result)) as Record<string, unknown>
  holdsNoKey(facts)
  return facts
}

describe('the document each command prints under --json', () => {
  it('top-up gives what was sent and when to ask again', async () => {
    sdk.topUp = {
      state: 'sent',
      amount: '1500000000',
      transactionHash: `0x${'5b'.repeat(32)}`,
      nextAt: '1763506800',
    }
    await topUpCommand()
    expect(result()).toEqual({
      state: 'sent',
      amount: '1500.00',
      transaction: `0x${'5b'.repeat(32)}`,
      nextAt: 1_763_506_800,
    })
    forgetTold()
    sdk.topUp = { state: 'not_yet', nextAt: '1763506800' }
    await topUpCommand()
    expect(result()).toEqual({ state: 'not_yet', nextAt: 1_763_506_800 })
  })

  it('connect gives the link and pairing code, then the business it connected to', async () => {
    await connectCommand([])
    expect(result()).toEqual({
      status: 'connected',
      link: expect.stringContaining('https://'),
      pairingCode: 'KQ7-2MX',
      business: 'sandbox-zushi',
      agent: 'agt_1',
      expiresAt: Number(NOW + 86_400n),
    })
  })

  it('set-up gives the link and pairing code, where a setup stands, and a cancellation', async () => {
    await setUpCommand([])
    expect(result()).toEqual({
      status: 'connected',
      link: 'https://try.testnet.avow.finance/#setup-1',
      pairingCode: 'KQ7-2MX',
      expiresAt: Number(NOW + 1800n),
      business: 'sandbox-zushi',
      agent: 'agt_1',
      mandateEndsAt: Number(NOW + 86_400n),
    })
    forgetTold()
    await setUpCommand(['status'])
    expect(result()).toMatchObject({ status: 'waiting', request: 'req_s', pairingCode: 'KQ7-2MX' })
    forgetTold()
    await setUpCommand(['cancel'])
    expect(result()).toMatchObject({ status: 'cancelled', request: 'req_s' })
  })

  it('ask-to-change, ask-to-sell and ask-to-approve-sale give the request and its link', async () => {
    await askToChangeCommand(['--change', 'change.json'])
    expect(result()).toEqual({ asked: true, request: 'req_1', state: 'waiting', link: LINK })
    forgetTold()
    const said: string[] = []
    await askToSellCommand(['--terms', 'terms.json'], {
      services: async () => ({
        askToSell: async () => ({ ok: true, asked }) as never,
        awaitSellRequest: async () =>
          ({ ...asked, request: { ...asked.request, status: { state: 'declined' } } }) as never,
        sellerStanding: async () => ({ state: 'missing' }) as never,
      }),
      readFile: () => 'not json',
      log: (line) => said.push(line),
      fail: (message) => said.push(message),
      signal: new AbortController().signal,
    })
    // Terms that don't read are refused before anything is asked.
    expect(result()).toEqual({})
    await askToApproveSaleCommand(['b'.repeat(32)], {
      services: async () => ({
        inbox: async () => [order('requested')],
        askToApproveSale: async () => ({ ok: true, asked }) as never,
      }),
      log: (line) => said.push(line),
      fail: (message) => said.push(message),
    })
    expect(result()).toEqual({
      order: 'b'.repeat(32),
      asked: true,
      request: 'req_1',
      state: 'waiting',
      link: LINK,
    })
  })

  it('decline and withdraw give the order as it now stands', async () => {
    await declineCommand(['b'.repeat(32), '--reason', 'capacity.exhausted'])
    expect(result()).toMatchObject({
      order: 'b'.repeat(32),
      status: 'declined',
      decline: { reason: 'capacity.exhausted', retryAt: null, available: null },
    })
    forgetTold()
    await withdrawCommand(['b'.repeat(32)])
    expect(result()).toMatchObject({ kind: 'service', order: 'b'.repeat(32), status: 'withdrawn' })
  })

  it('offer gives what a folder publishes and what Avow lists, and why a listing was refused', async () => {
    await offerCommand(['list'])
    expect(result()).toEqual({ offers: [expect.objectContaining({ item: 'Test H100 hour' })] })
    forgetTold()
    await offerCommand(['listed-with-avow'])
    expect(result()).toEqual({ listings: [expect.objectContaining({ unitPrice: '2.00' })] })
    forgetTold()
    await offerCommand(['withdraw', `0x${'cd'.repeat(32)}`])
    expect(result()).toEqual({ offer: `0x${'cd'.repeat(32)}`, withdrawn: true })
    forgetTold()
    await offerCommand(['withdraw-from-avow', `0x${'cd'.repeat(32)}`])
    expect(result()).toEqual({ offer: `0x${'cd'.repeat(32)}`, withdrawnAt: Number(NOW) })
    forgetTold()
    await expect(offerCommand(['list-with-avow', `0x${'cd'.repeat(32)}`])).rejects.toThrow('exit')
    expect(result()).toEqual({ listed: false })
    expect(told().code).toBe('offer.listing_unavailable')
  })

  it('order gives the order it saw through, and its reason when nothing was committed', async () => {
    sdk.buy = { ok: false, reason: 'order.expired', order: order('expired') }
    await expect(
      orderServiceCommand(['--offer', 'h100.offer.json', '--quantity', '2']),
    ).rejects.toThrow('exit')
    expect(result()).toMatchObject({
      order: 'b'.repeat(32),
      status: 'expired',
      price: '4.00',
      reserve: '2.00',
      committed: false,
    })
    expect(told().code).toBe('order.expired')
    expect(sdk.sent).toEqual(['buy'])
  })

  it('try gives the scenario and whether it finished, and sell setup whether it published', async () => {
    await tryCommand(['first-deal'])
    expect(result()).toEqual({ scenario: 'first-deal', finished: false })
    expect(told().code).toBe('supplier.unknown')
    expect(process.exitCode).toBe(1)
    forgetTold()
    // The folder's agent holds no signing key, so setup stops before it publishes anything.
    await expect(sellCommand(['setup', '--yes'])).rejects.toThrow('exit')
    expect(result()).toEqual({ published: false })
    expect(exit).toHaveBeenCalledWith(2)
  })
})

describe('order --dry-run', () => {
  it('runs the check the check tool runs, and sends the seller nothing', async () => {
    sdk.check = { passes: true, price: 4_000_000n, amounts: { needed: 2_000_000n } }
    await orderServiceCommand(['--offer', 'h100.offer.json', '--quantity', '2'], true)
    expect(result()).toMatchObject({ status: 'would_pass', price: '4.00', reserve: '2.00' })
    expect(sdk.sent).toEqual([])
    expect(log.mock.calls.flat().join('\n')).toContain('nothing was signed, sent or reserved')
  })

  it('exits with 1 and the reason code when the mandate would refuse the order', async () => {
    sdk.check = {
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
      price: 4_000_000n,
      amounts: { needed: 2_000_000n },
      terms: null,
    }
    await expect(
      orderServiceCommand(['--offer', 'h100.offer.json', '--quantity', '2'], true),
    ).rejects.toThrow('exit')
    expect(exit).toHaveBeenCalledWith(1)
    expect(told().code).toBe('mandate.supplier_not_allowed')
    expect(result()).toMatchObject({ status: 'would_be_refused', layer: 'sdk' })
    expect(sdk.sent).toEqual([])
  })

  it('says a job order has no check before it goes, and sends none', async () => {
    await orderCommand(['--supplier', 'sandbox-x'], true)
    expect(result()).toEqual({
      status: 'would_send',
      supplier: 'sandbox-x',
      resumes: null,
      checks: [],
    })
    expect(sdk.sent).toEqual([])
  })
})

import { getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { dollars } from './demo.js'
import type { CommitmentReference } from './references.js'
import {
  accountOfSandboxId,
  formatUsd,
  isSessionId,
  newSessionId,
  nextStepNow,
  parseSandboxDeployment,
  parseSessionEvent,
  parseSessionEventAnswer,
  parseSessionEventPost,
  refusalReason,
  refusalSentence,
  SANDBOX_PATHS,
  SESSION_EVENT_TYPES,
  type SessionEvent,
  sandboxBusinessId,
  whenRetryPasses,
} from './sandbox.js'
import { AGENT_SESSION_EVENTS, JOB_EVENTS } from './test-helpers.js'
import { toWire } from './wire.js'

const reference: CommitmentReference = {
  kind: 'commitment',
  chainId: 42431,
  lock: '0x00000000000000000000000000000000000010c4',
  commitmentId: `0x${'ab'.repeat(32)}`,
  side: 'buyer',
  termsHash: `0x${'cd'.repeat(32)}`,
}

/** One event of each type, as the starter and a job post them. */
const events: SessionEvent[] = [
  { type: 'run_started', run: 1, source: 'script', tool: null },
  { type: 'run_started', run: 1, source: 'mcp', tool: 'book' },
  {
    type: 'authority_changed',
    run: 2,
    source: 'business',
    authority: dollars(800),
    previous: dollars(500),
    suppliers: ['avow-demo-gpu'],
    mandateHash: `0x${'ef'.repeat(32)}`,
  },
  {
    type: 'refused',
    run: 2,
    source: 'mcp',
    code: 'mandate.over_open_reserves_cap',
    layer: 'avow',
    amounts: {
      needed: dollars(400),
      left: dollars(300),
      authority: dollars(500),
      capPerCommitment: dollars(500),
      price: null,
      priceCapPerCommitment: null,
      pricePeriodLimit: null,
      dailyLimit: dollars(500),
      dailyLeft: dollars(300),
    },
  },
  { type: 'committed', run: 3, source: 'script', reference, amount: dollars(250) },
  { type: 'accepted', run: 3, source: 'script', reference },
  ...JOB_EVENTS,
  ...AGENT_SESSION_EVENTS,
]

/** The event as it crosses JSON between the starter, Avow's API and the screen. */
const overJson = (value: unknown): unknown => JSON.parse(JSON.stringify(toWire(value)))

describe('sandbox business ids', () => {
  it('name the account they were made from, and nothing else', () => {
    const account = getAddress('0x9df2eec2a472a1819d20fba1f8a6f70a232f6447')
    const id = sandboxBusinessId(account)
    expect(id).toBe('sandbox-9df2eec2a472a1819d20fba1f8a6f70a232f6447')
    expect(accountOfSandboxId(id)).toBe(account)
    expect(accountOfSandboxId('sandbox-nobody')).toBeNull()
    expect(accountOfSandboxId('avow-demo-gpu')).toBeNull()
    expect(accountOfSandboxId(`${id}0`)).toBeNull()
  })
})

describe('session ids', () => {
  it('makes ids of 32 lower-case hex characters, a new one each time', () => {
    const a = newSessionId()
    expect(isSessionId(a)).toBe(true)
    expect(a).not.toBe(newSessionId())
  })

  it('puts only a session id in a path', () => {
    const id = newSessionId()
    expect(SANDBOX_PATHS.sessionEvents(id)).toBe(`/v1/sandbox/sessions/${id}/events`)
    for (const bad of ['', '../businesses', id.toUpperCase(), `${id}0`]) {
      expect(isSessionId(bad)).toBe(false)
      expect(() => SANDBOX_PATHS.sessionEvents(bad)).toThrow(RangeError)
    }
  })
})

describe('session events', () => {
  it('names every type once', () => {
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(SESSION_EVENT_TYPES))
  })

  it('reads back every event exactly as it went out', () => {
    for (const event of events) {
      expect(parseSessionEvent(overJson(event))).toEqual({ ok: true, value: event })
      expect(parseSessionEventPost(overJson({ event }))).toEqual({ ok: true, value: { event } })
    }
  })

  it('refuses an unknown type, a field the schema lacks, or a value out of form', () => {
    const refused = overJson(events[3]) as Record<string, unknown>
    const bad: unknown[] = [
      { type: 'run_finished', run: 1, source: 'script', tool: null },
      { type: 'run_started', run: 1, source: 'script', tool: null, note: 'hello' },
      { type: 'run_started', run: 0, source: 'script', tool: null },
      { type: 'run_started', run: 1, source: 'someone', tool: null },
      { type: 'run_started', run: 1, source: 'mcp', tool: 'pay' },
      { type: 'run_started', run: 1 },
      { ...refused, code: 'mandate.too_big' },
      { ...refused, layer: 'model' },
      {
        ...refused,
        amounts: {
          needed: '-1',
          left: '0',
          authority: '0',
          capPerCommitment: '0',
          price: null,
          priceCapPerCommitment: null,
          pricePeriodLimit: null,
          dailyLimit: null,
          dailyLeft: null,
        },
      },
      { ...(overJson(events[4]) as object), reference: { ...reference, kind: 'payment' } },
    ]
    for (const json of bad) expect(parseSessionEvent(json).ok).toBe(false)
    expect(parseSessionEventPost({ event: events[0], extra: 1 }).ok).toBe(false)
  })

  it('still reads a refusal posted before refusals recorded the cap per commitment', () => {
    const refused = overJson(events[3]) as { amounts: Record<string, unknown> }
    const { capPerCommitment: _, ...before } = refused.amounts
    const read = parseSessionEvent({ ...refused, amounts: before })
    if (!read.ok || read.value.type !== 'refused') throw new Error('the old refusal reads')
    expect(read.value.amounts.capPerCommitment).toBeNull()
    expect(
      refusalSentence({ ...read.value, code: 'mandate.over_commitment_cap', layer: 'avow' }),
    ).toContain('more than your mandate allows for one commitment')
  })

  it('says a relay that changed the bytes sent nothing, and the same booking can go again', () => {
    expect(whenRetryPasses({ code: 'sponsorship.altered', layer: 'relay' })).toBe(
      'Nothing was sent, so the same booking can pass when you try again.',
    )
  })

  it('takes a job accepted with no transaction seen, and no transaction without its block', () => {
    const checked = JOB_EVENTS.find((e) => e.type === 'job_commitment_checked')
    if (!checked) throw new Error('The fixtures check a commitment')
    const unseen = { ...checked, acceptedIn: null }
    expect(parseSessionEvent(overJson(unseen))).toEqual({ ok: true, value: unseen })
    const json = overJson(checked) as { acceptedIn: Record<string, unknown> }
    const { blockNumber: _, ...noBlock } = json.acceptedIn
    expect(parseSessionEvent({ ...json, acceptedIn: noBlock }).ok).toBe(false)
  })

  it('takes business on an authority change and on nothing else', () => {
    const changed = overJson(events[2]) as Record<string, unknown>
    for (const source of ['script', 'mcp']) {
      expect(parseSessionEvent({ ...changed, source }).ok).toBe(false)
    }
    for (const event of events.filter((e) => e.type !== 'authority_changed')) {
      expect(parseSessionEvent({ ...(overJson(event) as object), source: 'business' }).ok).toBe(
        false,
      )
    }
  })

  it("reads Avow's answer as the event's place in the session", () => {
    expect(parseSessionEventAnswer({ sequence: 3 })).toEqual({ ok: true, value: { sequence: 3 } })
    expect(parseSessionEventAnswer({ sequence: 0 }).ok).toBe(false)
  })
})

describe('refusalSentence', () => {
  it("says a one-time limit's reserve on its way leaves too little, and never that the mandate allows less", () => {
    const amounts = {
      needed: 300_000_000n,
      left: 1_000_000_000n,
      authority: 1_000_000_000n,
      capPerCommitment: 500_000_000n,
      price: null,
      priceCapPerCommitment: null,
      pricePeriodLimit: null,
      dailyLimit: null,
      dailyLeft: null,
    }
    const said = refusalReason({ code: 'mandate.over_payment_limit', layer: 'avow', amounts })
    expect(said).toContain(
      "This booking needs $300, more than is left of the one-time limit on your agent's key once what Avow already approved is counted",
    )
    expect(said).not.toContain('mandate lets')
    const retry = whenRetryPasses({ code: 'mandate.over_payment_limit', layer: 'avow', amounts })
    expect(retry).toContain('one-time limit never refills')
    expect(retry).not.toContain('new mandate')
    const daily = { ...amounts, dailyLimit: 1_000_000_000n }
    expect(
      refusalReason({ code: 'mandate.over_payment_limit', layer: 'avow', amounts: daily }),
    ).toContain("more than is left of the $1,000 your agent's key may move within a day")
  })

  it('gives the refusal, then when the same booking could pass, in one sentence for every side', () => {
    const amounts = {
      needed: dollars(400),
      left: dollars(300),
      authority: dollars(500),
      capPerCommitment: dollars(500),
      price: null,
      priceCapPerCommitment: null,
      pricePeriodLimit: null,
      dailyLimit: dollars(1000),
      dailyLeft: dollars(800),
    }
    const r = { code: 'mandate.over_open_reserves_cap', layer: 'avow', amounts } as const
    expect(refusalSentence(r)).toBe(`${refusalReason(r)} ${whenRetryPasses(r)} ${nextStepNow(r)}`)
    expect(refusalSentence(r)).toMatch(
      /^This booking needs \$400 and your agent has \$300 left of its \$500 held at once, so Avow refused .* The same booking can pass once enough of what the agent holds is released/,
    )
  })
})

describe('whenRetryPasses', () => {
  it('says when the same booking could pass, for each way it was refused', () => {
    expect(whenRetryPasses({ code: 'mandate.over_open_reserves_cap', layer: 'avow' })).toMatch(
      /once enough of what the agent holds is released, .* or once the business raises the authority/,
    )
    expect(whenRetryPasses({ code: 'keychain.over_daily_limit', layer: 'keychain' })).toMatch(
      /once the key's day starts again, or once the business raises the daily limit/,
    )
    expect(whenRetryPasses({ code: 'keychain.over_one_time_limit', layer: 'keychain' })).toBe(
      "The key's one-time limit never refills, so the same booking can't pass with this key, and no change to the mandate refills it.",
    )
    expect(whenRetryPasses({ code: 'sponsorship.rate_limited', layer: 'relay' })).toMatch(
      /only limiting .* can pass when you try again later/,
    )
    expect(whenRetryPasses({ code: 'sponsorship.refused', layer: 'relay' })).toMatch(
      /only once what it checked changes/,
    )
    expect(whenRetryPasses({ code: 'mandate.supplier_not_allowed', layer: 'sdk' })).toMatch(
      /only once the business signs a new mandate/,
    )
    expect(whenRetryPasses({ code: 'chain.reserve_missing', layer: 'unknown' })).toMatch(
      /^The same booking might pass if you try again\.$/,
    )
  })
})

describe('when a limit refuses', () => {
  const amounts = {
    needed: dollars(400),
    left: dollars(300),
    authority: dollars(500),
    capPerCommitment: dollars(500),
    price: dollars(60),
    priceCapPerCommitment: dollars(80),
    pricePeriodLimit: { limit: dollars(100), period: 7n * 86_400n, committed: dollars(70) },
    dailyLimit: dollars(1000),
    dailyLeft: dollars(250),
  }
  // 14:05 UTC on 12 Dec 2026.
  const at = BigInt(Date.UTC(2026, 11, 12, 14, 5) / 1000)

  it("names the business's budget, when it has room and who alone changes it", () => {
    const over = {
      code: 'business.over_budget',
      layer: 'avow',
      amounts: { ...amounts, price: 12_000_000n },
    } as const
    expect(refusalSentence(over, at)).toBe(
      "This booking's price of $12 would take what all your business's agents booked in the last 7 days past the weekly budget your business set for them together, so Avow refused it and no money moved. Avow checks this before every booking an agent makes. The chain doesn't. The same booking can pass from 14:05 UTC on 12 Dec 2026, when enough of what the business's agents booked is 7 days old, unless they book more before then. It can pass sooner once the administrator raises or removes the budget. " +
        "For now it can book one that costs less, within what's left of the budget, and never by splitting this one to fit. Only the business's administrator changes the budget, with the passkey, and no request the agent sends raises it.",
    )
    expect(whenRetryPasses(over)).toContain('One priced above the whole budget never passes')
  })

  it('names the time each limit lets the same booking pass, where the SDK read one', () => {
    const daily = { code: 'keychain.over_daily_limit', layer: 'keychain', amounts } as const
    expect(whenRetryPasses(daily, at)).toMatch(
      /^The same booking can pass from 14:05 UTC on 12 Dec 2026, when the key's day starts again/,
    )
    const held = { code: 'mandate.over_open_reserves_cap', layer: 'avow', amounts } as const
    expect(whenRetryPasses(held, at)).toMatch(
      /can pass from 14:05 UTC on 12 Dec 2026, when the lock is due to release or charge enough of what the agent holds, unless a charge or a dispute comes first/,
    )
    const period = { code: 'mandate.over_price_period_limit', layer: 'sdk', amounts } as const
    expect(whenRetryPasses(period, at)).toMatch(
      /can pass from 14:05 UTC on 12 Dec 2026, when enough of what the agent committed leaves the rolling 7 days .* Avow's count is the one that binds/,
    )
    // With no time read, each still says what it waits on.
    expect(whenRetryPasses(daily)).toMatch(/once the key's day starts again/)
    expect(whenRetryPasses(period)).toMatch(/leaves the rolling period/)
  })

  it('says no wait lets a booking larger than the whole limit pass', () => {
    expect(
      whenRetryPasses(
        {
          code: 'keychain.over_daily_limit',
          layer: 'keychain',
          amounts: { ...amounts, needed: dollars(1200) },
        },
        at,
      ),
    ).toMatch(/more than the \$1,000 its key may move in a whole day, so no wait lets it pass/)
    expect(
      whenRetryPasses({
        code: 'mandate.over_open_reserves_cap',
        layer: 'avow',
        amounts: { ...amounts, needed: dollars(600) },
      }),
    ).toMatch(/more than the \$500 your agent may hold at once, so no wait lets it pass/)
    expect(
      whenRetryPasses({
        code: 'mandate.over_price_period_limit',
        layer: 'sdk',
        amounts: { ...amounts, price: dollars(150) },
      }),
    ).toMatch(/so no wait lets it pass/)
  })

  it('says what the agent can do now, and asks only its person to lift a limit', () => {
    expect(nextStepNow({ code: 'keychain.over_daily_limit', layer: 'keychain', amounts })).toBe(
      'For now it can book a reserve of up to $250, within what its key has left today. The daily limit is on chain, and no request the agent sends raises it.',
    )
    expect(
      nextStepNow({
        code: 'mandate.over_open_reserves_cap',
        layer: 'avow',
        amounts: { ...amounts, dailyLeft: dollars(900) },
      }),
    ).toMatch(
      /^For now it can book a reserve of up to \$300, or ask its person for a higher limit held at once/,
    )
    // The step offered never points past another limit the booking also meets: here the key has
    // $250 left today, less than the $300 left held at once.
    expect(nextStepNow({ code: 'mandate.over_open_reserves_cap', layer: 'avow', amounts })).toMatch(
      /^For now it can book a reserve of up to \$250,/,
    )
    expect(
      nextStepNow({
        code: 'mandate.over_commitment_cap',
        layer: 'avow',
        amounts: { ...amounts, capPerCommitment: dollars(200) },
      }),
    ).toMatch(/^For now it can book a reserve of up to \$200 in one commitment/)
    expect(
      nextStepNow({
        code: 'keychain.over_daily_limit',
        layer: 'keychain',
        amounts: { ...amounts, left: 0n },
      }),
    ).toMatch(/^For now its other limits leave it nothing to book/)
    expect(nextStepNow({ code: 'mandate.over_price_period_limit', layer: 'sdk', amounts })).toMatch(
      /^For now it can commit up to \$30 more in price within the period/,
    )
    expect(nextStepNow({ code: 'mandate.over_price_limit', layer: 'sdk', amounts })).toMatch(
      /priced at up to \$80\. Only the business changes this limit/,
    )
    expect(nextStepNow({ code: 'mandate.supplier_not_allowed', layer: 'sdk', amounts })).toBeNull()
    expect(nextStepNow({ code: 'keychain.over_daily_limit', layer: 'keychain' })).toBeNull()
  })
})

describe('refusalReason', () => {
  const amounts = {
    needed: dollars(400),
    left: dollars(300),
    authority: dollars(500),
    capPerCommitment: dollars(350),
    price: null,
    priceCapPerCommitment: null,
    pricePeriodLimit: null,
    dailyLimit: dollars(500),
    dailyLeft: dollars(300),
  }
  const onChain =
    "The lock takes no reserve without Avow's approval, and your agent's key moves at most $500 a day, a limit your business set on chain."

  it('says what the booking needs, what authority is left, who refused and what the chain holds', () => {
    expect(refusalReason({ code: 'mandate.over_open_reserves_cap', layer: 'avow', amounts })).toBe(
      `This booking needs $400 and your agent has $300 left of its $500 held at once, so Avow refused the reserve and no money moved. ${onChain}`,
    )
    // The per-commitment cap is its own number, never the held-at-once one.
    expect(refusalReason({ code: 'mandate.over_commitment_cap', layer: 'sdk', amounts })).toBe(
      `This booking needs $400, more than the $350 your mandate allows for one commitment, so the SDK refused the reserve and no money moved. ${onChain}`,
    )
    expect(
      refusalReason({
        code: 'mandate.over_open_reserves_cap',
        layer: 'avow',
        amounts: { ...amounts, dailyLimit: null },
      }),
    ).toBe(
      "This booking needs $400 and your agent has $300 left of its $500 held at once, so Avow refused the reserve and no money moved. The lock takes no reserve without Avow's approval.",
    )
  })

  it('says what the price came to against the price limit, and that the lock never reads it', () => {
    const priced = { ...amounts, price: dollars(240), priceCapPerCommitment: dollars(200) }
    expect(
      refusalReason({ code: 'mandate.over_price_limit', layer: 'avow', amounts: priced }),
    ).toBe(
      "This booking's price is $240, more than the $200 your mandate allows for one commitment, so Avow refused it and no money moved. The lock never reads a price, so the SDK and Avow are what hold your agent to this limit.",
    )
    expect(refusalReason({ code: 'mandate.over_price_limit', layer: 'sdk', amounts })).toBe(
      "This booking's price is more than your mandate allows for one commitment, so the SDK refused it and no money moved. The lock never reads a price, so the SDK and Avow are what hold your agent to this limit.",
    )
  })

  it('says what the period limit allows, what was committed, and that the lock never reads a price', () => {
    const over = {
      ...amounts,
      price: dollars(240),
      pricePeriodLimit: { limit: dollars(2000), period: 30n * 86_400n, committed: dollars(1900) },
    }
    expect(
      refusalReason({ code: 'mandate.over_price_period_limit', layer: 'avow', amounts: over }),
    ).toBe(
      "This booking's price of $240 would take what your agent commits within any 30 days past the $2,000 your mandate allows, with $1,900 already committed, so Avow refused it and no money moved. The lock never reads a price, so the SDK and Avow are what hold your agent to this limit.",
    )
  })

  it("says Avow's relay and the account's keychain refused when they did", () => {
    expect(refusalReason({ code: 'sponsorship.rate_limited', layer: 'relay', amounts })).toMatch(
      /^Avow's relay refused this \$400 booking and no money moved\./,
    )
    expect(
      refusalReason({
        code: 'keychain.over_daily_limit',
        layer: 'keychain',
        amounts: { ...amounts, dailyLeft: dollars(200) },
      }),
    ).toBe(
      "This booking needs $400. Your agent had $300 left of its $500 held at once, so Avow approved it, but its key has $200 left of its $500 a day, so your account's keychain refused it and no money moved. Your business set that daily limit on chain, and no approval from Avow lifts it.",
    )
    expect(
      refusalReason({
        code: 'keychain.over_one_time_limit',
        layer: 'keychain',
        amounts: { ...amounts, dailyLimit: null, dailyLeft: null },
      }),
    ).toBe(
      "This booking needs $400. Your agent had $300 left of its $500 held at once, but its key has less of its one-time limit left than that, so your account's keychain refused it and no money moved. Your business set that one-time limit on chain, it never refills, and no approval from Avow lifts it.",
    )
  })

  it('says so when nothing gave a reason', () => {
    expect(refusalReason({ code: 'chain.reserve_missing', layer: 'unknown', amounts })).toBe(
      'The reserve for this $400 booking never landed, and nothing on the way said why, so no money moved.',
    )
  })

  it("says the lock refused when it did, and nothing it can't back", () => {
    expect(refusalReason({ code: 'mandate.over_open_reserves_cap', layer: 'lock', amounts })).toBe(
      'This booking needs $400 and your agent has $300 left of its $500 held at once, so the lock refused the reserve and no money moved.',
    )
    expect(refusalReason({ code: 'sponsorship.simulation_failed', layer: 'lock', amounts })).toBe(
      "The lock refused this $400 booking and no money moved. The transaction fails when it runs on the latest block, so Avow's relay won't pay for it.",
    )
    for (const layer of ['sdk', 'avow', 'lock'] as const) {
      expect(refusalReason({ code: 'mandate.expired', layer, amounts })).not.toMatch(
        /would refuse|even with/,
      )
    }
  })

  it('writes dollars with cents only when there are some', () => {
    expect(formatUsd(dollars(1500))).toBe('$1,500')
    expect(formatUsd(12_500_000n)).toBe('$12.50')
    expect(formatUsd(1n)).toBe('$0.000001')
    expect(formatUsd(0n)).toBe('$0')
  })
})

describe('parseSandboxDeployment', () => {
  const published = {
    chainId: 42431,
    rpcUrl: 'https://rpc.moderato.tempo.xyz',
    apiUrl: 'https://api.testnet.avow.finance',
    supplierUrl: 'https://supplier.testnet.avow.finance',
    factory: '0x1fC36829ce3f907ac103512a7DeC87fA3aF67a97',
    token: '0x20c00000000000000000000058fbF8a39A171185',
    arbiter: '0x7B7b7e93b9De1B9Cba5123f0570B56EB66C53173',
    day90SupplierShareBps: 5000,
    approvalKey: '0x76636e9a12C33FD7c0CB3B092bF87677eEC53640',
  }

  it('reads the clock margin a deployment publishes, in seconds', () => {
    const read = parseSandboxDeployment({ ...published, clockMargin: 30 })
    expect(read.ok && read.value.clockMargin).toBe(30n)
  })

  it('leaves the clock margin out when the deployment publishes none', () => {
    const read = parseSandboxDeployment(published)
    expect(read.ok && 'clockMargin' in read.value).toBe(false)
  })

  it.each([-1, 1.5, 3601, '30'])('refuses a clock margin of %s', (clockMargin) => {
    expect(parseSandboxDeployment({ ...published, clockMargin })).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })
})

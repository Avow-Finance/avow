import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ApprovalRule, dollars, SANDBOX_PATHS } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
  }),
}))

const { mcpAgent } = await import('./mcp.js')

async function agentWith(
  approvalRule?: ApprovalRule,
  /** What Avow answers when it's asked what it counts, or no such route when left out. */
  count?: () => Response,
  oneTimeLimit?: bigint,
  /** What Avow answers of the business's weekly budget, or no such route when left out. */
  budget?: () => Response,
) {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
    ...(approvalRule ? { approvalRule } : {}),
    ...(oneTimeLimit === undefined ? {} : { oneTimeLimit }),
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-authority-'))
  const text = await made.store.read('agent')
  if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
  const fetch = (async (input: string | URL | Request) =>
    new URL(String(input)).pathname === '/config.json'
      ? json(wire(deployment))
      : count && new URL(String(input)).pathname === SANDBOX_PATHS.agentCount
        ? count()
        : budget && new URL(String(input)).pathname === SANDBOX_PATHS.businessBudget
          ? budget()
          : json(
              { error: { reason: 'request.invalid', message: 'No such route' } },
              404,
            )) as typeof globalThis.fetch
  return mcpAgent(dir, { fetch })
}

describe("what authority says when Avow's count fails", () => {
  it("says what's left can't be read, and shows no figure of it", async () => {
    const agent = await agentWith(undefined, () =>
      json({ error: { reason: 'request.invalid', message: 'No' } }, 400),
    )
    const answer = await agent.call('authority', {})
    expect(answer.isError).toBe(false)
    expect(answer.text).toContain("isn't known, since Avow's count")
    expect(answer.text).not.toMatch(/can commit up to|of today's is left/)
    expect(answer.structured).toMatchObject({
      canCommitNow: null,
      movedPerDay: { left: null },
      movedOnceLeft: null,
      countedBy: 'unread',
    })
  })
})

describe("what authority says of the business's weekly budget", () => {
  const standing = (used: bigint, fits: string) => () =>
    json({
      budget: { number: '2', amount: dollars(500).toString() },
      used: used.toString(),
      fits,
    })
  const saying = (budget?: () => Response) =>
    agentWith(undefined, undefined, undefined, budget).then((a) => a.call('authority', {}))

  it("says what all the agents have left together, and that Avow's API alone holds them to it", async () => {
    const some = await saying(standing(dollars(380), 'now'))
    expect(some.text).toContain(
      "All your business's agents together can book at most $500 in any 7 days, and $120 of that is left. Avow checks this before every booking an agent makes. The chain doesn't. Only your person changes it, with their passkey, at https://testnet.avow.finance/#budget, and no request raises it.",
    )
    expect(some.structured.businessBudget).toMatchObject({
      limit: 500,
      left: 120,
      roomFrom: null,
      page: 'https://testnet.avow.finance/#budget',
    })
    expect(some.structured.canCommitNow).toBeGreaterThan(0)
    const roomFrom = 1_798_358_400
    const spent = await saying(standing(dollars(510), `${roomFrom}`))
    expect(spent.structured).toMatchObject({
      canCommitNow: 0,
      businessBudget: { left: 0, roomFrom },
    })
    expect(spent.text).toMatch(
      /and \$0 of that is left until .* UTC on .*, when some comes back unless they book more\./,
    )
  })

  it('says nothing of one nobody set, and gives no figure while it is unread', async () => {
    const none = await saying()
    expect(none.structured.businessBudget).toBeNull()
    expect(none.text).not.toContain('agents together')
    const unread = await saying(() =>
      json({ error: { reason: 'request.invalid', message: 'No' } }, 400),
    )
    expect(unread.structured).toMatchObject({ canCommitNow: null, businessBudget: 'unread' })
    expect(unread.text).toContain("what's left of your business's weekly budget can't be read")
  })
})

describe('a key with a one-time limit and no daily one', () => {
  it('is told of that limit alone, in authority and in check', async () => {
    const agent = await agentWith(undefined, undefined, dollars(300))
    const authority = await agent.call('authority', {})
    expect(authority.structured).toMatchObject({ movedPerDay: { limit: null, left: null } })
    expect(authority.text).toMatch(
      /Its key has a one-time limit, with \$[\d,]+ of it left for good\./,
    )
    const check = await agent.call('check', { supplier: supplier.id, reserve: 100 })
    expect(check.structured).toMatchObject({ status: 'would_pass' })
    for (const { text } of [authority, check]) {
      expect(text).not.toMatch(/no limit a day|today's/)
    }
  })

  it('says both figures of a daily limit where there is one', async () => {
    const agent = await agentWith()
    const authority = await agent.call('authority', {})
    expect(authority.text).toMatch(/Its key moves at most \$[\d,]+ a day, .* of today's is left\./)
    const check = await agent.call('check', { supplier: supplier.id, reserve: 100 })
    expect(check.text).toMatch(/held at once, and its key \$[\d,]+ of today's \$[\d,]+\./)
  })
})

describe('what authority says about asking before a booking', () => {
  it('says nothing of it when the mandate asks no one', async () => {
    const answer = await (await agentWith()).call('authority', {})
    expect(answer.structured.askBefore).toEqual({
      kind: 'never',
      reserveAbove: null,
      words: 'Never',
    })
    expect(answer.text).not.toMatch(/asks your administrator/)
  })

  it('names the reserve above which it asks, and says the administrator approves one GPU booking', async () => {
    const answer = await (await agentWith({ kind: 'above', amount: dollars(200) })).call(
      'authority',
      {},
    )
    expect(answer.structured.askBefore).toEqual({
      kind: 'above',
      reserveAbove: 200,
      words: 'Reserve above $200',
    })
    expect(answer.text).toContain('with the rule "Reserve above $200"')
    expect(answer.text).toMatch(/never lifts a limit/)
    expect(answer.text).toMatch(
      /your agent asks your administrator about that one booking, and they approve it with their passkey, within every limit\. Nothing is booked until they do\./,
    )
    // Only a GPU booking can be put to the administrator, so a service order it hands to them is
    // still refused, and nothing says no booking can be approved.
    expect(answer.text).toMatch(
      /An order of a service it hands to them can't be put to them yet, so it's refused\./,
    )
    expect(answer.text).not.toMatch(/nothing lets them approve/)
    // The rule reads a reserve, so its words say nothing of a price or spending. The price limit
    // has a sentence of its own before it.
    const ask = answer.text.slice(answer.text.indexOf('Its mandate asks'))
    expect(ask).not.toMatch(/price|spending/i)
  })

  it('says every booking when it asks about each one', async () => {
    const answer = await (await agentWith({ kind: 'always' })).call('authority', {})
    expect(answer.structured.askBefore).toMatchObject({ kind: 'always', words: 'Every booking' })
  })
})

describe('a status call that waited, once the agent is connected', () => {
  it('says to carry on and adds what the agent can commit now, so the model needs no other call', async () => {
    const agent = await agentWith()
    const waited = await agent.call('status', { wait_seconds: 5 })
    expect(waited.isError).toBe(false)
    expect(waited.structured).toMatchObject({ at: 'connected', businessId: 'sandbox-buyer' })
    expect(waited.text).toContain('carry on with the task they gave you now')
    expect(waited.text).toContain('more right now')
    expect(waited.structured.authority).toMatchObject({ askBefore: { kind: 'never' } })
    // A plain status call stays as it was, with no reads of the lock behind it.
    const plain = await agent.call('status', {})
    expect(plain.structured.authority).toBeUndefined()
    expect(plain.text).toContain('carry on with the task they gave you now')
  })

  it('refuses a wait longer than a client gives one call', async () => {
    const answer = await (await agentWith()).call('status', { wait_seconds: 600 })
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('wait_seconds')
  })
})

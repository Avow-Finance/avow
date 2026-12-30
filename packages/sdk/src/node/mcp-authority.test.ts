import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ApprovalRule, dollars, SANDBOX_PATHS } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

const keychain = vi.hoisted(() => ({ signsOnly: false, down: false }))

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod'
        ? [keychain.signsOnly ? 0n : 1_000_000_000n, 0n]
        : call.functionName === 'getKey'
          ? keychain.down
            ? Promise.reject(new Error('offline'))
            : { enforceLimits: true, isRevoked: false }
          : call.functionName === 'getAllowedCalls'
            ? [true, keychain.signsOnly ? [] : [{ target: LOCK }]]
            : LOCK,
  }),
}))

const { mcpAgent } = await import('./mcp.js')

async function agentWith(
  approvalRule?: ApprovalRule,
  /** What Avow answers when it's asked what it counts, or no such route when left out. */
  count?: () => Response,
  oneTimeLimit?: bigint,
  askAbove?: bigint,
) {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
    ...(approvalRule ? { approvalRule } : {}),
    ...(oneTimeLimit === undefined ? {} : { oneTimeLimit }),
    ...(askAbove === undefined ? {} : { askAbove }),
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-authority-'))
  const text = await made.store.read('agent')
  if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
  const fetch = (async (input: string | URL | Request) =>
    new URL(String(input)).pathname === '/config.json'
      ? json(wire(deployment))
      : count && new URL(String(input)).pathname === SANDBOX_PATHS.agentCount
        ? count()
        : json(
            { error: { reason: 'request.invalid', message: 'No such route' } },
            404,
          )) as typeof globalThis.fetch
  return mcpAgent(dir, { fetch })
}

describe('what authority says of a key that only signs', () => {
  it("never says how much the key moves when the chain can't say what it may do", async () => {
    keychain.down = true
    try {
      const answer = await (await agentWith({ kind: 'always' })).call('authority', {})
      expect(answer.isError).toBe(true)
      expect(answer.text).not.toMatch(/Its key moves at most/)
    } finally {
      keychain.down = false
    }
  })

  it("says the person's passkey pays, and never that the key moves money", async () => {
    keychain.signsOnly = true
    try {
      const answer = await (await agentWith({ kind: 'always' })).call('authority', {})
      expect(answer.isError).toBe(false)
      expect(answer.text).toContain('Your agent can ask you to book up to $1,000 more right now.')
      expect(answer.text).toContain(
        'Its key only signs and moves no money. Your passkey pays for each booking you approve, one at a time.',
      )
      expect(answer.text).not.toMatch(/Its key moves at most/)
      expect(answer.structured).toMatchObject({
        signsOnly: true,
        canCommitNow: 1_000,
        movedPerDay: { limit: 0, left: 0 },
      })
    } finally {
      keychain.signsOnly = false
    }
    const spends = await (await agentWith({ kind: 'always' })).call('authority', {})
    expect(spends.text).toContain('Its key moves at most')
    expect(spends.structured).not.toHaveProperty('signsOnly')
  })
})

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

  it('names the reserve above which it asks, and says the administrator approves one booking', async () => {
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
    // A service order is put to the administrator too, and only one under an award is refused.
    expect(answer.text).toMatch(
      /For such a GPU booking or order of a service your agent asks .* An order under an award that it hands to them can't be put to them, so it's refused\./,
    )
    expect(answer.text).not.toMatch(/nothing lets them approve/)
    // The rule reads a reserve, so its words say nothing of a price or spending. The price limit
    // has a sentence of its own before it.
    const ask = answer.text.slice(answer.text.indexOf('Its mandate asks'))
    expect(ask).not.toMatch(/price|spending/i)
  })

  it('names the price above which it asks, and the two layers that hold it', async () => {
    const answer = await (await agentWith(undefined, undefined, undefined, dollars(400))).call(
      'authority',
      {},
    )
    expect(answer.structured.askBefore).toEqual({
      kind: 'above',
      reserveAbove: 400,
      priceAbove: { limit: 400, enforcedBy: ['sdk', 'avow'] },
      words: 'Price or reserve above $400',
    })
    expect(answer.text).toContain('with the rule "Price or reserve above $400"')
    expect(answer.text).toMatch(/hold it to that price, and no chain does\./)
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

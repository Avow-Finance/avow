import { type CommitmentReference, encodeCommitmentReference } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hash, LOCK } from '../test/offers.js'
import { runScript } from '../test/run.js'

/** What the chain holds for the commitment, which stands in for Tempo here. */
const chain = vi.hoisted(() => ({ found: null as unknown, asked: [] as unknown[] }))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  tempoChainReader: (_client: unknown, pinned: unknown) => pinned,
  findCommitment: async (reference: unknown, reader: unknown) => {
    chain.asked.push({ reference, reader })
    return chain.found
  },
}))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  moderatoClient: () => ({}),
}))

const PAYEE = '0x000000000000000000000000000000000000bEEF'
const reference: CommitmentReference = {
  kind: 'commitment',
  chainId: 42431,
  lock: LOCK,
  commitmentId: hash('c0'),
  side: 'buyer',
  termsHash: hash('7e'),
}
const LINK = `https://try.testnet.avow.finance/#verify=${encodeCommitmentReference(reference)}`
const held = (payee: string) => ({
  ok: true,
  info: { account: '0x00000000000000000000000000000000000000A1' },
  held: {
    state: 'accepted',
    amount: 26_400_000n,
    held: 26_400_000n,
    payee,
    freeCancelBy: 1_800_000_900n,
    releaseDate: 1_800_090_000n,
  },
})

beforeEach(() => {
  chain.asked.length = 0
})

describe('the check a commitment before you deliver guide', () => {
  it('reads the commitment from the lock through the trusted factories and says it pays you', async () => {
    chain.found = held(PAYEE)
    const ran = await runScript(() => import('./main.js'), [LINK, PAYEE])
    expect(ran.threw).toBeNull()
    // The check names the link's own reference and only factories this SDK trusts on that chain.
    expect(chain.asked).toEqual([
      {
        reference,
        reader: { chainId: 42431, factory: expect.arrayContaining([expect.any(String)]) },
      },
    ])
    expect(ran.lines).toEqual([
      "It stands accepted, in a lock Avow's factory made for business account 0x00000000000000000000000000000000000000A1.",
      'The lock holds $26.40 of a $26.40 reserve.',
      'Free cancellation ends 2027-01-15T08:15:00.000Z, and the reserve releases 2027-01-16T09:00:00.000Z.',
      `It pays ${PAYEE}, the address you gave.`,
    ])
    expect(ran.exitCode).toBe(0)
  })

  it('exits with 1 when the commitment pays someone else', async () => {
    chain.found = held('0x00000000000000000000000000000000000000B2')
    const ran = await runScript(() => import('./main.js'), [LINK, PAYEE])
    expect(ran.lines.at(-1)).toContain("which isn't the address you gave")
    expect(ran.exitCode).toBe(1)
  })

  it("exits with 1 when the chain doesn't back the commitment, with the reason", async () => {
    chain.found = { ok: false, reason: 'backing.not_found' }
    const ran = await runScript(() => import('./main.js'), [LINK, PAYEE])
    expect(ran.lines).toHaveLength(1)
    expect(ran.lines[0]).toMatch(
      /^The chain doesn't back this commitment \(backing\.not_found\)\. /,
    )
    expect(ran.exitCode).toBe(1)
  })

  it('reads nothing from the chain for a link that is no link, or with no payout address', async () => {
    const bad = await runScript(() => import('./main.js'), ['not-a-link', PAYEE])
    expect(bad.threw).toMatch(/^The link doesn't read/)
    const bare = await runScript(() => import('./main.js'), [LINK])
    expect(bare.threw).toContain('your payout address')
    expect(chain.asked).toEqual([])
  })
})

import type { SetupRequest } from '@avow-finance/spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOW, setup } from '../test/quoted-want.js'

const read = vi.hoisted(() => ({ request: undefined as unknown, withdrawals: 0 }))
vi.mock('../sandbox/setup-request.js', async (original) => ({
  ...(await original<typeof import('../sandbox/setup-request.js')>()),
  readSetupStanding: async () => ({ request: read.request, link: '', pairingCode: '' }),
}))
vi.mock('../sandbox/want-setup.js', async (original) => ({
  ...(await original<typeof import('../sandbox/want-setup.js')>()),
  personOffset: async () => undefined,
  withdrawSetupQuotes: async () => {
    read.withdrawals += 1
    return [{ supplier: 'other', askId: 'x', outcome: { kind: 'withdrawn' } }]
  },
}))
const { setUpCommand } = await import('./set-up.js')

const said = async (status: object) => {
  read.request = { ...setup(undefined), status } as SetupRequest
  read.withdrawals = 0
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await setUpCommand(['status'])
  return log.mock.calls.flat().join('\n')
}

describe('avow-sandbox set-up status for a setup that can never land', () => {
  afterEach(() => vi.restoreAllMocks())

  it('withdraws the quotes a moved or ended setup carried and says so, and leaves a waiting one alone', async () => {
    const withdrew = "This agent withdrew 1 firm quote it won't take."
    const moved = { state: 'cancelled', at: NOW, reason: 'setup.moved_to_connect' }
    expect(await said(moved)).toContain(withdrew)
    expect(await said({ state: 'expired', approvedAt: null })).toContain(withdrew)
    expect(await said({ state: 'waiting' })).not.toContain('withdrew')
    expect(read.withdrawals).toBe(0)
  })
})

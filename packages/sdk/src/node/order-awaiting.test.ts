import { describe, expect, it, vi } from 'vitest'
import { AwaitingAdministrator } from '../sandbox/agent.js'
import type { AskedChange } from '../sandbox/requests.js'
import { orderAwaitingAnswer } from './booking-words.js'
import { threadMoveTools } from './thread-tools.js'

const ORDER = 'cd'.repeat(16)
const REQUEST = 'ab'.repeat(16)
const asked = {
  request: { id: REQUEST, expiresAt: 1_800_000_300n, status: { state: 'waiting' } },
  link: 'https://review.test/#request',
} as unknown as AskedChange
const told = { lead: 'Send your person this link.', opened: false }

describe('an order a person has to decide', () => {
  it('says nothing is booked, gives the link, and names the call that carries it on', () => {
    const answer = orderAwaitingAnswer(asked, told, 'order', ORDER)
    expect(answer.isError).toBe(false)
    expect(answer.text).toContain('Nothing is booked yet.')
    expect(answer.text).toContain(asked.link)
    expect(answer.text).toContain(`call order with order ${ORDER}`)
    // The GPU tool can't carry an order on, so it's never named.
    expect(answer.text).not.toMatch(/confirm_booking|—/)
    expect(answer.structured).toMatchObject({ status: 'needs_administrator', order: ORDER })
  })

  it('comes back from negotiate the same way, and the next call sees the thread through again', async () => {
    const negotiate = vi.fn().mockRejectedValue(new AwaitingAdministrator(asked))
    const tools = threadMoveTools(
      async () => ({ threads: async () => [{ orderId: ORDER }], negotiate }) as never,
      { wait: 50, pollEvery: 1, askLead: async () => told },
    )
    for (const times of [1, 2]) {
      const answer = await tools.negotiate({ order: ORDER })
      expect(answer.text).toContain(`call negotiate with order ${ORDER}`)
      expect(answer.structured).toMatchObject({ request: REQUEST, state: 'waiting' })
      expect(negotiate).toHaveBeenCalledTimes(times)
    }
  })
})

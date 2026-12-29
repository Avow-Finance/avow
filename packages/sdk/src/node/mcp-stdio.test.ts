import { afterEach, describe, expect, it } from 'vitest'
import { stdioServer } from '../test/stdio-server.js'
import { avow, TINDERBROOK } from '../test/want-setup-avow.js'

let server: Awaited<ReturnType<typeof stdioServer>> | null = null
let fake: ReturnType<typeof avow> | null = null
afterEach(async () => {
  fake?.end()
  await server?.close()
  server = null
  fake = null
})

/** The built server in a process of its own, against an Avow that takes a budget or doesn't. */
async function start(budgets: boolean) {
  fake = avow({ budgets })
  server = await stdioServer(fake.fetch)
  return { server, fake }
}

/** The person's request, two days out, from someone with no business yet. */
const wanted = () => ({
  what: 'H100 hour',
  quantity: 192,
  deliver_by: `${new Date(Date.now() + 48 * 3600_000).toISOString().slice(0, 19)}+00:00`,
  max_total: 400,
  seller: 'nobody named',
  asked_in_words: '8 H100s for 24 hours, no more than $400',
  business_name: 'Zushi Labs',
  country: 'JP',
})

describe('want over stdio, from an agent whose person has no business', () => {
  it('answers with the budget the page offers, in dollars, and so does every read after it', async () => {
    const { server, fake } = await start(true)
    const told = await server.call('want', wanted())
    expect(told.isError).toBe(false)
    const waiting = {
      at: 'waiting',
      budget: {
        amount: 400,
        weeklyTotal: 1200,
        suppliers: [TINDERBROOK],
        expiry: expect.any(Number),
      },
    }
    expect(told.structuredContent).toMatchObject({
      status: 'waiting_for_approval',
      proposed: { perCommitment: 76.8 },
      setup: waiting,
    })
    for (const name of ['want', 'status']) {
      expect((await server.call(name)).structuredContent).toMatchObject({ setup: waiting })
    }
    expect((await server.call('setup_status')).structuredContent).toMatchObject(waiting)
    expect((await server.call('cancel_setup')).structuredContent).toMatchObject({ at: 'ended' })
    expect(fake.asks).toHaveLength(1)
    expect(server.logged()).toBe('')
  }, 60_000)

  it('answers with no budget where Avow has no setup-choices route', async () => {
    const { server } = await start(false)
    const told = await server.call('want', wanted())
    expect(told.isError).toBe(false)
    expect(told.structuredContent).toMatchObject({
      status: 'waiting_for_approval',
      setup: { at: 'waiting', budget: null },
    })
    expect(server.logged()).toBe('')
  }, 60_000)

  it('answers a want it refuses, and sends nothing', async () => {
    const { server, fake } = await start(true)
    const { asked_in_words: _words, ...unsaid } = wanted()
    const told = await server.call('want', unsaid)
    expect(told.isError).toBe(true)
    expect(told.structuredContent).toMatchObject({ status: 'restate' })
    const unfit = await server.call('want', { ...wanted(), max_total: 1 })
    expect(unfit.structuredContent).toMatchObject({ status: 'no_fit' })
    expect(fake.asks).toEqual([])
    expect(server.logged()).toBe('')
  }, 60_000)
})

import { SERVICE, type SetupRequest, termsHash } from '@avow-finance/spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { savedSetup } from '../sandbox/setup-request.js'
import { type AgentItem, loadAgentItem, saveAgentItem } from '../sandbox/store.js'
import {
  type BookedWant,
  isWantSetup,
  type KeptSetup,
  keepOpenWant,
  keepProposedWant,
  loadPendingWant,
  type PendingWant,
  savePendingWant,
} from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import {
  budgetInput,
  closed,
  listed,
  processOn,
  runCommand,
  unheardFolder,
  wanted,
} from '../test/want-processes.js'
import { avow, TINDERBROOK } from '../test/want-setup-avow.js'
import type { mcpSetup } from './mcp-setup.js'
import { readSetupInput } from './setup-input.js'

/**
 * The same want asked again while the setup open from its folder is another one, or one proposed at
 * an older price. A link is only ever handed back for the booking it approves.
 */

const FIRST = 'ab'.repeat(16)
const SECOND = 'cd'.repeat(16)
const LINK = '#setup-'
const CONNECTED = {
  at: 'connected' as const,
  businessId: 'sandbox-zushi',
  agentId: 'agent',
  expiry: 0,
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  closed.clear()
})

const folder = async (o: Parameters<typeof unheardFolder>[0] = {}) => {
  const f = await unheardFolder(o)
  ends.push(f.fake.end)
  closed.add(1001)
  return f
}

/** A folder that opened a budget after its want's own setup was lost, or heard of and lapsed. */
async function budgetFolder(want: 'never heard' | 'heard and lapsed') {
  const f = await folder({ lost: true })
  if (want === 'heard and lapsed') {
    await f.two.want.call(wanted(192))
    expect(await loadPendingWant(f.two.store)).toMatchObject({ setup: { requestId: FIRST } })
    f.fake.lapse()
    await vi.waitFor(() => expect(f.two.setup.running()).toBe(false), { timeout: 5_000 })
  }
  const kept = await loadPendingWant(f.two.store)
  // Another process on the folder opens the budget, as a second app would.
  const three = processOn(f.dir, f.fake.fetch, 1003)
  const opened = await three.tools.call('set_up_avow', budgetInput())
  expect(opened.structured).toMatchObject({ at: 'waiting' })
  return { ...f, kept, budget: (await savedSetup(three.store))?.requestId as string }
}

describe('a want asked again while a budget is open from its folder', () => {
  it.each(['never heard', 'heard and lapsed'] as const)(
    "never gets the budget's link as its own, its own setup %s",
    async (how) => {
      const { fake, two, budget } = await budgetFolder(how)
      expect(budget).toBe(how === 'never heard' ? FIRST : SECOND)
      const asks = fake.asks.length

      const again = await two.want.call(wanted(192)).catch((error: Error) => error.message)
      expect(again).toContain('setting up a business already')
      expect(again).toContain('cancel_setup first')

      // With no arguments it says the open setup is another, and what to do about each.
      const bare = await two.want.call({})
      expect(bare).toMatchObject({ isError: false, structured: { status: 'other_setup_open' } })
      expect(bare.text).toContain("isn't for this want")
      expect(bare.text).toContain('Nothing was booked')

      // Where it stands is told as the budget it is.
      const status = await two.want.status(0)
      expect(status?.structured).toMatchObject({ at: 'waiting', requestId: budget })

      for (const said of [String(again), bare.text]) {
        expect(said).not.toContain(LINK)
        expect(said).not.toContain('this one booking')
      }
      expect(status?.text).not.toContain('this one booking')
      expect(fake.asks).toHaveLength(asks)
      expect(fake.cancels).toEqual([])
    },
    20_000,
  )

  it('is told so by the command, which asks and cancels nothing', async () => {
    const { fake, two } = await budgetFolder('never heard')
    const said = await runCommand(two, fake.fetch, 192, 'Pairing code')
    expect(said).toContain("isn't for this want")
    expect(said).toContain('npx avow-sandbox set-up cancel')
    expect(said).not.toContain(LINK)
    expect(fake.asks).toHaveLength(1)
    expect(fake.cancels).toEqual([])
  }, 20_000)

  it('gets a setup of its own once that budget is cancelled', async () => {
    const { fake, two } = await budgetFolder('never heard')
    await two.tools.call('cancel_setup', {})
    const told = await two.want.call(wanted(192))
    expect(told.structured).toMatchObject({
      status: 'waiting_for_approval',
      setup: { requestId: SECOND },
    })
    expect((fake.asks.at(-1) as { terms: object }).terms).toHaveProperty('booking')
  }, 20_000)

  it('books afresh within the budget once it was approved, and only when asked in full', async () => {
    const { fake, dir, two } = await budgetFolder('never heard')
    const booked: string[] = []
    const booking = (how: string) => async () => {
      booked.push(how)
      return { text: how, structured: { status: 'booked' }, isError: false }
    }
    const { want } = processOn(dir, fake.fetch, 1004, {
      setup: { standing: async () => ({ state: CONNECTED }) } as unknown as ReturnType<
        typeof mcpSetup
      >,
      book: booking('afresh'),
      bookApproved: booking('the approved booking'),
    })
    expect(await want.booksNext()).toBe(false)
    const bare = await want.call({})
    expect(bare.structured).toMatchObject({ status: 'want_not_approved' })
    expect(booked).toEqual([])
    expect(await loadPendingWant(two.store)).toBeNull()
    await want.call(wanted(192))
    expect(booked).toEqual(['afresh'])
  }, 20_000)

  it("never takes the budget's approval for the kept booking's in the command either", async () => {
    const { fake, two } = await budgetFolder('never heard')
    expect((await loadPendingWant(two.store))?.booked).toBeDefined()
    const { store: connected } = await folderWithAgent('sandbox-zushi', {
      suppliers: [TINDERBROOK],
      categories: ['service'],
    })
    await saveAgentItem(two.store, (await loadAgentItem(connected)) as AgentItem)
    const said = await runCommand(two, fake.fetch, 192)
    expect(said).not.toContain('Booking the one booking your person approved')
    expect(await loadPendingWant(two.store)).toBeNull()
  }, 20_000)

  it('keeps the want while Avow can say nothing of the setup that connected the agent', async () => {
    const { dir, two } = await budgetFolder('never heard')
    const offline = (async () => {
      throw new Error('offline')
    }) as typeof globalThis.fetch
    const { want } = processOn(dir, offline, 1004, {
      setup: { standing: async () => ({ state: CONNECTED }) } as unknown as ReturnType<
        typeof mcpSetup
      >,
    })
    await expect(want.call({})).rejects.toThrow()
    expect(await loadPendingWant(two.store)).not.toBeNull()
    // The status of the agent still answers, and points to want, which asks Avow again.
    expect(await want.booksNext()).toBe(true)
    expect((await want.status(0))?.structured).toMatchObject({ status: 'approved' })
  }, 20_000)
})

/** A kept booking at a dollar more a unit, under the same commitment. */
function dearer(booked: BookedWant): BookedWant {
  const { terms, salt } = booked.booking
  if (terms.template !== SERVICE) throw new Error('a want books a service')
  const { consideration } = terms
  const amount = consideration.amount + 1_000_000n
  const changed = { ...terms, consideration: { ...consideration, amount } }
  return {
    ...booked,
    booking: { ...booked.booking, terms: changed, termsHash: termsHash(changed, salt) },
  }
}

const priced = (dollars: number) => ({ ...listed, unitPrice: BigInt(dollars * 1_000_000) })

describe('a want asked again after its price was cut', () => {
  it('is told what the open link approves, at its own price, and how to start again', async () => {
    const { fake, two, relist } = await folder({ offer: priced(2) })
    relist(priced(1))
    const told = await two.want.call(wanted(192))
    expect(told.text).toContain(`${LINK}${FIRST}`)
    expect(told.text).toContain('This setup books 192 H100 hours for $384 in total')
    expect(told.text).toContain('The best price now is $192')
    expect(told.text).toContain('call cancel_setup')
    expect(told.structured).toMatchObject({
      status: 'waiting_for_approval',
      approves: [{ total: 384 }],
      bestNow: { total: 192 },
    })
    expect(fake.cancels).toEqual([])
  }, 20_000)

  it('is told the same by the command, which never puts the new price above the old link', async () => {
    const { fake, two, relist } = await folder({ offer: priced(2) })
    relist(priced(1))
    const said = await runCommand(two, fake.fetch, 192, LINK)
    expect(said).toContain(`${LINK}${FIRST}`)
    expect(said).toContain('This setup books 192 H100 hours for $384 in total')
    expect(said).toContain('The best price now is $192')
    expect(said).toContain('npx avow-sandbox set-up cancel')
    expect(said).not.toContain('The best fit is this')
    // The run after that carries the same setup on without reading the sellers, and says the same.
    const later = await runCommand(two, fake.fetch, 192, LINK)
    expect(later).toContain('This setup books 192 H100 hours for $384 in total')
    expect(fake.asks).toHaveLength(2)
  }, 20_000)

  it("states the price Avow holds when a fresh quote's answer never reached the folder", async () => {
    const { fake, two } = await folder({ offer: priced(2) })
    const kept = (await loadPendingWant(two.store)) as PendingWant
    const booked = kept.booked as BookedWant
    // The folder still keeps the booking from before the quote it sent, a dollar a unit dearer.
    const older = dearer(booked)
    const option = {
      askId: null,
      booked: older,
      sent: [{ termsHash: booked.booking.termsHash, askId: 'ef'.repeat(16) }],
    }
    await savePendingWant(two.store, { ...kept, booked: older, options: [option] })
    const told = await two.want.call(wanted(192))
    expect(told.text).toContain(`${LINK}${FIRST}`)
    expect(told.text).toContain('for $384 in total')
    expect(told.text).not.toContain('$576')
    expect(told.structured).toMatchObject({ approves: [{ total: 384 }] })
    expect(fake.cancels).toEqual([])
  }, 20_000)

  it('hears no other price when it stayed the same', async () => {
    const { two } = await folder({ offer: priced(2) })
    const told = await two.want.call(wanted(192))
    expect(told.text).toContain('for $384 in total')
    expect(told.text).not.toContain('The best price now')
    expect(told.structured).not.toHaveProperty('bestNow')
  }, 20_000)
})

describe('what an open setup is told by', () => {
  it('leads with what it was for, so a person who gave up knows which ask it was', async () => {
    const { two } = await folder()
    const refused = await two.want.call(wanted(190)).catch((error: Error) => error.message)
    expect(refused).toMatch(
      /^Your person's earlier ask, for 192 H100 hours, by \w{3} \d+ \w{3}, [^,]+, at most \$400, is still open/,
    )
  }, 20_000)

  it('says a budget is one', async () => {
    const f = await folder({ lost: true })
    await processOn(f.dir, f.fake.fetch, 1003).tools.call('set_up_avow', budgetInput())
    // An app that knows nothing of that setup asks from the same folder.
    const refused = await processOn(f.dir, f.fake.fetch, 1004)
      .setup.start(readSetupInput({ ...budgetInput(), name: 'Another agent' }))
      .catch((error: Error) => error.message)
    expect(refused).toMatch(
      /^An earlier setup from this agent, for a budget, is still open, setting up "Zushi Labs"/,
    )
  }, 20_000)
})

describe('which open setup is carried on for a want', () => {
  it.each([
    ["the agent's name", { name: 'Research agent' }],
    ['the country', { country: 'US' }],
    ['the business', { business_name: 'Other KK' }],
  ])(
    'is never one for another than %s given now',
    async (_, given) => {
      const { fake, two } = await folder()
      await expect(two.want.call({ ...wanted(192), ...given })).rejects.toThrow('is still open')
      expect(fake.cancels).toEqual([])
      // The quote got for the setup that wasn't sent goes back, and the open one's stays.
      const kept = await loadPendingWant(two.store)
      expect(kept?.setup?.requestId).toBeNull()
      expect(fake.withdrawnAsks).toHaveLength(1)
      expect(fake.withdrawnAsks).not.toContain(kept?.options?.[0]?.askId)
    },
    20_000,
  )

  it.each([
    [
      'another booking',
      (b: BookedWant): BookedWant => ({
        ...b,
        booking: { ...b.booking, commitmentId: `0x${'99'.repeat(32)}` },
      }),
    ],
    ['the same commitment at another price', dearer],
  ])(
    'is never one carrying %s than the folder kept',
    async (_, other) => {
      const { fake, two } = await folder({ offer: priced(2) })
      const kept = (await loadPendingWant(two.store)) as PendingWant
      await savePendingWant(two.store, {
        ...kept,
        ...(kept.booked ? { booked: other(kept.booked) } : {}),
        ...(kept.options
          ? { options: kept.options.map((k) => ({ ...k, booked: other(k.booked) })) }
          : {}),
      })
      await expect(two.want.call(wanted(192))).rejects.toThrow('is still open')
      expect((await loadPendingWant(two.store))?.setup?.requestId).toBeNull()
      expect(fake.cancels).toEqual([])
    },
    20_000,
  )

  it('is never one under another id or without its bookings, though it asks for the same', async () => {
    const { store } = (await folder()).two
    const kept = (await loadPendingWant(store)) as PendingWant
    const { what, quantity, deliverBy, maxTotal } = kept.want
    const asking = (id: string) =>
      ({
        id,
        status: { state: 'waiting' },
        terms: { asked: { what, quantity, deliverBy, maxTotal } },
      }) as unknown as SetupRequest
    expect(isWantSetup(kept, asking(FIRST))).toBe(false)
    const { booked: _, options: __, ...bargain } = kept
    const named = { ...bargain, setup: { ...(kept.setup as KeptSetup), requestId: FIRST } }
    expect(isWantSetup(named, asking(FIRST))).toBe(true)
    expect(isWantSetup(named, asking(SECOND))).toBe(false)
  }, 20_000)

  it('is never a budget, for a want whose setup carried no booking either', async () => {
    const fake = avow()
    const { store } = processOn((await folder({ lost: true })).dir, fake.fetch, 1005)
    const { booked: _, options: __, ...bargain } = (await loadPendingWant(store)) as PendingWant
    await savePendingWant(store, bargain)
    const proposal = await keepProposedWant(store, bargain)
    const open = (asked?: object) =>
      ({ id: FIRST, terms: { ...(asked ? { asked } : {}) } }) as unknown as SetupRequest
    expect(await keepOpenWant(store, proposal, open())).toBe(false)
    const { what, quantity, deliverBy, maxTotal } = bargain.want
    expect(await keepOpenWant(store, proposal, open({ what, quantity, deliverBy, maxTotal }))).toBe(
      true,
    )
  }, 20_000)
})

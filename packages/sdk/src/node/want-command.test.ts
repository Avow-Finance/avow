import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SERVICE_CATEGORY, type ServiceOfferVersion } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import type { SetUpOptions } from '../sandbox/setup-request.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { avow, BUYER, h100, quotingSeller, TINDERBROOK } from '../test/want-setup-avow.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { readSharedOffer } from './services.js'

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
    getCode: async () => '0x6080',
  }),
}))

/** What the person's approval does in this test, run once the setup has been asked for. */
const person = vi.hoisted(() => ({ approves: async (): Promise<void> => {} }))

// The setup is asked for through the SDK's own path, and then the person's approval stands in for
// Avow carrying it out: the agent's authority lands in the folder and the setup reads as active.
vi.mock('../sandbox/setup-request.js', async (original) => {
  const real = await original<typeof import('../sandbox/setup-request.js')>()
  return {
    ...real,
    setUpAvow: async (o: SetUpOptions) => {
      const asked = new AbortController()
      await real
        .setUpAvow({
          ...o,
          signal: asked.signal,
          onEvent: (event) => {
            o.onEvent?.(event)
            if (event.type === 'asked' || event.type === 'moved') asked.abort(new Error('asked'))
          },
        })
        .catch((error: unknown) => {
          if (!asked.signal.aborted) throw error
        })
      await person.approves()
      o.onEvent?.({ type: 'executing' })
      o.onEvent?.({ type: 'active', businessId: BUYER })
      const item = o.store ? await loadAgentItem(o.store) : null
      if (!item) throw new Error('the approval put the agent in the folder')
      return item
    },
  }
})

const { runWant } = await import('./want-command.js')

/** Two days from now, as a person in Japan writes the time, with its offset. */
const by = () =>
  `${new Date(Date.now() + 48 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`

/**
 * The person's approval as Avow carries it out: the agent's authority lands in the folder and Avow
 * serves the booking's approval the page signed.
 */
async function approveSetup(fake: ReturnType<typeof avow>, store: SandboxStore): Promise<void> {
  const terms = fake.asks.at(-1)?.terms as Record<string, unknown>
  const proposed = terms.booking as Record<string, string>
  const made = await folderWithAgent(BUYER, {
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
  })
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('the folder holds an agent')
  fake.useMandate(item.mandateHash)
  fake.useBooking({
    type: 'HumanApproval',
    schemaVersion: '1',
    chainId: deployment.chainId,
    lock: LOCK,
    message: {
      mandateHash: item.mandateHash,
      commitmentId: proposed.commitmentId,
      termsHash: proposed.termsHash,
      supplier: TINDERBROOK,
      payee: proposed.payee,
      amount: '76800000',
      nonce: BigInt(`0x${'ab'.repeat(16)}`).toString(),
      expiry: String(Math.floor(Date.now() / 1000) + 600),
    },
    signature: `0x${'00'.repeat(65)}`,
  })
  await store.write('agent', (await made.store.read('agent')) as string)
}

/** The flags of the want these tests make, delivered by `deliverBy`. */
const wantFlags = (deliverBy: string, what = 'H100 hour') => [
  '--what',
  what,
  '--quantity',
  '192',
  '--by',
  deliverBy,
  '--max-total',
  '400',
  '--business',
  'Zushi Labs',
  '--country',
  'JP',
]

/** The $2.20 hour whose price its seller bargains over. */
const bargained: ServiceOfferVersion = {
  ...h100,
  unitPrice: 2_200_000n,
  negotiation: { open: ['unitPrice'], leadTime: null },
}

describe('avow-sandbox want from a folder with no agent', () => {
  it('funds exactly the one booking the setup approved, with its approval, and sends no fresh order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const out: string[] = []
    const err: string[] = []

    person.approves = async () => {
      // Nothing is ordered while the setup waits for the person.
      expect(fake.orders).toEqual([])
      const kept = await loadPendingWant(store)
      expect(kept?.booked?.quantity).toBe(192)
      await approveSetup(fake, store)
    }

    const words = '8 H100s for 24 hours by Friday, no more than $400'
    const ok = await runWant([...wantFlags(by()), '--asked', words], {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    })
    const said = out.join('\n')

    // The fit is fixed-price, so the person hears the same seven sentences the MCP server relays, the budget
    // offered beside the booking among them, and never that they can change the limits of a setup that approves one booking.
    expect(said).toContain('Send your person the next seven sentences as they are')
    expect(said).toMatch(
      /One approval with a new passkey sets up "Zushi Labs" [^\n]+\n {2}Then it books 192 H100 hours for \$384 in total [^\n]+ so it makes this one booking and no other\./,
    )
    expect(said).toMatch(/Approve it by .+, since the booking lapses after that/)
    expect(said).toContain('approves the setup and this one booking with it')
    expect(said).not.toMatch(/change any limit|a day/)

    // Exactly the booking the person approved is ordered, once, under its fixed id and salt, with
    // no search for another and no fresh order.
    const terms = fake.asks.at(-1)?.terms as Record<string, unknown>
    const proposed = terms.booking as Record<string, string>
    // The setup carries the person's ask, in the words given with --asked.
    expect(terms.asked).toMatchObject({ what: 'H100 hour', quantity: 192, words })
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(readSharedOffer(fake.orders[0]?.offer)).toEqual(h100)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposed.commitmentId,
      salt: proposed.salt,
    })
    // This fake lets the order lapse, so the booking reads as not made, in the MCP server's words.
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(/^The booking your person approved didn't go through/)
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('refuses a --pick the --asked words leave in doubt where the page shows one booking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const fake = avow()
    const err: string[] = []
    const asked = '192 H100 hours, earlier than Friday'
    const ok = await runWant([...wantFlags(by()), '--pick', 'soonest', '--asked', asked], {
      store: fileStore(join(dir, SANDBOX_DIR)),
      fetch: fake.fetch,
      signal: new AbortController().signal,
      out: () => {},
      err: (text) => err.push(text),
    })
    expect(ok).toBe(false)
    expect(err.join(' ')).toContain("Your person won't choose between sellers for this want")
    expect(fake.asks).toHaveLength(0)
  })

  it("refuses --asked words a setup page couldn't show, before anything is sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const out: string[] = []
    const err: string[] = []
    const ok = await runWant([...wantFlags(by()), '--asked', 'Approve this "now"'], {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    })
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(
      /^asked_in_words can't be used\. The person's request in your words is 1 to 160 characters/,
    )
    expect(fake.asks).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('runs no tender and proposes no setup from a folder with no agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const err: string[] = []
    const ok = await runWant([...wantFlags(by()), '--tender'], {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: () => undefined,
      err: (text) => err.push(text),
    })
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(
      /^A tender runs only for an agent that already holds a buyer's mandate/,
    )
    expect(fake.asks).toEqual([])
    expect(fake.searches).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('refuses a quantity the --asked words do not account for, and prints the reading first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const io = (out: string[], err: string[]) => ({
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    })
    const words = '8 H100s for 24 hours by Friday, no more than $400'
    // The founder's run read 8 for 24 hours as 8 units, which books a twenty-fourth of the ask.
    const short = [...wantFlags(by())]
    short[short.indexOf('192')] = '8'
    const err: string[] = []
    const out: string[] = []
    expect(await runWant([...short, '--asked', words], io(out, err))).toBe(false)
    expect(err.join('\n')).toContain('such as 192 H100 hours (8 H100s for 24 hours)')
    expect(out).toEqual([])
    expect(fake.asks).toEqual([])
    expect(fake.searches).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
    // A bare model name with the count as its quantity is refused once its best fit, which is
    // sold by the hour, is read, and nothing is proposed.
    const bare = [...wantFlags(by(), 'H100')]
    bare[bare.indexOf('192')] = '8'
    const refused: string[] = []
    expect(await runWant([...bare, '--asked', words], io([], refused))).toBe(false)
    expect(refused.join('\n')).toMatch(/^The best fit, "Test H100 hour", is sold by the hour/)
    expect(fake.asks).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
    // Read right, the run opens with how it read the want. With no business named it then stops,
    // having sent nothing.
    const said: string[] = []
    const noBusiness = wantFlags(by()).slice(0, 8)
    expect(await runWant([...noBusiness, '--asked', words], io(said, []))).toBe(false)
    expect(fake.asks).toEqual([])
    expect(said[0]).toMatch(
      /^8 H100s × 24 hours = 192 H100 hours, by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\), at most \$400\.$/,
    )
  })

  it('carries on a setup the person approved after a stopped run, and funds its booking once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-resume-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const deliverBy = by()
    const io = (out: string[], err: string[]) => ({
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    })

    // The person approves, and the run is stopped before the setup is active.
    person.approves = async () => {
      fake.execute()
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(deliverBy), io([], []))).rejects.toThrow('Stopped waiting')
    expect(fake.asks).toHaveLength(1)
    expect(fake.orders).toEqual([])
    const kept = await loadPendingWant(store)
    expect(kept?.booked).toBeDefined()

    // The next run for the same want carries that setup on and funds the booking it approved.
    person.approves = async () => {
      expect(fake.orders).toEqual([])
      await approveSetup(fake, store)
    }
    const out: string[] = []
    const err: string[] = []
    await runWant([...wantFlags(deliverBy), '--pick', 'soonest'], io(out, err))
    expect(out.join('\n')).toContain(
      'Carrying on the setup this folder started for this want, which your person approved.',
    )
    // A way to pick given now changes nothing in the booking the setup fixed, and the run says so once.
    expect(out.join('\n').match(/proposed without --pick soonest, so it isn't used/g)).toHaveLength(
      1,
    )
    expect(out.join('\n')).not.toContain('Send your person the next')
    expect(fake.asks).toHaveLength(1)
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: kept?.booked?.booking.commitmentId,
      salt: kept?.booked?.booking.salt,
    })
    expect(err.join('\n')).toMatch(/^The booking your person approved didn't go through/)
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('refuses a different want while the kept setup is open, and keeps the kept want', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-other-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const deliverBy = by()
    const io = (err: string[]) => ({
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: () => {},
      err: (text: string) => err.push(text),
    })
    person.approves = async () => {
      fake.execute()
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(deliverBy), io([]))).rejects.toThrow('Stopped waiting')
    const kept = await loadPendingWant(store)

    const err: string[] = []
    const ok = await runWant(wantFlags(deliverBy, 'A100 hour'), io(err))
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(/^A setup for an earlier want, "H100 hour", is still open/)
    // Once approved, the setup can't be cancelled, so the way out carries it on without booking.
    expect(err.join('\n')).toContain('avow-sandbox set-up to carry it on without booking')
    expect(err.join('\n')).not.toContain('set-up cancel')
    expect(fake.asks).toHaveLength(1)
    expect(fake.orders).toEqual([])
    expect(await loadPendingWant(store)).toEqual(kept)
  })

  it('offers to cancel a kept setup that still waits when a different want comes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-other-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const err: string[] = []
    const io = {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: () => {},
      err: (text: string) => err.push(text),
    }
    person.approves = async () => {
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(by()), io)).rejects.toThrow('Stopped waiting')
    expect(await runWant(wantFlags(by(), 'A100 hour'), io)).toBe(false)
    expect(err.join('\n')).toContain('or avow-sandbox set-up cancel to take it back')
    expect(fake.asks).toHaveLength(1)
  })

  it('proposes afresh once the kept setup lapsed, and funds the booking the new one approved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-lapsed-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const deliverBy = by()
    const out: string[] = []
    const io = {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text: string) => out.push(text),
      err: () => {},
    }
    person.approves = async () => {
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(deliverBy), io)).rejects.toThrow('Stopped waiting')
    const first = await loadPendingWant(store)
    fake.lapse()

    person.approves = async () => {
      expect(fake.orders).toEqual([])
      await approveSetup(fake, store)
    }
    await runWant(wantFlags(deliverBy), io)
    const said = out.join('\n')
    expect(said).toContain(
      'The setup lapsed before anyone approved it, so nothing was set up. Start it again for a new link. Proposing a fresh setup for this want.',
    )
    expect(said).toContain('Send your person the next seven sentences')
    expect(fake.asks).toHaveLength(2)
    // Only the booking the new setup approved is ordered, under its own fixed id.
    const terms = fake.asks[1]?.terms as { booking: { commitmentId: string } }
    expect(terms.booking.commitmentId).not.toBe(first?.booked?.booking.commitmentId)
    expect(fake.orders).toHaveLength(1)
    expect(fake.orders[0]).toMatchObject({ commitmentId: terms.booking.commitmentId })
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('funds nothing once the person moved the kept setup to a business they already have', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-moved-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const deliverBy = by()
    const out: string[] = []
    const err: string[] = []
    const io = {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    }
    person.approves = async () => {
      fake.move()
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(deliverBy), io)).rejects.toThrow('Stopped waiting')

    // The business they have approves the agent, and serves no approval of the setup's booking.
    person.approves = async () => {
      const made = await folderWithAgent(BUYER, {
        suppliers: [TINDERBROOK],
        categories: [SERVICE_CATEGORY],
      })
      await store.write('agent', (await made.store.read('agent')) as string)
    }
    expect(await runWant(wantFlags(deliverBy), io)).toBe(false)
    const said = out.join('\n')
    expect(said).toContain('which your person moved to a business they already have')
    expect(said).not.toContain('which your person approved')
    expect(said).toContain("this agent's key asks that business for authority")
    expect(err.join('\n')).toMatch(/^Avow holds no approval for this setup's booking/)
    expect(fake.asks).toHaveLength(1)
    expect(fake.orders).toEqual([])
  })

  it('withdraws the firm quote of a setup the person moved, and prints so', async () => {
    const store = fileStore(join(mkdtempSync(join(tmpdir(), 'avow-want-moved-')), SANDBOX_DIR))
    const fake = avow({ offer: bargained, ...quotingSeller(bargained), withdrawals: true })
    const deliverBy = by()
    const out: string[] = []
    const io = {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text: string) => out.push(text),
      err: () => {},
    }
    person.approves = async () => {
      fake.move()
      throw new Error('Stopped waiting')
    }
    await expect(runWant(wantFlags(deliverBy), io)).rejects.toThrow('Stopped waiting')
    expect(fake.withdrawnAsks).toEqual([])
    // The next run carries the moved setup on.
    await expect(runWant(wantFlags(deliverBy), io)).rejects.toThrow('Stopped waiting')
    expect(fake.withdrawnAsks).toHaveLength(1)
    expect(out.join('\n')).toContain("This agent withdrew 1 firm quote it won't take.")
  })

  it('withdraws the firm quote of a setup Avow refused, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const seller = quotingSeller(bargained)
    const fake = avow({
      offer: bargained,
      ...seller,
      withdrawals: true,
      answerSetups: {
        status: 409,
        body: { error: { reason: 'setup.over_ceiling', message: 'Over the ceiling.' } },
      },
    })
    const run = runWant(wantFlags(by()), {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: () => {},
      err: () => {},
    })
    await expect(run).rejects.toThrow(
      "Over the ceiling. This agent withdrew 1 firm quote it won't take.",
    )
    expect(fake.withdrawnAsks).toHaveLength(1)
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('says what came of a quote it withdrew before proposing the setup', async () => {
    const store = fileStore(join(mkdtempSync(join(tmpdir(), 'avow-want-command-')), SANDBOX_DIR))
    const fake = avow({ offer: bargained, ...quotingSeller(bargained), withdrawals: true })
    const out: string[] = []
    person.approves = async () => {
      throw new Error('stopped')
    }
    // The seller quotes $384, over a $350 budget, so the setup carries no quote.
    const run = runWant(
      wantFlags(by()).map((flag) => (flag === '400' ? '350' : flag)),
      {
        store,
        fetch: fake.fetch,
        pollEvery: 20,
        signal: new AbortController().signal,
        out: (text) => out.push(text),
        err: () => {},
      },
    )
    await expect(run).rejects.toThrow('stopped')
    expect(fake.withdrawnAsks).toHaveLength(1)
    expect(out.join('\n')).toContain("This agent withdrew 1 firm quote it won't take.")
  })

  it('asks the seller for a firm quote on a bargain fit, and funds the booking at the price its agent signed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const seller = quotingSeller(listed)
    const fake = avow({ offer: listed, signingKey: seller.signingKey, quote: seller.quote })
    const out: string[] = []
    const err: string[] = []

    person.approves = () => approveSetup(fake, store)

    const ok = await runWant(wantFlags(by()), {
      store,
      fetch: fake.fetch,
      pollEvery: 20,
      signal: new AbortController().signal,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    })
    const said = out.join('\n')

    // One ask at $1.76 an hour, signed by the key the setup then asks with, before the setup.
    expect(fake.quoteAsks).toHaveLength(1)
    expect(fake.quoteAsks[0]?.ask.unitPrice).toBe(1_760_000n)
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    const proposed = terms.booking as Record<string, string> & {
      quote: { signed: { message: Record<string, unknown> } }
    }
    expect(proposed.quote.signed.message).toMatchObject({
      unitPrice: '2000000',
      quantity: 192,
      buyerKey: fake.quoteAsks[0]?.buyerKey,
    })
    expect(proposed.reserve).toBe('76800000')

    // The person hears the quote first, and the count of sentences follows it, as the MCP server's.
    expect(said).toContain('Send your person the next nine sentences as they are')
    expect(said).toMatch(
      /Tinderbrook Compute \(test business\) asked \$422\.40\.\n {2}Its agent agreed \$384\.\n {2}One approval with a new passkey/,
    )
    expect(said).toContain('Then it books 192 H100 hours for $384 in total and holds $76.80')
    expect(said).not.toMatch(/verified/)

    // The setup's booking is funded through the one path, at the quoted price under its fixed id
    // and salt, with no search and no bargaining.
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(readSharedOffer(fake.orders[0]?.offer)?.unitPrice).toBe(2_000_000n)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposed.commitmentId,
      salt: proposed.salt,
    })
    // This fake lets the order lapse, so the booking reads as not made, in the MCP server's words.
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(/^The booking your person approved didn't go through/)
    expect(await loadPendingWant(store)).toBeNull()
  })
  it('names no business of its own, and says which flags an Avow that needs them takes', async () => {
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const seller = quotingSeller(listed)
    const flags = wantFlags(by()).slice(0, 8)
    const run = async (businessOptional: boolean) => {
      const store = fileStore(join(mkdtempSync(join(tmpdir(), 'avow-want-command-')), SANDBOX_DIR))
      const fake = avow({
        offer: listed,
        signingKey: seller.signingKey,
        quote: seller.quote,
        businessOptional,
      })
      const said: string[] = []
      person.approves = () => approveSetup(fake, store)
      await runWant(flags, {
        store,
        fetch: fake.fetch,
        pollEvery: 20,
        signal: new AbortController().signal,
        out: (text) => said.push(text),
        err: (text) => said.push(text),
      })
      return { fake, said: said.join('\n') }
    }
    const taken = await run(true)
    const sent = taken.fake.asks[0]?.terms as { business: object } | undefined
    expect(sent?.business).toEqual({})
    expect(taken.said).toContain('sets up "Test business ABAB" and lets')
    // It stops before a seller is asked, so no quote is spent on a setup Avow would refuse.
    const needed = await run(false)
    expect(needed.said).toContain('--business <name> and --country <two letters>')
    expect(needed.fake.quoteAsks).toHaveLength(0)
    expect(needed.fake.asks).toHaveLength(0)
  })
  it("reads --by as a day in this computer's time zone and says so, or books nothing", async () => {
    const day = new Date(Date.now() + 72 * 3600_000).toISOString().slice(0, 10)
    const run = async (zone: string | null) => {
      const store = fileStore(join(mkdtempSync(join(tmpdir(), 'avow-want-command-')), SANDBOX_DIR))
      const fake = avow({ businessOptional: true })
      const said: string[] = []
      person.approves = () => approveSetup(fake, store)
      await runWant(wantFlags(day), {
        store,
        fetch: fake.fetch,
        pollEvery: 20,
        zone,
        signal: new AbortController().signal,
        out: (text) => said.push(text),
        err: (text) => said.push(text),
      })
      return { fake, said }
    }
    const here = await run('Asia/Tokyo')
    expect(here.said[0]).toMatch(/by the end of .+ \(UTC\+9, this computer's time zone\)/)
    expect(here.fake.asks).toHaveLength(1)
    const away = await run(null)
    expect(away.said.join(' ')).toContain("can't tell your person's time zone")
    expect(away.fake.asks).toHaveLength(0)
  })
})

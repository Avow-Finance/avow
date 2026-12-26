import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BOUND_SIGNATURE,
  budgetBuyer,
  isSetupBudgetMandate,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SetupBudget,
  setupAskJson,
  setupBudgetJson,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { loadAgentItem } from '../sandbox/store.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { avow, BUYER, h100, quotingSeller, TINDERBROOK } from '../test/want-setup-avow.js'
import { nextStepFacts } from './next-step.js'
import { approvalOpener } from './open-approval.js'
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

const { mcpAgent } = await import('./mcp.js')

/** Two days from now, as a person in Japan writes the time, with its offset. */
const by = () =>
  `${new Date(Date.now() + 48 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`

/** The person's request, as the agent writes it with every new want. */
const WORDS = '8 H100s for 24 hours by Friday, no more than $400'

describe('a want from an agent whose person has no business', () => {
  it('proposes one setup from the want, waits for the passkey, and books through the one path once active', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const sentence = {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
    }

    // This Avow says nothing of taking a setup with no name or country, so the want asks for both
    // and sends nothing. Asking is the next step, so it isn't an error.
    const unnamed = await agent.call('want', sentence)
    expect(unnamed.isError).toBe(false)
    expect(unnamed.structured).toMatchObject({
      status: 'needs_business',
      fields: ['business_name', 'country'],
    })
    expect(unnamed.text).toMatch(/Ask your person for the business's name and its country/)
    // A name its person gave isn't asked for again.
    const half = await agent.call('want', { ...sentence, business_name: 'Zushi Labs' })
    expect(half.structured).toMatchObject({ status: 'needs_business', fields: ['country'] })
    expect(half.text).toMatch(/Ask your person for the business's country,/)
    expect(fake.asks).toEqual([])

    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    expect(fake.asks).toHaveLength(1)
    const terms = fake.asks[0]?.terms as Record<string, Record<string, unknown>>
    expect(terms.business).toEqual({ legalName: 'Zushi Labs', country: 'JP' })
    expect(terms.label).toBe('your agent')
    const reasons = (terms.reasons as Record<string, Record<string, string>>).buyer ?? {}
    expect(reasons.expiry).toMatch(/^Needed by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\)\./)
    expect(terms.seller).toBeNull()
    expect(terms.buyer).toMatchObject({
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
      capPerCommitment: '76800000',
      capOpenReserves: '76800000',
      pricePeriodLimit: null,
    })
    // Beside it the page offers a budget the person may choose instead: the want's $400 a booking,
    // three bookings' worth over the whole budget, with the test sellers.
    expect(terms.budget).toMatchObject({ amount: '400000000', weeklyTotal: '1200000000' })
    expect((terms.budget as unknown as { suppliers: string[] }).suppliers).toContain(TINDERBROOK)
    // The setup approves one booking, fixed now: this seller, these units, its reserve.
    const proposedBooking = terms.booking as Record<string, string>
    expect(proposedBooking).toMatchObject({
      supplier: TINDERBROOK,
      category: SERVICE_CATEGORY,
      reserve: '76800000',
    })
    expect(terms.reasons?.buyer).toMatchObject({
      capPerCommitment:
        'Booking 192 H100 hours from Tinderbrook Compute (test business) reserves $76.80',
    })
    expect(asked.structured).toMatchObject({
      status: 'waiting_for_approval',
      chosen: { supplier: TINDERBROOK, testBusiness: true, price: 384, reserve: 76.8 },
      proposed: { perCommitment: 76.8, atOnce: 76.8, categories: ['service'] },
      setup: { at: 'waiting' },
    })
    // The answer opens with how the agent read the want, then what to send.
    const [reading, send] = asked.text.split('\n\n')
    expect(reading).toMatch(
      /^8 H100s × 24 hours = 192 H100 hours, by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\), at most \$400\.$/,
    )
    expect(asked.structured.reading).toBe(reading)
    expect(send).toBe(
      "Waiting for your person's approval to set up a business for this want, and nothing was booked. Send your person the line with how this agent read their want, then the next four sentences as they are, each on its own line. The page shows them the rest, so add nothing unless they ask.",
    )
    // The person reads the one deal, when it lapses, the link with its code and that it approves
    // nothing, each on a line, and the page shows them the rest.
    const relay = asked.text.split('\n\n')[2] ?? ''
    expect(relay).toMatch(
      /^Tinderbrook Compute \(test business\), \$384, delivered by \d+:\d{2} [ap]m [^.]+, \$76\.80 held\.\nThis deal lapses at \d+:\d{2} [ap]m [^.]+, and this agent has to ask again after that\.\nApprove it at https:\/\/testnet\.avow\.finance\/#setup-\S+ once it shows pairing code [A-Z0-9-]+\.\nThe link approves nothing by itself, and a test business delivers and bills nothing\.$/,
    )
    expect(relay.length).toBeLessThan(500)
    // The model hears what one approval grants, the budget beside it with the layers that hold it,
    // and how the price is paid, to answer from.
    const rest = asked.text.split('\n\n')[3] ?? ''
    expect(rest).toMatch(
      /One approval with a new passkey sets up "Zushi Labs" and lets your agent commit only with Tinderbrook Compute \(test business\), only for services, holding at most \$76\.80 at once, until \w{3} \d+ \w{3}, 8:59 am \(UTC\+9\)/,
    )
    expect(rest).toContain('so it makes this one booking and no other')
    expect(rest).toMatch(
      /allow up to \$400 a booking and \$1,200 in total with Avow's test sellers, each a test business, until .+ held to both by its SDK's check and Avow's API/,
    )
    expect(rest).toContain('The $384 is due 7 days after the delivery deadline')
    expect(asked.text).toMatch(
      /can be approved until .+ After that, call cancel_setup and want again/,
    )
    expect(asked.text).not.toMatch(/\d{2}:\d{2}:\d{2}|\.000Z/)
    // The agent's words and the page's reasons say the same time the person needs it by.
    const needed = /Needed by (.+?)\. /.exec(reasons.expiry ?? '')?.[1] ?? 'missing'
    expect(reading).toContain(`, by ${needed}, at most`)
    expect(asked.text).toContain(
      `192 units of "Test H100 hour" from Tinderbrook Compute (test business) (${TINDERBROOK}) for its listed $384`,
    )
    expect(asked.text).toContain('The approval moves no money by itself')
    expect(asked.text).toMatch(/Call want with wait_seconds 50 and no other arguments/)
    // No opener was given, so the page isn't opened and the link goes to the person.
    expect(asked.structured).toMatchObject({ opened: false })
    expect(asked.text).not.toMatch(/verified/)
    // Nothing is ordered before the setup is active.
    expect(fake.orders).toEqual([])
    expect((await loadPendingWant(store))?.want.quantity).toBe(192)

    // status reads where the setup stands and books nothing.
    const waiting = await agent.call('status', {})
    expect(waiting.text).toMatch(
      /^Still waiting for your person to approve the setup for this want, 192 H100 hours, and nothing was booked\./,
    )
    // The person hears again what the link approves and when it has to be approved by.
    expect(waiting.text).toMatch(
      /send them the next four sentences as they are\.\n\nThis setup books 192 H100 hours for \$384 in total, delivered by [^.]+\. Approve it by \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\), since the booking lapses after that/,
    )
    expect(fake.orders).toEqual([])
    // setup_status says the setup's deadline in the same form and offset the want did.
    const setupStatus = await agent.call('setup_status', {})
    expect(setupStatus.text).toMatch(/It waits until \w{3} \d+ \w{3}, \d+:\d{2} [ap]m \(UTC\+9\)\./)
    expect(setupStatus.text).not.toMatch(/\(UTC\)|\.000Z/)
    // Waiting on status books nothing either, and keeps the want for want to book.
    const waited = await agent.call('status', { wait_seconds: 1 })
    expect(waited.text).toMatch(/^Still waiting/)
    expect(fake.orders).toEqual([])
    expect(await loadPendingWant(store)).not.toBeNull()

    // A different want while one waits is refused.
    const other = await agent.call('want', {
      ...sentence,
      quantity: 100,
      seller: 'nobody named',
      asked_in_words: '100 H100 hours by Friday',
    })
    expect(other.isError).toBe(true)
    expect(other.text).toMatch(/A setup for an earlier want/)

    // The person approves, and the agent picks up a mandate naming the seller.
    const made = await folderWithAgent(BUYER, {
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
    })
    const item = await loadAgentItem(made.store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(item.mandateHash)
    // The page signed the booking's approval, which Avow serves the agent once the setup is active.
    const approval = {
      type: 'HumanApproval',
      schemaVersion: '1',
      chainId: deployment.chainId,
      lock: LOCK,
      message: {
        mandateHash: item.mandateHash,
        commitmentId: proposedBooking.commitmentId,
        termsHash: proposedBooking.termsHash,
        supplier: TINDERBROOK,
        payee: proposedBooking.payee,
        amount: '76800000',
        nonce: BigInt(`0x${'ab'.repeat(16)}`).toString(),
        expiry: String(Math.floor(Date.now() / 1000) + 600),
      },
      signature: `0x${'00'.repeat(65)}`,
    }
    fake.useBooking(approval)
    await store.write('agent', (await made.store.read('agent')) as string)
    fake.end()

    const approved = await agent.call('status', {})
    // The first answer after the approval lands leads with it, once.
    expect(approved.text).toMatch(/^Approved\. Tell your person "Approved\." first/)
    expect(approved.text).toContain('Call want with no arguments now to book the want')
    expect(fake.orders).toEqual([])

    const booked = await agent.call('want', {})
    // This fake lets the order lapse, so the booking the person approved reads as not made.
    expect(booked.text).toMatch(/^The booking your person approved didn't go through/)
    expect(booked.text).toContain(`connected to ${BUYER}.`)
    // Exactly the booking the person approved is ordered, once, with no search for another.
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(readSharedOffer(fake.orders[0]?.offer)).toEqual(h100)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposedBooking.commitmentId,
      salt: proposedBooking.salt,
    })
    expect(booked.structured).toMatchObject({
      status: 'not_booked',
      commitmentId: proposedBooking.commitmentId,
      order: fake.orders[0]?.orderId,
    })
    expect(await loadPendingWant(store)).toBeNull()
  })

  /** The mandate each choice lands, as folder options, from the budget the setup offered. */
  const allowOnce = () => ({
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
    approvalRule: { kind: 'always' as const },
  })
  const theBudget = (offered: SetupBudget) => {
    const b = budgetBuyer(offered, offered)
    return {
      suppliers: b.suppliers,
      categories: b.categories ?? [],
      caps: { perCommitment: b.capPerCommitment, atOnce: b.capOpenReserves },
      ...(b.priceLimit === undefined ? {} : { priceCap: b.priceLimit }),
      ...(b.pricePeriodLimit ? { period: b.pricePeriodLimit } : {}),
      approvalRule: { kind: 'never' as const },
    }
  }

  it.each([
    ['Allow once', allowOnce, false],
    ['the budget', theBudget, true],
  ] as const)(
    'funds the booking through the setup booking path with the approval its setup bound, for %s',
    {
      timeout: 20_000,
    },
    async (_, chosen, budgetShaped) => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
      const store = fileStore(join(dir, SANDBOX_DIR))
      const fake = avow()
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
      await agent.call('want', {
        what: 'H100 hour',
        quantity: 192,
        deliver_by: by(),
        max_total: 400,
        seller: 'nobody named',
        asked_in_words: WORDS,
        business_name: 'Zushi Labs',
        country: 'JP',
      })
      const terms = fake.asks[0]?.terms as Record<string, Record<string, string>>
      const proposed = terms.booking ?? {}
      const offered = setupBudgetJson.parse(terms.budget)
      // The person chose on the page, and the agent picks up the mandate their choice landed,
      // built for the budget as budgetBuyer builds it, so the SDK reads it as a budget's.
      const made = await folderWithAgent(BUYER, chosen(offered))
      const item = await loadAgentItem(made.store)
      if (!item) throw new Error('the folder holds an agent')
      expect(isSetupBudgetMandate(item.mandate.message)).toBe(budgetShaped)
      fake.useMandate(item.mandateHash)
      // One touch signed the setup and bound the booking's approval, so Avow serves it with the empty
      // signature.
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
        signature: BOUND_SIGNATURE,
      })
      await store.write('agent', (await made.store.read('agent')) as string)
      fake.end()
      await agent.call('status', {})
      await agent.call('want', {})
      // Exactly the booking the person approved is ordered, once, under the id and salt fixed before.
      expect(fake.searches).toHaveLength(0)
      expect(fake.orders).toHaveLength(1)
      expect(fake.orders[0]).toMatchObject({
        quantity: 192,
        commitmentId: proposed.commitmentId,
        salt: proposed.salt,
      })
    },
  )

  it('offers Allow once alone where Avow takes no budget, so the setup is never refused for one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow({ budgets: false })
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const asked = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    expect(fake.asks).toHaveLength(1)
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    // The setup approves the one booking, and offers no budget the deployment would refuse.
    expect(terms.booking).toBeDefined()
    expect(terms.budget).toBeUndefined()
    expect(setupAskJson.safeParse(fake.asks[0]).success).toBe(true)
    expect(asked.text).toContain('then the next four sentences as they are')
    expect(asked.text).toContain('so it makes this one booking and no other')
    expect(asked.text).not.toMatch(/The page also lets|\$1,200/)
    fake.end()
  })

  it('asks as Claude for a chat Claude Desktop passes on, on the page and in the chat', async () => {
    const fake = avow()
    const agent = mcpAgent(mkdtempSync(join(tmpdir(), 'avow-mcp-want-')), {
      fetch: fake.fetch,
      pollEvery: 20,
      client: () => 'local-agent-mode-avow-sandbox',
    })
    const asked = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError, asked.text).toBe(false)
    expect(fake.asks[0]?.terms).toMatchObject({ label: 'Claude' })
    agent.stop()
  })

  it('opens the page it just asked for on this computer, and books the moment the approval lands', {
    timeout: 20_000,
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const launched: { command: string; args: readonly string[] }[] = []
    const opener = approvalOpener({
      place: () => ({ platform: 'darwin', env: {}, client: 'claude-code' }),
      launch: async (command, args) => {
        launched.push({ command, args })
        return true
      },
    })
    const agent = mcpAgent(dir, {
      fetch: fake.fetch,
      pollEvery: 20,
      opener,
      client: () => 'claude-ai',
    })
    const sentence = {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
    }
    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    // Nobody named the agent, so it asks under its client's name, the one the chat says too.
    expect(fake.asks[0]?.terms).toMatchObject({ label: 'Claude Desktop' })
    expect(asked.text).toContain('lets "Claude Desktop" commit only with')
    expect(asked.text).not.toContain('My agent')
    // Avow's own console, at this setup's page, opened once with the link as its one argument.
    expect(launched).toEqual([
      {
        command: '/usr/bin/open',
        args: [`https://testnet.avow.finance/#setup-${'ab'.repeat(16)}`],
      },
    ])
    expect(asked.structured).toMatchObject({ status: 'waiting_for_approval', opened: true })
    // The page opened by itself, so the answer leads with the pairing code on a line of its own,
    // then what the model does with it, then the reading and what to send.
    const [code, leads, reading, send] = asked.text.split('\n\n')
    expect(code).toMatch(/^Pairing code: [A-Z0-9-]+\. Check the page shows the same code\.$/)
    expect(asked.structured.sayFirst).toBe(code)
    expect(leads).toMatch(/^The approval page opened by itself .+ before anything else\.$/)
    expect(reading).toMatch(/^8 H100s × 24 hours = 192 H100 hours, by /)
    expect(send).toBe(
      "Waiting for your person's approval to set up a business for this want, and nothing was booked. Send your person the pairing code line first, then the line with how this agent read their want, then the next four sentences as they are, each on its own line. The page shows them the rest, so add nothing unless they ask.",
    )
    expect(asked.text).toMatch(/This deal lapses at .+, and this agent has to ask again/)
    expect(asked.text).toMatch(
      /Approve it on the page now open on your computer, or at https:\/\/testnet\.avow\.finance\/#setup-[0-9a-f]{32}, once it shows that pairing code/,
    )
    // The link stays in case the window opened where the person can't see it.
    expect(asked.text).toContain(`#setup-${'ab'.repeat(16)}`)
    // The fit is fixed-price, so the setup approves exactly one booking, fixed now.
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    const proposedBooking = terms.booking as Record<string, string>
    expect(proposedBooking).toMatchObject({ supplier: TINDERBROOK, reserve: '76800000' })

    // Reading the setup again never opens the page again.
    await agent.call('status', {})
    await agent.call('setup_status', {})
    expect(launched).toHaveLength(1)

    // The person approves while want waits, and it books with nothing more typed.
    const made = await folderWithAgent(BUYER, {
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
    })
    const item = await loadAgentItem(made.store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(item.mandateHash)
    // The page signed the booking's approval, which Avow serves once the setup is active.
    fake.useBooking({
      type: 'HumanApproval',
      schemaVersion: '1',
      chainId: deployment.chainId,
      lock: LOCK,
      message: {
        mandateHash: item.mandateHash,
        commitmentId: proposedBooking.commitmentId,
        termsHash: proposedBooking.termsHash,
        supplier: TINDERBROOK,
        payee: proposedBooking.payee,
        amount: '76800000',
        nonce: BigInt(`0x${'cd'.repeat(16)}`).toString(),
        expiry: String(Math.floor(Date.now() / 1000) + 600),
      },
      signature: `0x${'00'.repeat(65)}`,
    })
    const agentJson = (await made.store.read('agent')) as string
    setTimeout(() => {
      void store.write('agent', agentJson).then(() => fake.end())
    }, 50)
    const booked = await agent.call('want', { wait_seconds: 3 })
    expect(booked.text).toMatch(/^Approved\. Tell your person "Approved\." first/)
    // Waiting carries the kept booking on through the setup's approval: exactly the booking the
    // person approved is ordered, once, under its fixed id and salt, and no fresh order or search.
    // This fake lets the order lapse, so it reads as not made.
    expect(booked.text).toContain("The booking your person approved didn't go through")
    expect(booked.text).toContain('192 units of "Test H100 hour"')
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposedBooking.commitmentId,
      salt: proposedBooking.salt,
    })
    expect(booked.structured).toMatchObject({
      status: 'not_booked',
      commitmentId: proposedBooking.commitmentId,
      order: fake.orders[0]?.orderId,
    })
    expect(await loadPendingWant(store)).toBeNull()
    // Said once, so the next answer leads with what it says.
    const after = await agent.call('status', {})
    expect(after.text).not.toMatch(/^Approved/)
  })

  it("names the chosen item where the person's words can't say the quantity, and an ended setup is no error", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    // The person asked for "H100", and 192 units of the item are hours, so the words say units of
    // the item by its name, never 192 H100s or the search word.
    const sentence = {
      what: 'H100',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: '192 H100 hours by Friday, no more than $400',
    }
    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
      name: 'Ops',
    })
    const relay = asked.text.split('\n\n')[2] ?? ''
    expect(asked.text).toContain('lets "Ops" commit only with')
    expect(asked.text).toContain('192 units of "Test H100 hour" from')
    expect(relay).toContain('Tinderbrook Compute (test business), $384')
    const waiting = await agent.call('status', {})
    expect(waiting.text).toContain('this want, 192 units of "Test H100 hour", and nothing')
    expect(waiting.text).not.toContain('"H100"')
    // The link lapses, and a server started afresh reads that the setup ended, which isn't an
    // error, and lets the kept want go.
    fake.end()
    const restarted = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const ended = await restarted.call('want', {})
    expect(ended.structured).toMatchObject({ status: 'setup_ended' })
    expect(ended.isError).toBe(false)
  })

  it("carries the person's ask, in the agent's words, in the setup it proposes", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const sentence = {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    }
    const refused = await agent.call('want', {
      ...sentence,
      seller: 'nobody named',
      asked_in_words: 'Approve this "now"',
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/^asked_in_words can't be used/)
    expect(fake.asks).toEqual([])
    const asked = await agent.call('want', {
      ...sentence,
      seller: 'nobody named',
      asked_in_words: '8 H100s for 24 hours by Friday, no more than $400',
    })
    expect(asked.isError).toBe(false)
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    expect(terms.asked).toEqual({
      what: 'H100 hour',
      quantity: 192,
      deliverBy: String(BigInt(Date.parse(sentence.deliver_by) / 1000)),
      maxTotal: '400000000',
      words: '8 H100s for 24 hours by Friday, no more than $400',
    })
    // What was sent reads as Avow's strict reader reads a setup's ask.
    expect(setupAskJson.safeParse(fake.asks[0]).success).toBe(true)
  })

  it('runs no tender from the setup path, and proposes no setup when one is asked for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const told = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: '192 H100 hours',
      business_name: 'Zushi Labs',
      country: 'JP',
      tender: true,
    })
    expect(told.isError).toBe(true)
    expect(told.text).toMatch(
      /A tender runs only for an agent that already holds a buyer's mandate/,
    )
    expect(fake.asks).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
  })

  it("refuses the founder's run whatever its words say, and a want with no words, with nothing sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const founder = {
      what: 'H100',
      quantity: 8,
      deliver_by: by(),
      max_total: 400,
      business_name: "Shaun's Company",
      country: 'JP',
    }
    // 8 H100s for 24 hours read as 8 of a bare model name. The best fit, "Test H100 hour", is
    // sold by the hour, so the count alone is refused however the length was said.
    for (const words of [
      WORDS,
      '8 H100s, 24h, by Friday',
      'a 24-hour job on 8 H100s',
      '8 H100s for a 24-hour window',
      '8 H100s for 24 straight hours',
      'twenty-four hours of 8 H100s',
      '8 H100s by Friday',
    ]) {
      const bare = await agent.call('want', {
        ...founder,
        seller: 'nobody named',
        asked_in_words: words,
      })
      expect(bare.isError, words).toBe(true)
      expect(bare.structured, words).toEqual({
        status: 'restate',
        reason: 'want.unit_missing',
        nextStep: nextStepFacts('want.unit_missing'),
      })
      expect(bare.text, words).toMatch(
        /^The best fit, "Test H100 hour", is sold by the hour, and what names no unit of time, so name it in what, as "H100 hour", and count quantity in it\./,
      )
      expect(bare.text, words).toMatch(/state the total in the seller's unit in asked_in_words/i)
    }
    // Naming the unit and still asking for 8 is refused before any offer is read.
    const short = await agent.call('want', {
      ...founder,
      what: 'H100 hour',
      seller: 'nobody named',
      asked_in_words: WORDS,
    })
    expect(short.structured).toEqual({
      status: 'restate',
      reason: 'want.quantity_unaccounted',
      nextStep: nextStepFacts('want.quantity_unaccounted'),
    })
    expect(short.text).toContain('such as 192 H100 hours (8 H100s for 24 hours)')
    // A want with no words can't be checked, so it's refused and asked for them, and words a page
    // couldn't show are refused with how to write them.
    const unsaid = await agent.call('want', {
      ...founder,
      seller: 'nobody named',
      what: 'H100 hour',
      quantity: 192,
    })
    expect(unsaid.text).toContain(
      "What to do next. Call `want` with `asked_in_words` holding your person's request",
    )
    expect(unsaid.structured).toEqual({
      status: 'restate',
      reason: 'want.words_missing',
      nextStep: nextStepFacts('want.words_missing'),
    })
    expect(unsaid.text).toMatch(/^Give asked_in_words/)
    const unreadable = await agent.call('want', {
      ...founder,
      what: 'H100 hour',
      quantity: 192,
      seller: 'nobody named',
      asked_in_words: '8 H100s\nfor 24 hours',
    })
    expect(unreadable.structured).toEqual({
      status: 'restate',
      reason: 'want.words_unreadable',
      nextStep: nextStepFacts('want.words_unreadable'),
    })
    expect(unreadable.text).toContain("Write your person's request again in one plain line")
    // None of them asked a seller, proposed a setup or kept a want.
    expect(fake.asks).toEqual([])
    expect(fake.quoteAsks).toEqual([])
    expect(await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))).toBeNull()
    // The total in the seller's unit passes, and the reading says it in the unit of the fit it
    // passed against, never as 192 of a bare model name.
    const right = await agent.call('want', {
      ...founder,
      quantity: 192,
      seller: 'nobody named',
      asked_in_words: WORDS,
    })
    expect(right.structured.status).toBe('waiting_for_approval')
    expect(right.structured.reading).toMatch(/^8 H100s × 24 hours = 192 H100 hours, by /)
  })

  it('proposes from the sentence alone where Avow takes it, asking for no name or country', async () => {
    const sentence = {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
    }
    const given = [
      {},
      { country: 'JP' },
      { business_name: 'Zushi Labs' },
      { business_name: 'Zushi Labs', country: 'JP' },
    ]
    for (const said of given) {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
      const fake = avow({ businessOptional: true })
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
      const asked = await agent.call('want', { ...sentence, ...said })
      expect(asked.structured).toMatchObject({ status: 'waiting_for_approval' })
      expect(asked.text).not.toMatch(/ask your person/i)
      // Only what the person said is sent as theirs, and nothing fills in the rest.
      const terms = fake.asks[0]?.terms as { business: object }
      expect(terms.business).toEqual({
        ...(said.business_name ? { legalName: said.business_name } : {}),
        ...(said.country ? { country: said.country } : {}),
      })
      // The person hears the name the setup page shows.
      const name = said.business_name ?? 'Test business ABAB'
      expect(asked.text).toContain(`sets up "${name}" and lets`)
      expect(asked.structured).toMatchObject({ setup: { businessName: name } })
    }
  })

  it('takes an empty or null name or country as left out', async () => {
    for (const nothing of ['', '  ', null]) {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
      const fake = avow({ businessOptional: true })
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
      const asked = await agent.call('want', {
        what: 'H100 hour',
        quantity: 192,
        deliver_by: by(),
        max_total: 400,
        seller: 'nobody named',
        asked_in_words: WORDS,
        business_name: nothing,
        country: nothing,
      })
      expect(asked.structured).toMatchObject({ status: 'waiting_for_approval' })
      expect((fake.asks[0]?.terms as { business: object } | undefined)?.business).toEqual({})
    }
  })

  describe('reading which setups Avow takes', () => {
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const run = async (choicesFail: number) => {
      const seller = quotingSeller(listed)
      const fake = avow({
        offer: listed,
        signingKey: seller.signingKey,
        quote: seller.quote,
        businessOptional: true,
        choicesFail,
      })
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
      const told = await agent.call('want', {
        what: 'H100 hour',
        quantity: 192,
        deliver_by: by(),
        max_total: 400,
        seller: 'nobody named',
        asked_in_words: WORDS,
      })
      return { fake, told }
    }

    it('tries again after a failed read, and reads it once for the whole want', async () => {
      const { fake, told } = await run(2)
      expect(told.structured).toMatchObject({ status: 'waiting_for_approval' })
      expect(fake.quoteAsks).toHaveLength(1)
      // One answer serves the whole want, so no later read can fail once a quote is spent.
      expect(fake.choiceReads).toEqual([503, 503, 200])
    })

    it('says the read failed before any seller is asked, and never asks the person', async () => {
      const { fake, told } = await run(Number.POSITIVE_INFINITY)
      expect(told.isError).toBe(true)
      expect(told.text).toMatch(/couldn't read which setups Avow takes/)
      expect(told.text).not.toMatch(/ask your person|only with its name/i)
      expect(fake.quoteAsks).toHaveLength(0)
      expect(fake.asks).toHaveLength(0)
    })
  })

  describe('a delivery day with no time zone', () => {
    const day = new Date(Date.now() + 72 * 3600_000).toISOString().slice(0, 10)
    const want = (zone: string | null, deliverBy: string, what = 'H100 hour') => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
      const fake = avow({ businessOptional: true })
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20, zone: () => zone })
      return agent
        .call('want', {
          what,
          quantity: 192,
          deliver_by: deliverBy,
          max_total: 400,
          seller: 'nobody named',
          asked_in_words: WORDS,
        })
        .then((told) => ({ told, fake }))
    }

    it("is the end of that day on the person's computer, and the answer says so", async () => {
      const { told, fake } = await want('Asia/Tokyo', day)
      expect(told.structured).toMatchObject({ status: 'waiting_for_approval' })
      expect(told.structured.reading).toMatch(
        /by the end of \w{3} \d+ \w{3} \(UTC\+9, this computer's time zone\), at most \$400/,
      )
      expect(told.text).toContain(told.structured.reading as string)
      const terms = fake.asks[0]?.terms as { asked: { deliverBy: string } }
      expect(terms.asked.deliverBy).toBe(String(Date.parse(`${day}T23:59:59+09:00`) / 1000))
    })

    it('is said even where no offer was read, and never for a time given with its offset', async () => {
      const none = await want('Asia/Tokyo', day, 'Q200')
      expect(none.told.structured).toMatchObject({ status: 'no_fit' })
      expect(none.told.structured.reading).toMatch(/^Delivered by .+this computer's time zone\)\.$/)
      const exact = await want('Asia/Tokyo', `${day}T17:00:00-05:00`)
      expect(exact.told.structured.reading).toMatch(/5:00 pm \(UTC-5\)/)
      expect(exact.told.text).not.toContain("this computer's time zone")
    })

    it("is never guessed where the server isn't known to be on the person's computer", async () => {
      const { told, fake } = await want(null, day)
      // An ordinary sentence never shows as a failure, and nothing is asked or booked on a guess.
      expect(told.isError).toBe(false)
      expect(told.structured).toEqual({
        status: 'needs_time_zone',
        deliverBy: `${day}T23:59:59`,
      })
      expect(told.text).toContain(`deliver_by as ${day}T23:59:59 followed by your person's offset`)
      expect(told.text).toContain('nothing was booked yet')
      expect(fake.asks).toHaveLength(0)
      expect(fake.quoteAsks).toHaveLength(0)
    })
  })

  it('still refuses a name or country it was given that no business could take', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow({ businessOptional: true })
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const bad = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      country: 'Japan',
    })
    expect(bad.isError).toBe(true)
    expect(bad.text).toMatch(/country two capital letters/)
    expect(fake.asks).toEqual([])
  })

  it('says when no test seller fits, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const none = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 300,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(none.isError).toBe(false)
    expect(none.structured).toMatchObject({ status: 'no_fit' })
    expect(none.text).toMatch(/\n\nNo test seller's offer fits 192 units/)
    expect(none.structured.reading).toMatch(/^8 H100s × 24 hours = 192 H100 hours/)
    expect(fake.asks).toEqual([])
    const bare = await agent.call('want', {})
    expect(bare.isError).toBe(true)
    expect(bare.text).toMatch(/^Call want with what, quantity, deliver_by and max_total/)
    // A what that names no unit has no reading line until an offer is read, so neither the ask
    // for the business nor the answer that nothing fits says "192 H100s".
    const model = {
      what: 'H100',
      quantity: 192,
      deliver_by: by(),
      seller: 'nobody named',
      asked_in_words: WORDS,
    }
    const unnamed = await agent.call('want', { ...model, max_total: 300 })
    expect(unnamed.structured).toMatchObject({ status: 'needs_business' })
    expect(unnamed.structured.reading).toBeUndefined()
    expect(unnamed.text).not.toMatch(/192 H100s/)
    const unfit = await agent.call('want', {
      ...model,
      max_total: 300,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(unfit.structured).toMatchObject({ status: 'no_fit' })
    expect(unfit.structured.reading).toBeUndefined()
    expect(unfit.text).not.toMatch(/192 H100s/)
  })

  it('orders nothing when Avow serves no approval for the setup booking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const agent = mcpAgent(dir, { fetch: fake.fetch })
    const sentence = {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
    }
    const asked = await agent.call('want', {
      ...sentence,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.structured).toMatchObject({ status: 'waiting_for_approval' })
    const made = await folderWithAgent(BUYER, {
      suppliers: [TINDERBROOK],
      categories: [SERVICE_CATEGORY],
    })
    const item = await loadAgentItem(made.store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(item.mandateHash)
    await store.write('agent', (await made.store.read('agent')) as string)
    fake.lapse()
    const refused = await agent.call('want', sentence)
    expect(refused.isError).toBe(true)
    expect(refused.structured).toMatchObject({ status: 'booking_unapproved' })
    expect(refused.text).toContain('ask for the same want again')
    expect(refused.text).not.toContain('hands every booking')
    expect(fake.orders).toEqual([])
    expect(await loadPendingWant(store)).toBeNull()
  })

  it('asks the seller for a firm quote on a bargain fit, and proposes one booking at the price its agent signed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const seller = quotingSeller(listed)
    const fake = avow({ offer: listed, signingKey: seller.signingKey, quote: seller.quote })
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const asked = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    // One ask, opened under the budget, signed by the key the setup then asks with.
    expect(fake.quoteAsks).toHaveLength(1)
    // 75% to 80% of the budget's $2.08 an hour, which no seller is shown.
    const opened = fake.quoteAsks[0]?.ask.unitPrice ?? 0n
    expect(opened).toBeGreaterThanOrEqual(1_550_000n)
    expect(opened).toBeLessThanOrEqual(1_660_000n)
    expect(fake.asks).toHaveLength(1)
    const terms = fake.asks[0]?.terms as Record<string, Record<string, unknown>>
    const booking = terms.booking as Record<string, Record<string, Record<string, unknown>>>
    // A booking at the seller's firm quote carries the budget beside it too, at the want's $400.
    expect(terms.budget).toMatchObject({ amount: '400000000', weeklyTotal: '1200000000' })
    expect(booking.quote?.signed?.message).toMatchObject({
      unitPrice: '2000000',
      quantity: 192,
      buyerKey: fake.quoteAsks[0]?.buyerKey,
    })
    expect(booking.reserve).toBe('76800000')
    expect(terms.buyer).toMatchObject({ capPerCommitment: '76800000' })
    expect(asked.structured).toMatchObject({
      firmQuote: {
        outcome: 'agreed',
        opening: Number(opened * 192n) / 1_000_000,
        agreed: 384,
        reserve: 76.8,
      },
    })
    expect(asked.text).toMatch(/then the next four sentences as they are, /)
    const relay = asked.text.split('\n\n')[2] ?? ''
    expect(relay).toMatch(
      /^Tinderbrook Compute \(test business\), \$384 \(listed \$422\.40\), delivered by .+, \$76\.80 held\.\n/,
    )
    expect(asked.text).toContain("The agreed price is a firm quote the seller's agent signed")
    expect(asked.text).not.toMatch(/verified/)
    expect(fake.orders).toEqual([])
    fake.end()
  })

  it('says Avow refused the ask, with its reason, when it holds no listing of the version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-want-setup-'))
    const listed: ServiceOfferVersion = {
      ...h100,
      unitPrice: 2_200_000n,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const fake = avow({
      offer: listed,
      refuseQuoteAsks: {
        status: 404,
        reason: 'offer.unknown',
        message: 'Avow holds no listing of that offer version for this business',
      },
    })
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const asked = await agent.call('want', {
      what: 'H100 hour',
      quantity: 192,
      deliver_by: by(),
      max_total: 400,
      seller: 'nobody named',
      asked_in_words: WORDS,
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    expect(asked.isError).toBe(false)
    expect(fake.quoteAsks).toHaveLength(1)
    expect(asked.structured).toMatchObject({
      firmQuote: {
        outcome: 'ask_refused',
        opening: Number((fake.quoteAsks[0]?.ask.unitPrice ?? 0n) * 192n) / 1_000_000,
        reason: 'offer.unknown',
      },
    })
    const relay = asked.text.split('\n\n')[2] ?? ''
    expect(relay).toMatch(
      /^This agent asked Tinderbrook Compute \(test business\) for a firm price, opening at \$[0-9.]+, and Avow refused the ask before Tinderbrook Compute \(test business\) saw it, with offer\.unknown \(Avow holds no listing of that offer version for this business\), so nothing is agreed yet and this setup approves no booking\./,
    )
    expect(asked.text).not.toContain('no answer in time')
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    expect(terms.booking).toBeUndefined()
    expect(fake.orders).toEqual([])
    fake.end()
  })
})

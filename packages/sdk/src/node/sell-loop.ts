import { join } from 'node:path'
import {
  formatUsd,
  isJobOfferVersion,
  type OfferVersion,
  offerVersionId,
  quotedText,
  type ServiceOfferVersion,
  type ServiceOrder,
  serviceOfferQuote,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { moderatoTransactionUrl } from '../moderato.js'
import { ASK_FOR_SELLER_MANDATE, type SellerStanding } from '../sandbox/seller-mandate.js'
import {
  type SandboxServices,
  type ServiceBuyStep,
  type ServiceSellStep,
  sandboxServices,
} from '../sandbox/services.js'
import type { ThreadBuyStep } from '../sandbox/thread-buying.js'
import type { ThreadSellStep } from '../sandbox/thread-selling.js'
import { DRY_RUN_WORDS, tell, usd } from './cli-output.js'
import { GUIDED_COMMAND } from './guided-setup.js'
import { lockRefusal, takeListenLock } from './listen-lock.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { salesOutput } from './sales.js'
import {
  fundTestBuyer,
  readyTestBuyer,
  TEST_BUYER_FOLDER,
  TestBuyerLimit,
  type TestBuyerNeeds,
  TestBuyerShort,
} from './sell-loop-buyer.js'
import { threadSellSentence } from './thread-selling-words.js'

/**
 * `avow-sandbox sell-loop [--offer <id>]`, the seller's counterpart to `loop`. A test buyer, a
 * sandbox business this run sets up on this machine, buys one unit of an offer this folder
 * publishes, and the folder's own selling agent answers in this process by its usual rule, within
 * its seller's mandate. An offer that opens its price to bargaining gets a thread order opened at
 * 60% of the listing, which the agent counters or accepts, the test buyer takes any counter-offer
 * at or under the listing and funds it, and the agent accepts on the test buyer's lock. An offer
 * that opens nothing gets a fixed-price order. It prints each move with its price, the acceptance
 * on the lock, then what `avow-sandbox sales` prints.
 *
 * The selling agent acts only with its own keys, and every move passes its seller's mandate as it
 * always does. The test buyer's own key signs everything on the buyer's side, on its own account
 * and lock, so the run approves nothing for the developer's business and widens no limit of its
 * agent.
 */

/** The share of the listed unit price the test buyer opens at, in basis points. */
export const OPENING_BPS = 6_000n

/** How long the run waits on one step of either agent before it gives up, in ms. */
const STEP_WAIT_MS = 3 * 60_000

/** What `sell-loop` takes, read from its arguments. */
export function readSellLoopArgs(
  args: readonly string[],
): { offer: Hex | null } | { error: string } {
  let offer: Hex | null = null
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (flag !== '--offer') return { error: `sell-loop takes only --offer <id>, and not ${flag}.` }
    const id = args[++i]
    if (!id || !/^0x[0-9a-fA-F]{64}$/.test(id)) {
      return {
        error: '--offer takes the id of an offer this folder publishes, as offer list shows it.',
      }
    }
    offer = id.toLowerCase() as Hex
  }
  return { offer }
}

/** How the run buys: a thread order to bargain, or an order at the listed terms, and why. */
export type SellLoopPlan =
  | { kind: 'bargain'; offer: ServiceOfferVersion }
  | { kind: 'fixed'; offer: ServiceOfferVersion; why: string }

/** Whether the offer and the seller's mandate both let the price move. */
const opensPrice = (offer: ServiceOfferVersion, negotiable: readonly string[]) =>
  (offer.negotiation?.open ?? []).includes('unitPrice') && negotiable.includes('unitPrice')

/**
 * The offer the run buys and how: the one `--offer` names, or else the first service this folder
 * publishes whose price both the offer and the seller's mandate open, or else its first service.
 */
export function planSale(
  published: readonly OfferVersion[],
  negotiable: readonly string[],
  named: Hex | null,
): SellLoopPlan | { error: string } {
  const services = published.filter((v): v is ServiceOfferVersion => !isJobOfferVersion(v))
  let offer: ServiceOfferVersion | undefined
  if (named) {
    offer = services.find((v) => offerVersionId(v).toLowerCase() === named)
    if (!offer) {
      return {
        error: `This folder publishes no service with the id ${named}. npx avow-sandbox offer list shows what it publishes.`,
      }
    }
  } else {
    offer = services.find((v) => opensPrice(v, negotiable)) ?? services[0]
  }
  if (!offer) {
    return {
      error:
        'This folder publishes no service to sell, so there is nothing for a test buyer to buy. Publish one with npx avow-sandbox offer publish, with --bargain price to open its price to bargaining, and run sell-loop again.',
    }
  }
  if (opensPrice(offer, negotiable)) return { kind: 'bargain', offer }
  const why = !(offer.negotiation?.open ?? []).includes('unitPrice')
    ? "The offer doesn't open its price to bargaining, so the test buyer orders at the listed price instead of opening a thread."
    : "Your seller's mandate doesn't let your agent bargain over the price, so the test buyer orders at the listed price instead of opening a thread. npx avow-sandbox ask-to-sell --may-bargain price asks for a mandate that does."
  return { kind: 'fixed', offer, why }
}

/** The price the test buyer opens a thread at, 60% of the listed unit price. */
export const openingPrice = (offer: ServiceOfferVersion): bigint => {
  const price = (offer.unitPrice * OPENING_BPS) / 10_000n
  return price > 0n ? price : 1n
}

/** What the run says before it sets anything up or spends anything. */
export function introLines(plan: SellLoopPlan): string[] {
  const { offer } = plan
  const quote = serviceOfferQuote(offer, 1)
  const how =
    plan.kind === 'bargain'
      ? `It opens a thread order at ${formatUsd(openingPrice(offer))}, 60% of your listed ${formatUsd(offer.unitPrice)}, your agent answers by its usual rule within its seller's mandate, and the test buyer takes any counter-offer at or under the listing.`
      : `It orders at your listed ${formatUsd(offer.unitPrice)}. ${plan.why}`
  return [
    `A test buyer buys one unit of ${quotedText(offer.item.name)} from your agent. ${how}`,
    `The test buyer is a sandbox business of its own, a test business no check has verified, set up on this machine in ${SANDBOX_DIR}/${TEST_BUYER_FOLDER} and reused by every run for a day. Setting one up takes one of the few businesses Avow's sandbox sets up a day for your network address, and the purchase spends its test dollars, a reserve of at most ${formatUsd(quote.reserve)} in its own lock.`,
    `Your business spends nothing and nothing approves anything for it. Your agent signs its own moves and its acceptance with its own keys, and the commitment stands on Tempo's Moderato testnet like any other, for your business to deliver by its terms. Nothing here moves real money.`,
  ]
}

/** The test buyer, ready, with the calls its own buying agent makes. */
export interface SellLoopBuyer {
  services: Pick<
    SandboxServices,
    'openThread' | 'acceptProposal' | 'negotiate' | 'buy' | 'withdrawThread'
  >
  businessId: string
  made: boolean
}

/** What the run uses, which the command hands in and a test replaces. */
export interface SellLoopDeps {
  /** The selling agent in this folder, acting with its own keys. */
  seller: Pick<
    SandboxServices,
    'sellerStanding' | 'published' | 'threadInbox' | 'sellThread' | 'inbox' | 'sell'
  >
  /** Sets the test buyer up, or picks up today's, and funds it for the sale. */
  buyer(needs: TestBuyerNeeds): Promise<SellLoopBuyer>
  /** What `avow-sandbox sales` prints for this folder. */
  report(): Promise<string[]>
  log(line: string): void
  now(): bigint
  offer?: Hex | null
  /**
   * Whether to stop once the plan is made: the seller's mandate read, the offer picked and how the
   * test buyer would buy it said, with no test buyer set up or funded and nothing ordered.
   */
  dryRun?: boolean
  pollEvery?: number
  stepWait?: number
  sleep?: (ms: number) => Promise<void>
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const link = (hash: Hex | null) => (hash ? ` ${moderatoTransactionUrl(hash)}` : '')
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What a standing that isn't a mandate in force says, so the run starts nothing. */
export function standingStop(standing: SellerStanding): string[] | null {
  switch (standing.state) {
    case 'in_force':
      return null
    case 'missing':
      return [
        standing.notice,
        `sell-loop needs your agent to hold a seller's mandate in force, so it started nothing. ${GUIDED_COMMAND} runs guided setup, where you set your agent's limits and your administrator signs them with the passkey. ${ASK_FOR_SELLER_MANDATE}`,
      ]
    case 'off':
      return [
        standing.notice,
        "sell-loop shows a sale under a seller's mandate, and this deployment holds none, so it started nothing. Avow's testnet holds them.",
      ]
  }
}

/** The line a test buyer's step of a fixed-price order prints. */
export function buyLine(step: ServiceBuyStep): string | null {
  switch (step.step) {
    case 'ordered':
      return `The test buyer sent order ${step.order.orderId} at the listed terms.`
    case 'ordered_again':
      return `Your agent hadn't answered, so the test buyer sent the same order again as ${step.order.orderId}.`
    case 'quoted':
      return null
    case 'reserved':
      return `The test buyer funded the reserve in its own lock.${link(step.fundedIn)}`
    case 'accepted':
      return null
  }
}

/** The line a test buyer's step of a thread order prints once it's agreed. */
export function threadBuyLine(step: ThreadBuyStep): string | null {
  return step.step === 'reserved'
    ? `The test buyer funded the agreed terms in its own lock.${link(step.fundedIn)}`
    : null
}

/** The line the selling agent's step on a fixed-price order prints. */
export function sellLine(order: ServiceOrder, step: ServiceSellStep): string {
  switch (step.step) {
    case 'quoted':
      return `Your agent quoted order ${order.orderId} at the listed terms, checked against its seller's mandate.`
    case 'accepted':
      return `Your agent accepted order ${order.orderId} on the test buyer's lock, so the commitment stands.${link(step.acceptedIn)}`
    case 'declined':
      return `Your agent declined order ${order.orderId} as ${step.decline.reason}${step.refusal ? `, since its seller's mandate refused it as ${step.refusal}` : ''}, so nothing was committed.`
    case 'awaiting_approval':
      return `Your seller's mandate hands this sale to a person, so your agent asked your administrator to approve it${step.link ? ` at ${step.link}` : ''}. sell-loop approves nothing, so it waits while the order lasts.`
  }
}

/**
 * How far the test buyer's funding got when its side ended: not started, started but not seen to
 * land, or landed in its lock.
 */
export type TestBuyerFunding = 'none' | 'started' | 'funded'

/**
 * What the run says when the test buyer's side stopped part way through funding or after it, so a
 * reserve left in the test buyer's lock is never left unsaid. Null when funding never started.
 */
export function reserveLeftLine(funding: TestBuyerFunding): string | null {
  if (funding === 'none') return null
  const where =
    funding === 'funded'
      ? "The test buyer's reserve is in its own lock"
      : 'The test buyer was funding its reserve when the run stopped, so it may be in its own lock'
  return `${where}, and your business reserved nothing. It goes back to the test buyer at the acceptance deadline in its terms unless your agent accepts it before then, as npx avow-sandbox listen in this folder would, and once accepted the commitment stands for your business to deliver and npx avow-sandbox sales shows it.`
}

/**
 * Runs the sale as the module's comment sets out, saying each step through `log`, and answers
 * whether it ended with your agent's acceptance on the test buyer's lock.
 */
export async function runSellLoop(d: SellLoopDeps): Promise<{ ok: boolean }> {
  const sleep = d.sleep ?? pause
  const every = d.pollEvery ?? 2_000
  const stepWait = d.stepWait ?? STEP_WAIT_MS
  const fail = (line: string) => {
    d.log(line)
    return { ok: false }
  }

  let standing: SellerStanding
  try {
    standing = await d.seller.sellerStanding()
  } catch (error) {
    return fail(
      `Your agent couldn't read its seller's mandate, so sell-loop started nothing. ${errorText(error)}`,
    )
  }
  const stop = standingStop(standing)
  if (stop) {
    for (const line of stop) d.log(line)
    return { ok: false }
  }
  const negotiable =
    standing.state === 'in_force' ? standing.chain.current.signed.message.negotiable : []
  const plan = planSale(await d.seller.published(), negotiable, d.offer ?? null)
  if ('error' in plan) return fail(plan.error)
  const { offer } = plan
  for (const line of introLines(plan)) d.log(line)

  const quote = serviceOfferQuote(offer, 1)
  tell({
    plan: plan.kind,
    offer: offerVersionId(offer),
    item: offer.item.name,
    listedUnitPrice: usd(offer.unitPrice),
    openingUnitPrice: plan.kind === 'bargain' ? usd(openingPrice(offer)) : null,
    reserveAtMost: usd(quote.reserve),
    committed: false,
  })
  if (d.dryRun) {
    d.log(
      `Your agent holds a seller's mandate in force and publishes the offer, so the run would start. No test buyer was set up or funded, and nothing was ordered. ${DRY_RUN_WORDS}`,
    )
    return { ok: true }
  }
  let buyer: SellLoopBuyer
  try {
    buyer = await d.buyer({
      seller: offer.supplier,
      price: quote.total,
      reserve: quote.reserve,
      leadTime: offer.rules.leadTime,
    })
  } catch (error) {
    if (error instanceof TestBuyerShort) {
      return fail(
        `The test buyer holds ${formatUsd(error.has)} in test dollars, and this sale reserves up to ${formatUsd(error.needs)}, so sell-loop bought nothing.${error.topUp ? ` The faucet's top-up didn't cover it. ${error.topUp}` : ''} Run it with an offer priced lower, or again tomorrow.`,
      )
    }
    if (error instanceof TestBuyerLimit) return fail(error.message)
    return fail(`The test buyer couldn't be set up, so nothing was bought. ${errorText(error)}`)
  }
  d.log(
    `${buyer.made ? 'The test buyer is set up' : 'The test buyer an earlier run set up today is ready'}, as ${buyer.businessId}, a test business.`,
  )

  const ended =
    plan.kind === 'bargain'
      ? await bargain(d, buyer, offer, every, stepWait, sleep)
      : await fixed(d, buyer, offer, every, stepWait, sleep)
  if (!ended) return { ok: false }
  tell({ committed: true })
  d.log('What npx avow-sandbox sales says now:')
  for (const line of await d.report()) d.log(line)
  return { ok: true }
}

/**
 * The selling agent's next step on one thread order, taken from its thread inbox as `listen`
 * takes it, waiting until it has one or `stop` says to give up.
 */
async function sellerStep(
  d: SellLoopDeps,
  orderId: string,
  every: number,
  until: number,
  sleep: (ms: number) => Promise<void>,
  stop: () => boolean = () => false,
): Promise<ThreadSellStep | null> {
  while (Date.now() < until && !stop()) {
    for (const order of await d.seller.threadInbox()) {
      if (order.orderId !== orderId) continue
      let taken: ThreadSellStep | null = null
      await d.seller.sellThread(order, (step) => {
        taken = step
      })
      if (taken) return taken
    }
    await sleep(every)
  }
  return null
}

async function bargain(
  d: SellLoopDeps,
  buyer: SellLoopBuyer,
  offer: ServiceOfferVersion,
  every: number,
  stepWait: number,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const opening = openingPrice(offer)
  let orderId: string
  try {
    const opened = await buyer.services.openThread({
      offer,
      quantity: 1,
      terms: { unitPrice: opening },
    })
    orderId = opened.orderId
  } catch (error) {
    d.log(`The test buyer couldn't open a thread order, so nothing was bought. ${errorText(error)}`)
    return false
  }
  d.log(
    `The test buyer opened thread ${orderId} for one unit at ${formatUsd(opening)}, 60% of your listed ${formatUsd(offer.unitPrice)}.`,
  )

  // Your agent answers. On a counter-offer, the test buyer takes it when it's at or under the
  // listing, which every counter-offer is, and walks away otherwise.
  let step: ThreadSellStep | null
  try {
    step = await sellerStep(d, orderId, every, Date.now() + stepWait, sleep)
  } catch (error) {
    d.log(`Your agent stopped on thread ${orderId}, with nothing signed. ${errorText(error)}`)
    return false
  }
  if (!step) {
    d.log(
      `Your agent didn't answer thread ${orderId} in time, so nothing was committed and the thread lapses.`,
    )
    return false
  }
  d.log(threadSellSentence(orderId, step))
  if (step.step === 'declined') return false
  if (step.step === 'countered') {
    // A counter-offer that leaves the price alone keeps the test buyer's own.
    const price = step.change.unitPrice ?? opening
    if (price > offer.unitPrice) {
      await buyer.services.withdrawThread(orderId).catch(() => null)
      d.log(
        `The counter-offer at ${formatUsd(price)} is over the listing, so the test buyer walked away.`,
      )
      return false
    }
    // The test buyer's own agent replays the thread and checks its mandate before it signs.
    try {
      await buyer.services.acceptProposal(orderId)
    } catch (error) {
      d.log(`The test buyer couldn't accept, so nothing was committed. ${errorText(error)}`)
      return false
    }
    d.log(`The test buyer accepted your agent's counter-offer at ${formatUsd(price)} a unit.`)
  }

  // The test buyer funds the agreed terms, and your agent accepts on its lock. The buyer's side
  // stops waiting once your agent has stopped, so nothing runs on after the run ends.
  const stopBuyer = new AbortController()
  const fundingEnded = { failed: false }
  // The thread is agreed, so from here the test buyer may fund it at any moment.
  let reached: TestBuyerFunding = 'started'
  const funding = buyer.services
    .negotiate({
      resume: orderId,
      pollEvery: every,
      signal: stopBuyer.signal,
      onStep: (s) => {
        if (s.step === 'reserved') reached = 'funded'
        const line = threadBuyLine(s)
        if (line) d.log(line)
      },
    })
    .then(
      (outcome) => {
        fundingEnded.failed = !outcome.ok
        return outcome
      },
      (error: unknown) => {
        fundingEnded.failed = true
        return { error }
      },
    )
  let accepted: ThreadSellStep | null
  try {
    accepted = await sellerStep(
      d,
      orderId,
      every,
      Date.now() + stepWait,
      sleep,
      () => fundingEnded.failed,
    )
  } catch (error) {
    stopBuyer.abort()
    const outcome = await funding
    d.log(
      `Your agent stopped on thread ${orderId} before sell-loop saw it accept. ${errorText(error)}`,
    )
    const left = 'error' in outcome ? reserveLeftLine(reached) : null
    if (left) d.log(left)
    return false
  }
  if (accepted?.step !== 'accepted') stopBuyer.abort()
  const outcome = await funding
  if (accepted) {
    d.log(
      `${threadSellSentence(orderId, accepted)}${accepted.step === 'accepted' ? link(accepted.acceptedIn) : ''}`,
    )
  }
  if ('error' in outcome) {
    d.log(
      accepted?.step === 'accepted'
        ? `The test buyer stopped before it saw your agent's acceptance. ${errorText(outcome.error)}`
        : stopBuyer.signal.aborted
          ? `Your agent didn't accept thread ${orderId} in time, so the test buyer stopped waiting.`
          : `The test buyer stopped before the sale was committed. ${errorText(outcome.error)}`,
    )
    const left = accepted?.step === 'accepted' ? null : reserveLeftLine(reached)
    if (left) d.log(left)
    return false
  }
  if (!outcome.ok || accepted?.step !== 'accepted') {
    d.log(
      `Thread ${orderId} ended with nothing committed${!outcome.ok && outcome.turn === null ? `, as ${outcome.reason}` : ''}.`,
    )
    return false
  }
  return true
}

async function fixed(
  d: SellLoopDeps,
  buyer: SellLoopBuyer,
  offer: ServiceOfferVersion,
  every: number,
  stepWait: number,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const mine = new Set<string>()
  let done = false
  let acceptedHere = false
  let reached: TestBuyerFunding = 'none'
  // The test buyer's order would be sent again for up to an hour while your agent doesn't answer,
  // so the run stops it once your agent stops, or after a few steps' wait.
  const stopBuyer = new AbortController()
  const cap = setTimeout(() => stopBuyer.abort(), 3 * stepWait)
  const buying = buyer.services
    .buy({
      offer,
      quantity: 1,
      pollEvery: every,
      signal: stopBuyer.signal,
      onStep: (step) => {
        if (step.step === 'ordered' || step.step === 'ordered_again') mine.add(step.order.orderId)
        // A checked quote is funded next, and from then a reserve may land in the test buyer's lock.
        if (step.step === 'quoted' && reached === 'none') reached = 'started'
        if (step.step === 'reserved') reached = 'funded'
        const line = buyLine(step)
        if (line) d.log(line)
      },
    })
    .finally(() => {
      done = true
      clearTimeout(cap)
    })
  // Read below once your agent's side ends, and handled here so an early failure waits for that.
  buying.catch(() => {})
  // Your agent takes each step on the test buyer's order as `listen` does, until the purchase ends.
  const selling = (async () => {
    while (!done) {
      for (const order of await d.seller.inbox()) {
        if (!mine.has(order.orderId)) continue
        await d.seller.sell(order, (step) => {
          if (step.step === 'accepted') acceptedHere = true
          d.log(sellLine(order, step))
        })
      }
      if (!done) await sleep(every)
    }
  })()
  try {
    await selling
  } catch (error) {
    stopBuyer.abort()
    const stoppedBuying = await buying.then(
      () => false,
      () => true,
    )
    d.log(
      reached === 'none'
        ? `Your agent stopped before it accepted, so nothing was committed. ${errorText(error)}`
        : `Your agent stopped before sell-loop saw it accept. ${errorText(error)}`,
    )
    const left = stoppedBuying ? reserveLeftLine(reached) : null
    if (left) d.log(left)
    return false
  }
  try {
    const outcome = await buying
    if (!outcome.ok || !acceptedHere) {
      d.log('The order ended with nothing committed.')
      return false
    }
    return true
  } catch (error) {
    d.log(`The test buyer stopped before the sale was committed. ${errorText(error)}`)
    const left = acceptedHere ? null : reserveLeftLine(reached)
    if (left) d.log(left)
    return false
  }
}

/**
 * Runs sell-loop for the agent in `folder`, holding the folder's listener lock while it runs, and
 * answers whether it ended with the agent's acceptance on the test buyer's lock. The command runs
 * it in the working directory, and the live test in a folder of its own.
 */
export async function sellLoop(o: {
  folder: string
  offer: Hex | null
  log: (line: string) => void
  dryRun?: boolean
}): Promise<{ ok: boolean }> {
  const avowDir = join(o.folder, SANDBOX_DIR)
  const store = fileStore(avowDir)
  const now = () => BigInt(Math.floor(Date.now() / 1000))
  const run = async () =>
    runSellLoop({
      seller: await sandboxServices({ store }),
      async buyer(needs) {
        const ready = await readyTestBuyer({ avowDir, needs, now: now(), log: o.log })
        await fundTestBuyer({ store: ready.store, reserve: needs.reserve })
        return { ...ready, services: await sandboxServices({ store: ready.store }) }
      },
      report: () => salesOutput(store, now()),
      log: o.log,
      now,
      offer: o.offer,
      ...(o.dryRun ? { dryRun: true } : {}),
    })
  const listening = (held: { why: string; file: string }) => {
    o.log(
      `${held.why} A listener in this folder would answer the test buyer before sell-loop could show it. Stop it, run sell-loop, and start it again. Once you're sure none runs, remove ${held.file}.`,
    )
    return { ok: false }
  }
  // A dry run reads the folder and plans the sale. It looks at the listener's lock, which a run
  // refuses on, and takes none and makes no folder.
  if (o.dryRun) {
    const held = lockRefusal(avowDir)
    if (held) return listening(held)
    o.log('No listener holds this folder, so a run would take its lock and go on.')
    return run()
  }
  // The folder's own listener would answer the same thread, so one of the two runs at a time.
  const lock = await takeListenLock(avowDir)
  if (!lock.ok) return listening(lock)
  try {
    return await run()
  } finally {
    lock.release()
  }
}

/** `avow-sandbox sell-loop [--offer <id>]`. */
export async function sellLoopCommand(args: readonly string[], dryRun = false): Promise<void> {
  const read = readSellLoopArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  try {
    const { ok } = await sellLoop({
      folder: process.cwd(),
      offer: read.offer,
      log: console.log,
      dryRun,
    })
    if (!ok) process.exitCode = 1
  } catch (error) {
    console.error(errorText(error))
    process.exitCode = 1
  }
}

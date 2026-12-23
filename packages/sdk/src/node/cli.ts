#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { formatUsd, JOB_CATEGORY, type SandboxDeployment } from '@avow-finance/spec'
import {
  banner,
  clean,
  firstRunIntro,
  lookOf,
  RAIL_OPEN_ENV,
  Rail,
  stylesOf,
} from '@avow-finance/terminal'
import { setRequestClient } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { dailyLimitOf, keyLeftToday } from '../sandbox/agent.js'
import { sandboxAuctions } from '../sandbox/auctions.js'
import { loadBusinessItem } from '../sandbox/business-store.js'
import { loadSandboxDeployment } from '../sandbox/deployment.js'
import { AlreadyBought } from '../sandbox/intents.js'
import { systemClock } from '../sandbox/mailbox-context.js'
import { sandboxServices } from '../sandbox/services.js'
import { sessionUrl } from '../sandbox/session.js'
import {
  prepareSandboxBusiness,
  type SandboxPrompts,
  type SetupLineKind,
} from '../sandbox/setup.js'
import { loadAgentItem } from '../sandbox/store.js'
import { sandboxTestBusinesses } from '../sandbox/test-sellers.js'
import { MIN_PASSPHRASE } from '../sandbox/vault.js'
import { agentCommand, initCommand, machineDeps } from './agent-commands.js'
import { linesForAgent } from './agent-folder.js'
import {
  AGENT_ENV,
  type AgentPlace,
  agentPlaceOf,
  existingHomeAgent,
  folderAgent,
  isFolder,
  isHomeFolder,
} from './agent-home.js'
import { askToChangeCommand } from './ask-to-change.js'
import { auctionCommand, bidCommand, tenderCommand } from './auction-commands.js'
import { namerFrom } from './business-words.js'
import { bucketOf, noAgentChosen } from './command-buckets.js'
import { connectCommand } from './connect.js'
import { FIRST_RUN_STEPS } from './first-run.js'
import { guidedCommand, guidedUntilSigned } from './guided-setup.js'
import { HELP, printedOnly } from './help.js'
import { alreadyBoughtLines } from './intent-input.js'
import { readJobFlags, runJobSession, SERVICE_FILE } from './job.js'
import { listenCommand } from './listen.js'
import { loopCommand } from './loop.js'
import { orderCommand } from './mailbox.js'
import { mcpCommand, SERVER } from './mcp.js'
import { refusalCodeOf, withNextStep } from './next-step.js'
import { fileStore, latestRun, SANDBOX_DIR, takeRun } from './platform.js'
import { removeCommand } from './remove.js'
import {
  checkTerminal,
  ensureChildrenGone,
  readBusinessConfig,
  runAgent,
  terminalPrompts,
} from './runner.js'
import { keepSession, sessionForNextRun } from './runner-session.js'
import { salesCommand } from './sales.js'
import { sellLoopCommand } from './sell-loop.js'
import { sellCommand } from './sell-setup.js'
import {
  askToApproveSaleCommand,
  askToSellCommand,
  declineCommand,
  offerCommand,
  orderServiceCommand,
  ordersService,
  readOfferFile,
  threadCommand,
  withdrawCommand,
} from './services.js'
import { terminalInput } from './session-input.js'
import { setUpCommand } from './set-up.js'
import { setupWaits } from './setup-waits.js'
import { testSellersCommand } from './test-sellers.js'
import { carryOnLine, readThen } from './then.js'
import { acceptCommand, counterCommand, negotiateCommand } from './thread-commands.js'
import { topUpCommand } from './top-up.js'
import { tryCommand } from './try.js'
import { updateCommand } from './update.js'
import { verifyCommand } from './verify.js'
import { wantCommand } from './want-command.js'

/**
 * `avow-sandbox` runs a sandbox agent the way a developer works on one, with the business and the
 * agent kept apart. The runner is the business. It reads `business.ts`, holds the root key sealed
 * under a passphrase, and asks before it signs a mandate. The agent's file runs in a process of
 * its own with only the agent's key, once each time Enter is pressed, and reports to the screen.
 *
 *   avow-sandbox [start]   sets up, opens the screen, then runs the agent session when the folder
 *                          has service.ts, or agent.ts at each Enter when it doesn't
 *   avow-sandbox job       runs one job with no input
 *   avow-sandbox fresh     moves the business aside and starts a fresh one
 *
 * It draws setup as one rail of steps under Avow's banner. When create-avow-agent runs it in the
 * folder it just made, the banner is already drawn and the rail already open, so it carries on.
 */

const AGENT_FILE = 'agent.ts'
const BUSINESS_FILE = 'business.ts'

/** Set by create-avow-agent, which draws the banner and opens the rail before setup runs. */
const CONTINUED = process.env[RAIL_OPEN_ENV] === '1'

/**
 * Opens a link in the default browser, quietly, when someone is at the terminal to see it, and says
 * whether it tried.
 */
function openInBrowser(url: string): boolean {
  if (!process.stdout.isTTY || process.env.CI || process.env.AVOW_SANDBOX_NO_OPEN === '1') {
    return false
  }
  const [opener, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '""', url]
        : ['xdg-open', url]
  const child = spawn(opener as string, args, { stdio: 'ignore', detached: true })
  child.on('error', () => {})
  child.unref()
  return true
}

/** Before the command, the folder whose agent a command acts on, whatever AVOW_AGENT names. */
const DIR_FLAG = '--dir'

/**
 * The command line with a leading `--agent <name>` or `--dir <folder>` taken off, once it has set `AVOW_AGENT` for this
 * process and everything it starts, so each command and the SDK find that agent from any folder.
 * Without one, a command acts on the agent `AVOW_AGENT` names, or else on the working folder's.
 */
function chooseAgent(
  args: readonly string[],
): { args: readonly string[]; folderChosen?: true } | { error: string } {
  // Only the first word names the agent, so one anywhere else would be read as nothing at all.
  // The MCP server takes its own `--agent`, which a client's settings pass after `mcp`.
  const later = args.indexOf('--agent', 1)
  if (later >= 0 && !(args[0] === 'mcp' || (args[0] === DIR_FLAG && args[2] === 'mcp'))) {
    return {
      error: `--agent goes before the command, as in npx avow-sandbox --agent <name> ${args[0] === '--agent' ? (args[2] ?? '<command>') : (args[0] ?? '<command>')}, and nowhere else.`,
    }
  }
  const [first] = args
  if (first === DIR_FLAG) {
    // The agent kept in that folder's `.avow`, whatever AVOW_AGENT names, as if run there.
    const folder = resolve(args[1] ?? '')
    if (args[1] === undefined || !isFolder(folder)) {
      return { error: `--dir names a folder that holds an agent, and ${folder} isn't a folder.` }
    }
    process.chdir(folder)
    delete process.env[AGENT_ENV]
    // Each command line it prints names the folder too, so a person running one from elsewhere
    // acts on the same agent, never one made in the folder they're in.
    sayForAgent(folderAgent(folder))
    return { args: args.slice(2), folderChosen: true }
  }
  if (args[0] === '--agent') {
    const given = args[1] ?? ''
    if (args[2] === 'init' || args[2] === 'agent') {
      return {
        error: `${args[2]} takes the agent's name itself, so give it without --agent first.`,
      }
    }
    if (args[2] === 'mcp' && args[3] === 'add') {
      return {
        error: `mcp add gives a client the agent in this folder. For a named agent, run npx avow-sandbox agent use ${given} <client>.`,
      }
    }
    // A name that names no agent made yet is refused, so a typo never makes a key.
    const found = existingHomeAgent(given)
    if ('error' in found) return { error: `--agent ${given}. ${found.error}` }
    process.env[AGENT_ENV] = given
    sayForAgent(found.place)
    return { args: args.slice(2) }
  }
  // init and agent pick their agent themselves, so AVOW_AGENT naming one not made yet is no bar.
  if (args[0] === 'init' || args[0] === 'agent') return { args }
  // A word that names no command is refused before anything reads a folder.
  if (bucketOf(args) === 'unknown') return { error: noCommandWords(args[0]) }
  try {
    // A command that acts, with nothing choosing its agent, stops before it makes one.
    const stop = noAgentChosen(args)
    if (stop !== null) return { error: stop }
    const place = agentPlaceOf()
    if (place.kind === 'home') sayForAgent(place)
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  return { args }
}

/** What a word that names no command gets, with the short help. */
const noCommandWords = (word: string | undefined): string =>
  `There's no command ${word} here.\n\n${HELP}`

/**
 * Has every line the command prints name the agent in each command line it gives, so a person
 * who runs one acts on the same agent from any folder.
 */
function sayForAgent(place: AgentPlace): void {
  for (const stream of ['log', 'error'] as const) {
    const write = console[stream].bind(console)
    console[stream] = (...items: unknown[]) =>
      write(...items.map((item) => (typeof item === 'string' ? linesForAgent(place, item) : item)))
  }
}

async function main(given: readonly string[]): Promise<void> {
  // Asking for help or the version never acts, so it's answered before anything reads a folder.
  const printed = printedOnly(given, SERVER.version)
  if (printed !== null) {
    console.log(printed)
    return
  }
  const chosen = chooseAgent(given)
  if ('error' in chosen) {
    console.error(chosen.error)
    process.exit(1)
  }
  const args = chosen.args
  // Making a named agent, listing which agent each client starts, switching one and moving a
  // folder's agent under a name. None of these reads an agent's key.
  if (args[0] === 'init' || args[0] === 'agent') {
    const ask = process.stdin.isTTY
      ? async (question: string) => {
          const lines = createInterface({ input: process.stdin, output: process.stdout })
          try {
            return await lines.question(question)
          } finally {
            lines.close()
          }
        }
      : null
    const run = args[0] === 'init' ? initCommand : agentCommand
    process.exitCode = await run(args.slice(1), machineDeps(ask, setupWaits))
    return
  }
  // Replacing the server every client starts with the one this command carries.
  if (args[0] === 'update') {
    process.exitCode = await updateCommand(args.slice(1))
    return
  }
  // Taking Avow's lines out of the clients and deleting that server, and never a key.
  if (args[0] === 'remove') {
    process.exitCode = await removeCommand(args.slice(1))
    return
  }
  // An agent connecting to a business it doesn't hold the key of, from any folder, or setting up a
  // new business for its person, who approves from one link. Either can carry on into the job it
  // was started for once it holds its authority.
  if (args[0] === 'connect' || args[0] === 'set-up') {
    const read = readThen(args[0], args.slice(1))
    if ('error' in read) {
      console.error(read.error)
      process.exit(1)
    }
    await (args[0] === 'connect' ? connectCommand : setUpCommand)(read.own)
    if (read.picksUp) console.log(carryOnLine(read.next))
    return read.next ? main(read.next) : undefined
  }
  // Its agent ordering from another business, or listening for orders to its own.
  if (args[0] === 'offer') return offerCommand(args.slice(1))
  if (args[0] === 'want') return wantCommand(args.slice(1))
  if (args[0] === 'order' && ordersService(args)) return orderServiceCommand(args.slice(1))
  if (args[0] === 'order') return orderCommand(args.slice(1))
  if (args[0] === 'listen') return listenCommand(args.slice(1))
  // What the selling agent in this folder sold, read from the folder alone.
  if (args[0] === 'sales') return salesCommand(args.slice(1))
  if (args[0] === 'decline') return declineCommand(args.slice(1))
  if (args[0] === 'withdraw') return withdrawCommand(args.slice(1))
  if (args[0] === 'thread') return threadCommand(args.slice(1))
  if (args[0] === 'negotiate') {
    const stop = new AbortController()
    process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
    return negotiateCommand(args.slice(1), {
      services: () => sandboxServices({ store: fileStore() }),
      readOffer: readOfferFile,
      signal: stop.signal,
    })
  }
  if (args[0] === 'counter' || args[0] === 'accept') {
    const services = () => sandboxServices({ store: fileStore() })
    return (args[0] === 'counter' ? counterCommand : acceptCommand)(args.slice(1), services)
  }
  // Sealed auctions: posting a tender or an auction, bidding, and reading where one stands. None
  // of them awards, declines or orders anything.
  if (args[0] === 'tender' || args[0] === 'auction' || args[0] === 'bid') {
    const command = { tender: tenderCommand, auction: auctionCommand, bid: bidCommand }[args[0]]
    return command(args.slice(1), {
      auctions: () => sandboxAuctions({ store: fileStore() }),
      testBusinesses: () => sandboxTestBusinesses(),
      now: systemClock,
      print: (line) => console.log(line),
      fail: (line) => {
        console.error(line)
        process.exit(1)
      },
    })
  }
  if (args[0] === 'sell') return sellCommand(args.slice(1))
  // Terms written whole are asked for as they are, and anything else is guided setup.
  if (args[0] === 'ask-to-sell') {
    return args.includes('--terms') ? askToSellCommand(args.slice(1)) : guidedCommand(args.slice(1))
  }
  // Several changes to the agent's mandate in one request, asked for and never approved here.
  if (args[0] === 'ask-to-change') return askToChangeCommand(args.slice(1))
  // One sale the seller's mandate hands to a person, asked about and never approved here.
  if (args[0] === 'ask-to-approve-sale') return askToApproveSaleCommand(args.slice(1))
  // The MCP server, so a model in Claude can connect the folder's agent and commit with it.
  if (args[0] === 'mcp') {
    return mcpCommand(args.slice(1), { folderChosen: chosen.folderChosen === true })
  }
  // Checking a commitment someone shared, which needs no agent or business.
  if (args[0] === 'verify') return verifyCommand(args.slice(1))
  // More test dollars for the agent's business, which widen nothing it may commit.
  if (args[0] === 'top-up') return topUpCommand()
  // Avow's test sellers with their business IDs, which needs no agent or business.
  if (args[0] === 'test-sellers') return testSellersCommand()
  // A kept booking and a late cancellation, within the mandate the agent already holds.
  if (args[0] === 'loop') return loopCommand(args.slice(1))
  // A test buyer, a test business of its own, buys from this folder's selling agent, which
  // answers within its seller's mandate. Only the test buyer's own key approves anything.
  if (args[0] === 'sell-loop') return sellLoopCommand(args.slice(1))
  // Four scenarios a developer runs to see their agent do something new, each approving nothing.
  if (args[0] === 'try') return tryCommand(args.slice(1))
  const command = !args[0] || args[0].startsWith('--') ? 'start' : args[0]
  const flags = readJobFlags(args[0] === command ? args.slice(1) : args, process.env)
  if ('error' in flags) {
    console.error(`${flags.error}\n\n${HELP}`)
    process.exit(1)
  }
  if (command !== 'start' && command !== 'fresh' && command !== 'job') {
    console.error(noCommandWords(command))
    process.exit(1)
  }
  // fresh moves the folder's `.avow` aside, and in the home folder that holds every named agent.
  if (command === 'fresh' && isHomeFolder(process.cwd())) {
    console.error(
      `avow-sandbox fresh moves this folder's ${SANDBOX_DIR} aside, and in your home folder that holds your named agents, so it runs only in a folder create-avow-agent made.`,
    )
    process.exit(1)
  }
  // The runner keeps a business and its agent together in the folder it runs in.
  if (agentPlaceOf().kind === 'home') {
    console.error(
      `avow-sandbox ${command} runs the business and agent kept in the folder it runs in, so it takes no named agent. Run it without --agent, with ${AGENT_ENV} unset.`,
    )
    process.exit(1)
  }
  // The job chapter runs when the folder has service.ts, and `job` needs it.
  const jobs = command === 'job' || existsSync(resolve(SERVICE_FILE))
  for (const file of command === 'job'
    ? [BUSINESS_FILE, SERVICE_FILE]
    : [AGENT_FILE, BUSINESS_FILE]) {
    if (!existsSync(resolve(file))) {
      console.error(`There's no ${file} in ${process.cwd()}.`)
      process.exit(1)
    }
  }
  const look = lookOf(process.stdout, process.env, process.stderr)
  const paint = stylesOf(look)
  const input = terminalPrompts()
  // The rail writes through the prompts, so output that arrives while the developer types never
  // lands on the row they're typing on.
  const rail = new Rail(look, (text) => input.print(text))
  const say = (line = '') => {
    rail.settle()
    console.log(line)
  }

  const dir = join(process.cwd(), SANDBOX_DIR)
  const store = fileStore(dir)
  // A first run teaches as it goes, in four numbered steps, the last two in the agent session.
  const firstRun =
    command === 'fresh' || (command === 'start' && (await loadBusinessItem(store)) === null)
  if (!CONTINUED) {
    say(banner(look))
    if (firstRun) say(firstRunIntro(look))
  }
  const config = await readBusinessConfig(BUSINESS_FILE)
  if (!CONTINUED && !firstRun) rail.open(config.name)
  if (command === 'fresh' && existsSync(dir)) {
    const aside = `${SANDBOX_DIR}-${new Date().toISOString().replace(/[:.]/g, '-')}`
    renameSync(dir, join(process.cwd(), aside))
    rail.done(`Moved your previous business to ${aside}, keys and all.`)
  }

  const prompts: SandboxPrompts = {
    async newPassphrase() {
      await ensureChildrenGone()
      checkTerminal((line) => rail.line(line))
      rail.ask(`Choose a passphrase for your business's key, at least ${MIN_PASSPHRASE} characters`)
      for (;;) {
        const first = await input.ask(rail.prefix, true)
        if (first === null) throw new Error('No passphrase was set.')
        if (first.length < MIN_PASSPHRASE) {
          rail.answered(`That's shorter than ${MIN_PASSPHRASE} characters. Choose another.`, 'bad')
          continue
        }
        rail.answered('Set', 'quiet')
        if ((await input.ask(`${rail.prefix}${paint.dim('Type it again ')}`, true)) === first) {
          rail.answered('Typed again, and it matches', 'quiet')
          return first
        }
        rail.answered("Those didn't match. Choose it again.", 'bad')
      }
    },
    async passphrase() {
      await ensureChildrenGone()
      checkTerminal((line) => rail.line(line))
      rail.ask("Type your business's passphrase")
      const typed = await input.ask(rail.prefix, true)
      if (typed === null) throw new Error('No passphrase was typed.')
      rail.answered('Typed', 'quiet')
      return typed
    },
    async confirm(question, details = []) {
      rail.ask(question)
      for (const detail of details) rail.line(detail)
      const answer = await input.ask(`${rail.prefix}${paint.dim('y/N')} `)
      const yes = /^y(es)?$/i.test((answer ?? '').trim())
      rail.answered(yes ? 'Yes' : 'No', 'quiet')
      return yes
    },
  }
  // Setup's steps take the first two of the first run's numbers, and a run with no service.ts
  // has only those two.
  const steps = { at: 0, of: jobs && firstRun ? FIRST_RUN_STEPS : 2 }
  const show = (line: string, kind: SetupLineKind = 'note') => {
    if (kind === 'step') {
      const [title = '', why] = line.split('\n')
      steps.at += 1
      rail.step(steps.at, steps.of, title, why)
    } else if (kind === 'step_done') rail.stepDone(line)
    else if (kind === 'detail') {
      if (flags.details) rail.quiet(line)
    } else if (kind === 'stage') rail.stage(line)
    else if (kind === 'done') rail.done(line)
    else if (kind === 'wait') rail.wait(line)
    else rail.line(line)
  }

  const deployment = await loadSandboxDeployment()
  // The session stays with the business across restarts, so the screen a developer has open
  // keeps working. A new one gets the agent's authority, signed by the business's key.
  const sessionOptions = {
    dir,
    apiUrl: deployment.apiUrl,
    log: (line: string) => rail.line(line),
  }
  let session = await keepSession({
    ...sessionOptions,
    account: (await loadBusinessItem(store))?.account ?? null,
  })
  // Setup reports any authority change under the first run, and the first press of Enter runs
  // under it too, unless a model's tool call has started a run since.
  let run = takeRun(dir, session.id)
  let first = true
  const prepare = async (business = config) => {
    const done = await prepareSandboxBusiness({
      config: business,
      prompts,
      store,
      deployment,
      session: { id: session.id, run },
      announce: session.fresh,
      supplier: jobs,
      log: show,
    })
    if (done.supplier && !done.supplier.ok) show(done.supplier.why)
    if (done.announced) session = { ...session, fresh: false }
    return done
  }

  let ready = false
  try {
    const done = await prepare()
    ready = !jobs || done.supplier?.ok === true
    // A first run goes straight on to its next step, and only a stop gets the rail's last line.
    if (!(firstRun && jobs && ready)) {
      rail.close(
        ready ? `${config.name} is ready.` : `${config.name} is set up, and can't take jobs yet.`,
      )
    }
  } catch (error) {
    rail.fail(failureWords(error))
    rail.close(jobs ? 'Fix that and run it again.' : 'Fix that and press Enter to try again.')
  }
  // The link takes a line of its own, so the terminal never breaks it.
  const screen = sessionUrl(session.id)
  const opened = openInBrowser(screen)
  if (firstRun && jobs && ready) {
    rail.quiet(
      opened
        ? 'Your browser opened your screen, which shows every step as it happens, at'
        : 'Your screen shows every step as it happens, at',
    )
    say(`${rail.prefix}${screen}`)
  } else {
    say(
      `\n   ${opened ? 'Your screen opened in your browser, at' : 'Watch your agent on your screen, at'}`,
    )
    say(`   ${screen}`)
  }

  if (jobs) {
    if (!ready) process.exit(1)
    if (!firstRun) {
      say()
      rail.open(command === 'job' ? 'One job' : 'Your agent session')
    }
    // A job is a sale, so an agent Avow holds no seller's mandate for is led into guided setup
    // before any order is asked for, and the job runs once its administrator has signed.
    const selling = await sandboxServices({ store })
    const signed =
      !selling.sells ||
      (await guidedUntilSigned({
        services: selling,
        category: JOB_CATEGORY,
        input: {},
        ask: (question) => input.ask(`   ${question}`),
        log: (line) => say(`   ${line}`),
        now: () => BigInt(Math.floor(Date.now() / 1000)),
        byName: false,
      }))
    if (!signed) process.exit(1)
    const code = await runJobSession({
      firstRun,
      mode: command === 'job' ? 'one' : 'interactive',
      flags,
      rail,
      look,
      store,
      deployment,
      dir,
      session,
      nextRun: () => takeRun(dir, session.id),
      prompts,
      input: terminalInput(input, rail),
    })
    process.exit(code)
  }

  for (;;) {
    say(`\n   Press Enter to run ${AGENT_FILE}, or Ctrl+C to stop.`)
    if ((await input.ask('   ')) === null) break
    const next = await sessionForNextRun(session, sessionOptions)
    if (next.id !== session.id) {
      session = next
      first = false
      run = takeRun(dir, session.id)
      say(
        `\n   Avow's relay closes your session within ten minutes, so the runner opened a new one. Watch your agent at`,
      )
      say(`   ${sessionUrl(session.id)}`)
    } else {
      session = next
      if (!first || latestRun(dir, session.id) !== run) run = takeRun(dir, session.id)
    }
    first = false
    say()
    rail.open(`Run ${run}`)
    try {
      // business.ts is read again for each run, so an edit to it takes effect at the next Enter.
      await prepare(await readBusinessConfig(BUSINESS_FILE))
    } catch (error) {
      rail.fail(failureWords(error))
      continue
    }
    rail.settle()
    const { code } = await runAgent(AGENT_FILE, { id: session.id, run })
    if (code !== 0) say(`\n${AGENT_FILE} stopped with an error.`)
    await showKeyLeft(store, deployment).catch(() => {})
  }
  process.exit(0)
}

/**
 * What a failure says on the terminal: the error's own words, then what to do next when it carries
 * a reason code. A supplier's or a relay's own words can end up in an error, so they're cleaned
 * like any outside text.
 */
const failureWords = (error: unknown): string =>
  withNextStep(clean(error instanceof Error ? error.message : String(error)), refusalCodeOf(error))

/** What the agent's key can still move today, and a fresh business when that runs low. */
async function showKeyLeft(
  store: ReturnType<typeof fileStore>,
  deployment: SandboxDeployment,
): Promise<void> {
  const agent = await loadAgentItem(store)
  if (!agent) return
  const limit = dailyLimitOf(agent.mandate.message, agent.business.token)
  if (limit === null) return
  const left = await keyLeftToday(
    moderatoClient(deployment.rpcUrl),
    agent.business.account,
    agent.mandate.message.agentKey,
    agent.business.token,
  )
  console.log(
    `\nYour agent's key can move ${formatUsd(left)} more today, of its ${formatUsd(limit)} a day, a limit your business set on chain.`,
  )
  if (left * 4n < limit) {
    console.log(
      'That is running low. npm run fresh sets up a fresh sandbox business with a full day.',
    )
  }
}

// The business's console shows the agent as run from the terminal.
setRequestClient('Terminal')
main(process.argv.slice(2)).catch(async (error: unknown) => {
  // A run that finds the purchase already made did what it was for, so it isn't a failure.
  if (error instanceof AlreadyBought) {
    const now = BigInt(Math.floor(Date.now() / 1000))
    const { name } = await namerFrom(() => sandboxTestBusinesses())
    for (const line of alreadyBoughtLines(error, now, name)) console.log(clean(line))
    process.exit(0)
  }
  console.error(failureWords(error))
  process.exit(1)
})

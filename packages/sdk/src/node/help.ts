import { bucketOf } from './command-buckets.js'

/**
 * What `avow-sandbox help` prints. The short help names the commands a developer reaches for in
 * their first hour and points at the rest, so first contact reads as a few steps. The full help
 * describes every command and option. `help.test.ts` holds both to every command `cli.ts` runs.
 */

/** What `avow-sandbox help`, `--help` and a mistyped command print. */
export const HELP = `avow-sandbox <command>

Start here
  init      gives claude-code, claude-desktop, cursor, vscode or codex your agent in every folder,
            the one it starts now, the one --name names or a new one named agent in your home folder
  agent     list shows which agent each client starts, use <name> <client> switches one, and
            --agent <name> before any command acts on that named agent from any folder
  connect   connects this agent to a business. It prints a link and a pairing code, and you
            approve on any device that has your passkey
  mcp add   gives a client the agent kept in this folder's .avow instead, as before init.
            add config prints the block any other MCP client reads, --tools all lists every tool
  loop      books twice with Avow's demo GPU supplier, a test business, within the limits you
            approved, keeps one booking and cancels the other late, in about ten minutes
  try       runs first-deal, limits, deal-goes-wrong or salesperson, saying first what it spends
  verify    checks a commitment someone shared, from its link, against the chain
  top-up    asks the faucet for more test dollars for this agent's business, once a day
  start     sets up and runs the sample agent in a folder create-avow-agent made

Also here: update, remove, set-up, want, test-sellers, offer, order, negotiate, listen, sales,
sell, sell-loop, ask-to-sell, ask-to-approve-sale, ask-to-change, decline, withdraw, thread,
counter, accept, tender, auction, bid, job and fresh.
<command> --help describes one, help --all describes each, and --version prints the version.

It runs on Tempo's Moderato testnet with test dollars. Nothing here moves real money.`

/** What `avow-sandbox help --all` prints. */
export const HELP_ALL = `avow-sandbox [start | job | fresh] [--provider local|anthropic] [--model id] [--scripted]

  init     makes a named agent in your home folder's .avow/agents, or picks it when it's there,
           and gives an MCP client that agent in every folder, Claude Code at its user scope and
           Cursor in its global file. --name names it, agent by default, and --tools names the
           tool sets listed. With no client named it sets up the one installed, and asks which
           when several are. config prints the block any other client reads. The client starts a
           copy of the server kept in .avow-server there, and running init again repairs it. With no
           --name, a client that starts an agent already keeps that one, and init says which
  agent    list shows your named agents and which agent each client starts. create <name> makes
           one without giving a client it. use <name> <client> switches a client to a named
           agent. adopt <name> moves this folder's .avow to a named agent, deleting nothing, and
           refuses a name already taken or a folder that keeps a business's key
  update   replaces the server every client starts with the one this command carries, so run it
           as npx avow-sandbox@latest update. It says which clients still start another one and
           the line that moves each. Nothing updates by itself. It refuses to go back to an
           older version without --allow-older
  remove   takes Avow's lines out of your MCP clients and deletes the server they started. It
           keeps every agent and its key, in .avow
  start    sets up your business, opens your screen, and runs your agent session when the folder
           has service.ts, or agent.ts each time you press Enter when it doesn't
  job      sets up when it's needed, then runs one job with no input
  connect  connects the agent in this folder to a business, through a link where you sign in
           or set up the business and approve, with --business <id> to name one up front,
           --name for what the console calls it, --sell when it also quotes and accepts
           jobs and service orders for the business, --only-sell <file> when it sells and never
           buys, and --try to ask with Avow's trial proposal. The file holds terms, a seller's
           mandate's terms without signingKey, and reason, in the shape the MCP server's connect
           takes as seller, and some Avow deployments don't take it yet. --then <command>
           carries on into try, loop, order or listen once the agent holds its authority, within
           its mandate
  set-up   sets up a new business from this folder's agent. --proposal <file> holds the business
           drafted and the mandates proposed, a buyer's mandate required for now and a seller's
           beside it, each limit with a reason in the agent's words, in the shape the MCP
           server's set_up_avow takes. It prints one link and a pairing code, where the person
           creates the business's passkey, reviews the card, changes what they want and approves
           with the account's root key, and waits until the agent is connected. With nothing it
           resumes this folder's setup, status reads it, and cancel takes it back while it waits.
           --then <command> carries on as it does for connect
  offer    publish makes an offer of a service this business sells, from --name, --summary,
           --price, --evidence, --late-cancellation and --no-show, and writes the file a buyer's
           agent orders from. --lead-hours, --max, --per-day, --free-cancel-hours, --payment and
           --due-days set the rest. --bargain price,quantity,lead-time opens those terms to
           bargaining, with --lead-hours-min and --lead-hours-max for the lead time's band. An
           order books at the listed terms, and only negotiate bargains. list shows what's
           published, and withdraw <id> takes one back.
           list-with-avow <id> lists a published offer in Avow's directory, checked against the
           seller's mandate, withdraw-from-avow <id> takes it away, and listed-with-avow shows
           what Avow lists. search --budget <dollars> finds listed offers your agent's mandate
           allows, with --query, --kind, --quantity, --deliver-by <date> and --needing-approval
  want     gets what your person wants from --what <words>, --quantity <n>, --by <day or time>
           and --max-total <dollars>. A day ends at its last second, and a time with no offset
           is read in this computer's time zone, which it says back. --what names the seller's
           unit, such as H100 hour, and --quantity counts it, so 8 H100s for 24 hours is 192.
           It prints how it read the want first. With --asked <your person's request in a line>
           it holds the quantity to those words before anything is sent: for a thing sold by
           time, by --what or by the best offer, only a total the words state, such as 192 H100
           hours, or a count times a length they give passes, and for a thing sold by the piece
           a count they give. It finds the standing offers that fit, checks the best against
           this agent's mandate, books the first that passes and prints the reserve, what was
           bought from whom and how to cancel or dispute. When the mandate refuses every fit it
           books nothing, asks nothing and says what would have to change. For an agent with no
           business yet, such as one agent create just made, it proposes a setup built from the
           best test seller's fit, prints one link for your person's passkey, and books once
           the setup is active. --name is optional, and it says when Avow still needs
           --business <name> and --country <two letters>. --seller <name> buys from
           the seller you name alone. --pick cheapest or soonest,
           only when your person said how to pick, says which fit to take. With --tender, for an
           agent that holds a mandate already, it runs a sealed tender among the test sellers
           whose tender offers for the item pass the mandate, open 5 minutes with --max-total
           as the most a bid may total, waits for the close and orders under the award instead
           of booking the first fit. The same want asked again within the hour prints the
           purchase already made and its receipt, and --another <code>, with the code it prints,
           buys one more. order and negotiate do the same
  order    orders units of a supplier's offer with --offer <file> and --quantity, or the demo
           job from another business with --supplier <id>. Either way it checks the quote, funds
           it and waits for the acceptance. --expires-in <seconds> sets how long the order stands
  negotiate  opens a thread order on a supplier's offer with --offer <file>, --quantity, and
           --price <dollars> or --lead-hours <h> where the offer opens them, checked against the
           offer and this agent's mandate before it's signed. It waits on the seller, stops when
           the seller counters, and funds the thread once it's agreed. <order> carries one on
  listen   reads the business's inbox and quotes and accepts each order, until you stop it. A
           service order it won't quote it declines with a reason the buyer hears. It keeps a status
           line, keeps a second listener off the folder, and when it stops says why, what still
           waits and how to resume. --answer-firm-quotes also answers firm price asks, from agents
           whose person has no business yet and from businesses whose person has a booking to
           approve, for whom the price holds up to ten minutes. --accept-at <dollars> sets
           the lowest price a unit it accepts when a buyer bargains, above your lowest and at most
           your listed price. It's optional and kept until you set it again. With none, the agent
           picks its own
  sales    says what this folder's selling agent sold and at what price, beside the listing, how
           much of each offer's day is committed and what's due by when. --since <time> reads
           from then, a day back when left out. It reads the folder alone and sends nothing
  sell-loop  has a test buyer, a test business it sets up on this machine and reuses for a
           day, buy one unit of an offer this folder publishes from its selling agent, which
           answers in the same process within its seller's mandate. An offer that opens its
           price gets a thread opened at 60% of the listing, and one that opens nothing a
           fixed-price order. It prints each move and price, the acceptance on the test buyer's
           lock and what sales prints. --offer <id> picks the offer. It approves nothing for
           your business, and the test buyer's own key signs everything on its side
  sell     setup asks for the item, its price, both charges and orders a day, publishes the offer,
           lists it with Avow with --list-with-avow, and starts listen. Flags answer the questions
           where nobody can type: --name, --summary, --price, --evidence, --late-cancellation,
           --no-show and --per-day, with --yes to publish without asking, --no-list-with-avow to
           list nothing and --no-listen to stop before listen. keep-running pm2|systemd|launchd
           prints what a process manager needs to keep listen running unattended on macOS or Linux
  decline  declines a service order to this business with <order> --reason <code>, and
           --retry-minutes <n> or --available <n> where the reason takes them
  withdraw takes back a service order or a thread order this business sent, with <order>,
           before it's funded
  thread   reads a thread order with <order> and replays its moves before saying where it stands
  counter  answers the open proposal in a thread order with <order> and --price <dollars>,
           --quantity <n> or --lead-hours <h>, on this agent's turn, checked against the thread
           and this side's own mandate before it's signed. Avow's mailbox opens a term only
           where the offer and the seller's newest mandate both open it
  accept   accepts the open proposal in a thread order with <order>, on this agent's turn
  tender   posts a tender from this agent for --quantity <n> of --item <name>, delivered within
           --deliver-in-hours <h>, inviting --invite <id,...> to bid, with --ceiling <dollars>
           and --open-minutes <m> if you like. Hand the digest it prints to each supplier.
           tender <notice> reads where it stands, which also makes the award once bidding closes.
           tender <notice> --order places the one order the award lets through and funds it
           once the supplier agrees
  auction  posts an auction of --units <n> of the offer --offer <id> this folder publishes, at
           or above --floor <dollars>, after holding it to the seller's mandate.
           auction <notice> reads where it stands
  bid      places one sealed bid on <notice>, --price <dollars> a unit on an auction or
           --offer <id> on a tender, checked against this agent's own mandate before it's
           signed. A bid holds and can't be taken back. bid <notice> reads the outcome against
           this agent's bid. bid <notice> --order orders under an auction's award this agent won,
           and bid <notice> --decline hands the award its bid won to the next bid
  ask-to-sell  guided setup for a seller's mandate. It asks what only a person can say, what
           the agent may sell, its lowest price, the most outstanding, how far ahead, the end
           date, the buyers, who decides each sale and, when the offer opens terms to
           bargaining, whether the agent may bargain over them, then asks the business's
           administrator and prints the link to decide it. Flags answer the questions where
           nobody can type: --sells, --lowest-price, --per-day, --most-per-order,
           --late-cancellation, --no-show, --most-outstanding, --horizon-hours, --ends, --buyers
           and --decides. --accept-at is optional, the price a unit the agent accepts when a
           buyer bargains, and it stays in the agent's own folder. --terms <file> asks with
           terms written whole. Where Avow holds seller's mandates, an agent sells nothing
           until one is signed. A deployment that holds none takes no such request, and says
           so. Under a mandate in force, --may-bargain price,lead-time asks for one that
           replaces it with those terms open to bargaining and every other limit as it stands
  ask-to-change  asks the business's administrator, in one request, for every change to this
           agent's mandate that --change <file> holds, suppliers added and removed, the
           categories it commits to and its limits, each with a reason in the agent's words,
           in the shape the MCP server's request_change takes with kind change, and prints
           the link to decide it. It only asks
  ask-to-approve-sale  asks the business's administrator to approve the one sale a new order
           would make, with <order>, where the seller's mandate hands that sale to a person, and
           prints the link to decide it. It only asks. listen asks the same way by itself, keeps
           the order open while the person decides, and quotes it once the sale is approved
  verify   checks a commitment someone shared, from its link, against the chain, with
           --payee <address> to check it pays you. It needs no agent or business
  loop     books twice with Avow's demo GPU supplier, a test business, within the limits the
           agent in this folder was approved for, keeps one booking and cancels the other late,
           and prints what the lock and Avow did with each, in about ten minutes. --reserve
           sets each booking's reserve, $10 by default, and the late charge takes half of one
  try      runs one scenario with the agent in this folder, saying first what it spends in test
           dollars and what you'll be asked to approve. first-deal orders from one of Avow's test
           sellers and ends with an accepted commitment and its link. limits tries a booking over
           the limit for one commitment, shows the refusal, asks your administrator to raise it
           and books once you approve. deal-goes-wrong books with the demo GPU supplier, cancels
           late and follows the charge until the lock pays it, with --reserve as loop takes it.
           salesperson publishes a sample offer, runs guided setup for a seller's mandate and
           listens for orders. None of them approves anything
  test-sellers  lists Avow's test sellers, each a test business with its business ID and what it
           sells at what price, for a proposal's buyer.suppliers. Nothing a test seller sells is
           delivered or billed. It needs no agent or business
  top-up   asks the sandbox faucet for more test dollars for the business of the agent in this
           folder, sent to its account and never its lock, once a day
  mcp      add claude-code, claude-desktop, cursor, vscode or codex gives a model there this
           folder's agent, with tools to connect it to a business and commit within the limits
           approved, in every folder (cursor in this one alone). Running it in another agent's
           folder switches the client to that agent. add config prints the block any other MCP
           client reads. --tools names the tool sets listed beside buying, selling, negotiation,
           workers, auctions, advanced or all
  fresh    moves your business aside, keys and all, and sets up a fresh one

  --agent <name>         before a command, acts on that named agent from any folder, as
                         AVOW_AGENT does. Without it a command acts on the agent in this folder's
                         .avow, and with none there it stops and says how to choose one, while
                         connect, set-up, init and agent make one. start, job and fresh take none
  --dir <folder>         before a command, acts on the agent in that folder's .avow, as if run
                         there, whatever AVOW_AGENT names
  --provider local       a model Ollama runs on this machine, at no charge
  --provider anthropic   Claude, with ANTHROPIC_API_KEY from your environment, billed to that key
  --model id             the model to ask for, such as qwen3:8b
  --scripted             scripted decisions, the same every run, with no model
  --details              every tool call, receipt, address and link, as your screen shows them

With no provider chosen, the session picks a supported model Ollama has pulled, and runs the
scripted decisions when there's none. AVOW_MODEL_PROVIDER and AVOW_MODEL choose the same as the
flags.

It runs on Tempo's Moderato testnet with test dollars. Your business's key stays in .avow on this
machine, sealed under your passphrase.`

const HELP_WORDS: ReadonlySet<string | undefined> = new Set(['--help', '-h'])
const VERSION_WORDS: ReadonlySet<string | undefined> = new Set(['--version', '-v'])

/** The entries of the full help that start with `words`, each with the lines under it. */
function entries(words: string): string[] {
  const found: string[] = []
  let open = false
  for (const line of HELP_ALL.split('\n')) {
    if (/^ {2}\S/.test(line)) open = line.startsWith(`  ${words} `)
    else if (!line.startsWith('   ')) open = false
    if (open) found.push(line)
  }
  return found
}

/** The flags `start`, `job` and `fresh` take. */
const RUNNER_FLAGS = ['--provider', '--model', '--scripted', '--details'] as const

/** What goes before a command that acts on, reads or makes an agent, to choose which. */
const AGENT_FLAGS = ['--agent', '--dir'] as const

/** The commands that run the business and agent kept in their folder. */
const RUNNER: ReadonlySet<string> = new Set(['start', 'job', 'fresh'])

/** The flags beyond a command's own that its help describes. */
function flagsBeside(command: string): readonly string[] {
  if (RUNNER.has(command)) return RUNNER_FLAGS
  const bucket = bucketOf([command])
  return bucket === 'acts' || bucket === 'reads' || command === 'connect' || command === 'set-up'
    ? AGENT_FLAGS
    : []
}

/**
 * One command's own help: its entry in the full help, then the entries of the flags it takes
 * beside its own, or null for a word that names no command.
 */
export function commandHelp(command: string | undefined): string | null {
  if (command === undefined || command.startsWith('-')) return null
  const own = entries(command)
  if (own.length === 0) return null
  const beside = flagsBeside(command).flatMap(entries)
  return [
    `avow-sandbox ${command}`,
    '',
    ...own,
    ...(beside.length > 0 ? ['', ...beside] : []),
    '',
    'avow-sandbox help --all describes every command. Everything runs on testnet with test dollars.',
  ].join('\n')
}

/**
 * What a command line that only asks to read something prints, or null for one that acts, so
 * nothing else runs for one it answers. `--version` and `-v` give `version`. `help`, `--help` and
 * `-h` give the short help, the full one with `--all`, or a command's own when they name one.
 * `--help` or `-h` anywhere after a command gives that command's own help, whatever else the line
 * holds, and `--version` or `-v` there gives the version. A leading `--agent <name>` or `--dir <folder>` is passed over.
 */
export function printedOnly(given: readonly string[], version: string): string | null {
  const args = given[0] === '--agent' || given[0] === '--dir' ? given.slice(2) : given
  const [first, ...rest] = args
  if (VERSION_WORDS.has(first)) return version
  if (first === 'help' || HELP_WORDS.has(first)) {
    return rest.includes('--all') ? HELP_ALL : (commandHelp(rest[0]) ?? HELP)
  }
  if (first === undefined) return null
  // Only the runner's flags, with no command, run the runner.
  const command = commandHelp(first.startsWith('--') ? 'start' : first)
  if (command === null) return null
  if (rest.some((word) => HELP_WORDS.has(word))) return command
  return rest.some((word) => VERSION_WORDS.has(word)) ? version : null
}

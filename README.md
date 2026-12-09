# Avow

The commitment layer for autonomous trade.

Avow lets a verified business give its AI agents the authority to make commitments, and backs each commitment with money reserved for one named supplier. A supplier can then accept an agent it has never met, because it can check who is responsible for the agent, what the agent may commit to, and what money stands behind the commitment.

This repository holds the open parts of Avow that developers and suppliers run themselves.

> **Status:** pre-release and testnet only. Nothing here moves real money, and every interface will change before 1.0.

## What's here

| Package | What it does | Status |
| --- | --- | --- |
| `avow-sandbox` | The command that connects an agent to the sandbox, run as `npx avow-sandbox connect` | First release, testnet only |
| `@avow-finance/sdk` | TypeScript SDK for agents: book with a supplier, check Avow's approval against the terms, fund the reserve with the agent's own key while Avow pays the fee, then cancel, start or read a commitment | In progress, with limits and a list of commitments next |
| MCP server, in `avow-sandbox` | Gives an agent in Claude Code, Claude Desktop, Cursor, VS Code, Codex or any other MCP client the same calls, added with `npx avow-sandbox mcp add <client>` | First release, testnet only |
| `@avow-finance/verifier` | Lets a supplier check a commitment's authorization, terms and on-chain reserve without calling Avow | In progress |
| `@avow-finance/supplier` | The adapter a supplier runs beside its own booking system. It signs agreements for agents, checks and accepts each reserve with the verifier, calls the supplier's webhook as a reserve is held and accepted, and answers one local call that checks a commitment | In progress |
| `@avow-finance/spec` | The commitment schema the others share: records, terms and their templates, references, signed messages, reason codes and the mandate check | In progress |

The supplier's quickstart is the [supplier package](packages/supplier), and a legacy buyer quickstart, from before setup was self-service, lives in [examples](examples). Each runs on its own machine against Avow's hosted API. Beside them, a [keeper](examples/keeper) sends the steps that come due on commitments reserved within its lookback, two weeks by default, so those steps land even when Avow is down.

## Set up Avow with your coding agent

Tell your coding agent "Set up Avow from https://avow.docs.buildwithfern.com/docs/get-started/agent-setup.md and buy a test service". Always give it that address, since web search doesn't find Avow yet. It's the Markdown copy of [For coding agents](https://avow.docs.buildwithfern.com/docs/get-started/agent-setup) on the docs site, which holds every step it follows. It asks you before it runs an install or changes an MCP client's settings, adds Avow's MCP server, sets up a test business for you or connects to yours, and hands you a pairing code and a link. You approve its limits with your passkey, and nothing the agent does approves anything. The [`avow-commitments`](skills/avow-commitments) Agent Skill then tells it when a commitment is the right tool.

To add the MCP server yourself, run `npx avow-sandbox mcp add claude-code` in the agent's folder, with `claude-desktop`, `cursor`, `vscode` or `codex` in place of `claude-code` for those clients, or `config` to print the block any other MCP client reads.

## Install Avow as a Claude Code plugin

This repository is also a Claude Code plugin, so one install brings the [`avow-commitments`](skills/avow-commitments) skill and Avow's MCP server together. In Claude Code, run `/plugin marketplace add Avow-Finance/avow`, then `/plugin install avow@avow`. The plugin starts the server with `npx avow-sandbox` at the exact version this repository last released, so Node 22.12 or later has to be on your path.

The server keeps the agent's key in `.avow` in the folder you start Claude Code in, exactly where `npx avow-sandbox mcp add claude-code` keeps it. The key never leaves that machine, and installing the plugin makes no key at all. The agent makes one only when it connects or sets up a business, so start Claude Code in the agent's own folder and give a second agent a folder of its own. Everything runs on Tempo's Moderato testnet with test dollars, and the plugin is licensed under the [Apache License 2.0](LICENSE) like the rest of this repository.

## How a commitment works

1. A business passes verification and names an administrator.
2. The administrator signs a mandate that sets what one agent may commit to, and the agent gets a scoped key on Tempo.
3. The agent asks a supplier to reserve capacity, such as GPU time with a $500 cancellation charge.
4. Avow checks the mandate, and $500 of the business's own money is reserved for that supplier.
5. The supplier's verifier checks the reserve on-chain and every term that binds the supplier against the supplier's own. The supplier accepts on the lock, and only then grants the capacity.
6. When the job completes, the money goes back to the business. A late cancellation pays the agreed charge after a contest window, and never more than the reserve.

Avow is built first on [Tempo](https://tempo.com) testnet, with other rails to follow.

## What opens next

`@avow-finance/spec` holds the working schema and terms format under Apache 2.0, because the verifier needs them to check a commitment. The format is provisional and will change after supplier calls, under the rules in that package's README. Once a real counterparty has used it, the written specification will be published in the public domain (CC0). This code isn't that specification and isn't CC0. The reserve contract will be published once it has been audited.

## Develop

You need Node 22.12 or later and pnpm 10. Without pnpm, install it with `npm install -g pnpm@10`, adding `sudo` if npm asks for permission.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, the build, type checks and tests. See [CONTRIBUTING.md](CONTRIBUTING.md) for how changes get in.

## Security

Please report vulnerabilities privately to contact@avow.finance, never in a public issue. See [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE)

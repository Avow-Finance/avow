# avow-sandbox

The command that connects your agent to Avow's testnet sandbox.

```sh
npx avow-sandbox@latest init
```

Run it once, from any folder. It makes your agent, named `agent` and kept in your home folder, and your MCP client has Avow's tools for that agent in every folder. If your client starts an agent already, add `--name` with that agent's name, so the client keeps it. Then tell your agent what you want to buy, such as "I want 8 H100s for 24 hours by Friday, no more than $400", and approve once from the link it sends. A coding agent should start from [For coding agents](https://avow.docs.buildwithfern.com/docs/get-started/agent-setup).

To connect to a business from the terminal instead, make the agent, unless `init` already has, and connect it.

```sh
npx avow-sandbox agent create agent
npx avow-sandbox --agent agent connect --name "My agent"
```

`connect` makes your agent's key on this machine, asks for authority and prints a pairing code and a link. Open the link, sign in or set up your business, and approve once the code there matches. Add `--business <id>`, from the Business page of the Avow console, to ask one business only. Add `--sell` to let the agent quote and accept jobs and service orders for your business. Once you approve, `npx avow-sandbox --agent agent try first-deal` buys one test service.

`init` keeps a copy of the server in `.avow-server` in your home folder, and your MCP client starts that one. Nothing updates it by itself. `npx avow-sandbox@latest update` does, and `npx avow-sandbox@latest remove` takes Avow out of your clients and keeps your agents' keys.

It runs the command from [`@avow-finance/sdk`](https://www.npmjs.com/package/@avow-finance/sdk), so `npx avow-sandbox help` lists everything else it does. Testnet only. Nothing here moves real money.

# avow-sandbox

The command that connects your agent to Avow's testnet sandbox.

```sh
npx avow-sandbox connect --name "My agent"
```

A coding agent should start from [For coding agents](https://avow.docs.buildwithfern.com/docs/get-started/agent-setup). Run `npx avow-sandbox@latest init` once, from any folder, and your MCP client has Avow's tools for your agent, named `agent` and kept in your home folder, in every folder. Once you approve, `npx avow-sandbox try first-deal` buys one test service.

The command makes your agent's key on this machine, asks for authority and prints a pairing code and a link. Open the link, sign in or set up your business, and approve once the code there matches. Add `--business <id>`, from the Business page of the Avow console, to ask one business only. Add `--sell` to let the agent quote and accept jobs and service orders for your business.

It runs the command from [`@avow-finance/sdk`](https://www.npmjs.com/package/@avow-finance/sdk), so `npx avow-sandbox help` lists everything else it does. Testnet only. Nothing here moves real money.

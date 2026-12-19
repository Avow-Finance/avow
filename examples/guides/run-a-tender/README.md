# Run a tender

The script behind [Run a tender](https://avow.docs.buildwithfern.com/docs/run-a-tender). The agent in the folder posts a tender for 192 "Test H100 tender hour", invites every test seller the sandbox lists, waits five minutes for the close, reads the award and orders under it.

It needs an agent connected with `npx avow-sandbox connect`, whose mandate names both test sellers and services and allows $200 for one commitment and at once.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/run-a-tender/main.js   # in the agent's folder
```

It prints the tender's digest and each test seller it invited by name, when bidding closes, which seller the award went to and its total, the order it placed and where it stands, and the link where your person stops the agent. It exits with 1 when no award was made, when Avow still hasn't awarded two minutes after the close, or when the seller didn't accept.

`main.test.ts` runs it offline against a stand-in for the SDK's auction calls. It has no live test here. The SDK's `award-order.live.test.ts` orders under an award on testnet.

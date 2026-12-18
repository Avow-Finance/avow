# Buy something

The script behind [Buy something](https://avow.docs.buildwithfern.com/docs/buy-something). The agent in the folder books 24 test H100 hours for at most $60 with `want`, at the listed price, from a test seller.

It needs an agent connected with `npx avow-sandbox connect`, whose mandate names Tinderbrook Compute (test business) and services and allows $27 for one commitment and at once. `connect` makes the agent's key in `.avow` when you run it, and your administrator approves with a passkey.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/buy-something/main.js   # in the agent's folder
```

It prints the reserve and the seller, what was bought and its price, the link anyone can check against the chain and the link where your person stops the agent. It says booked only once the seller accepted, and exits with 1 when nothing was reserved.

`main.test.ts` runs it offline against a stand-in for the SDK's `want`. It has no live test of its own. The SDK's `want.live.test.ts` runs a want on testnet and books nothing, from a business whose root key is made at run time. `want-bargain.live.test.ts` books one, from a business of its own whose run-time root key signs the mandate a booking with a test seller needs.

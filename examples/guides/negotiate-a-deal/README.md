# Negotiate a price

The script behind [Negotiate a price](https://avow.docs.buildwithfern.com/docs/negotiate-a-deal). The agent in the folder wants 192 test H100 hours for at most $400, under the listing, so `want` bargains with the test seller's agent and reserves only once both agree.

It needs an agent connected with `npx avow-sandbox connect`, whose mandate names Tinderbrook Compute (test business) and services and allows $200 for one commitment and at once.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/negotiate-a-deal/main.js   # in the agent's folder
```

It prints the seller's ask, every move in the thread with its total, whether the seller accepted on your lock and the link where your person stops the agent. An agreed thread is no commitment until that acceptance, and it exits with 1 when nothing was committed.

`main.test.ts` runs it offline against a stand-in for the SDK's `want`, with the guide's three moves. It has no live test of its own. The SDK's `want-bargain.live.test.ts` runs such a bargain on testnet, from a business whose root key is made at run time and signs the agent's mandate for the test seller.

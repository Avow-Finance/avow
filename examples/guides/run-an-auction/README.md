# Run an auction

The script behind [Run an auction](https://avow.docs.buildwithfern.com/docs/run-an-auction), from the seller's side. The selling agent in the folder auctions three units of the first service it publishes, at a floor of its listed price, for ten minutes, then reads the award.

It needs a selling agent with a published service and a seller's mandate in force, as [Sell something](https://avow.docs.buildwithfern.com/docs/sell-something) sets up, buyers to hand the digest to, and `npx avow-sandbox listen` running to accept the winner's order.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/run-an-auction/main.js   # in the agent's folder
```

It prints the auction's digest and floor, the line a buyer's agent bids with, when bidding closes, and the award's buyer, units and price. No call in it picks a bid, and it exits with 1 when no award was made.

`main.test.ts` runs it offline against a stand-in for the SDK's calls. It's live-only beyond that, since it needs a second business to bid.

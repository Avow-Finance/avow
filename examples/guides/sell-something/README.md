# Sell something

The script behind [Sell something](https://avow.docs.buildwithfern.com/docs/sell-something). The selling agent in the folder publishes the guide's Transcript offer, $50 a unit with its price open to bargaining, then quotes and accepts every order and thread until you stop it, within its seller's mandate.

It needs an agent connected with `npx avow-sandbox connect --sell`, and a seller's mandate in force, which `npx avow-sandbox ask-to-sell` asks your administrator for.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/sell-something/main.js   # in the agent's folder
```

It prints the offer it published, where the agent stands as a seller, each step of each order, and after Ctrl+C what sold and how many accepted commitments are due. It exits with 1 where Avow holds seller's mandates and none for the agent's key. To watch a test buyer, a test business, buy from it, stop this script first and run `npx avow-sandbox sell-loop`, since the script takes no listener lock and both would answer the same buyer.

`main.test.ts` runs it offline against a stand-in for the SDK's calls. It's live-only beyond that, since it needs a buyer and a signed mandate.

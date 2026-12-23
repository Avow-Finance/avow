# Resell what you buy

The script behind [Resell what you buy](https://avow.docs.buildwithfern.com/docs/resell), from the reseller's side. The agent in the folder publishes a $40 test job that runs on one H100, and for each order books that compute from Avow's demo GPU supplier, a test business, quotes terms that name the booking, and accepts once the buyer funds.

It needs an agent connected with `npx avow-sandbox connect --sell` whose mandate names `avow-demo-gpu`, and a seller's mandate in force from `npx avow-sandbox ask-to-sell`. A second agent in a second business orders with `examples/service-business`.

```sh
pnpm install && pnpm build   # once, from the repository's root
node <repo>/examples/guides/dist/resell/main.js   # in the agent's folder
```

It prints the job it published and the offer file it wrote, then for each order the compute booking in your own lock, the quote that names it and the acceptance on the buyer's lock. The buyer's check shows only that the booking was accepted when it was checked, and no reserve backs your promise to deliver the job.

`main.test.ts` runs it offline against a stand-in for the SDK's calls. It's live-only beyond that, since it needs two businesses.

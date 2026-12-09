# Service business

One agent runs a small service business on Tempo's Moderato testnet with test dollars. It publishes a `job/1` offer, a person sets its seller's mandate and the administrator signs it, it takes a buyer's order, and it books the compute the job runs on from Avow's demo GPU supplier, a test business. Its quote is version 3 terms that name that booking, so the buyer checks the compute before it reserves anything. A second agent, in a second business, orders the job.

[Build an autonomous business](https://avow.docs.buildwithfern.com/docs/autonomous-business) walks through every step, and each step there is a command of this example.

## Commands

Build it from the repository's root with `pnpm install` and `pnpm build`, then run each command in an agent's folder, the one `npx avow-sandbox connect` made. Between `publish` and `serve`, the seller runs the SDK's guided setup with `npx avow-sandbox ask-to-sell`, where a person answers each limit of the seller's mandate and the administrator signs it with their passkey.

| Command | Folder | What it does |
| --- | --- | --- |
| `publish` | The seller's | Publishes the job offer, keeps it in `.avow` and writes `test-fine-tuning.offer.json` for the buyer |
| `serve` | The seller's | Says what each order spends, then books each order's compute, quotes and accepts within both of its mandates |
| `order <offer file>` | The buyer's | Says what the order reserves, orders one job, checks the compute it names, reserves, and reads the job back from the chain |

```sh
node examples/service-business/dist/main.js help
```

## What it proves

The buyer's check proves a matching compute booking was accepted when it was checked, and nothing after that. The buyer's reserve backs the job's two charges against the buyer. The compute booking's reserve backs what the seller owes the GPU supplier. No reserve backs the seller's promise to deliver the job, and the example says so wherever it shows a sale.

No agent approves anything, every business is a test business, and keys stay in each agent's `.avow`. The example ends at the seller's acceptance and delivers no work, so nothing is paid and both reserves come back by their release dates. The buyer's order books at the listed terms. A job's terms aren't opened to bargaining, and a buyer's agent bargains only over a service, by opening a thread order with `negotiate`.

## Test

```sh
pnpm --filter @avow-examples/service-business test
```

The tests run offline. They check the offer is a sound job whose compute fits what the demo supplier lists, that a person's answers to guided setup build a seller's mandate the offer sells under, that every sentence the app says keeps to the rules above, that the built command runs, and that every step of the walkthrough names a command this example takes, with guided setup answered in full between `publish` and `serve`. A run on testnet needs the administrator's passkey for each approval, so no automated live test runs it.

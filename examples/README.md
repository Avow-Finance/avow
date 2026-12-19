# Examples

Setting up a business is self-service. A person creates one in the console with a passkey, or an agent runs `npx avow-sandbox connect` and its person approves, as [Connect your own agent](https://avow.docs.buildwithfern.com/docs/get-started/connect-your-agent) shows. The starter gives an agent $500 of authority on Tempo's Moderato testnet in two commands, and the sandbox registers its business itself. Two quickstarts run Avow's flow on Moderato against Avow's hosted API. A buyer and a supplier each run one on their own machine, so the flow is proven between two parties Avow doesn't operate. A keeper sends the steps the locks' deadlines bring due on recent commitments, so those don't wait on Avow either.

- [starter](starter) is where a developer starts. One command makes a folder holding `agent.ts`, and `npm start` registers a sandbox business, enrolls its agent's mandate and runs the agent against Avow's demo supplier, refusals included. Then `npm run loop` shows the whole loop in about ten minutes, with a kept booking released whole and a late cancellation charged per its terms.
- [supplier](../packages/supplier) is the supplier adapter, which lives in its own package. It signs terms agreements for agents, asks Avow to authorize each funded reserve, checks Avow's authorization, the buyer's mandate and the lock with the verifier, and sends its acceptance to the lock. It reports a charge on a booking cancelled late or never used.
- [buyer](buyer) is a legacy quickstart, from before setup was self-service. It takes a business from an empty account to a reserve the supplier accepts. It creates the business's lock, signs its agent's mandate, puts the agent's key on the account, enrolls the agent with Avow and books. It cancels a booking too, and contests a charge the supplier reports.
- [service-business](service-business) is one agent running a small service business. It publishes a job offer, a person sets its seller's mandate and the administrator signs it, and for each order it books the compute the job runs on from Avow's demo GPU supplier, a test business, and quotes terms that name that booking. [Build an autonomous business](https://avow.docs.buildwithfern.com/docs/autonomous-business) walks through it.
- [guides](guides) holds one short script for each guide in the docs, such as buying at the listed price, running a tender or checking a commitment before delivering. Each runs in the folder of an agent connected the way its guide says, and a test runs each one offline.
- [keeper](keeper) finds every lock a factory created and sends each step that has come due on a side reserved within its lookback, two weeks by default, such as returning a kept reserve at its release date. It sends from a key made for the run, with no Avow credentials, and a scheduled workflow runs it every 10 minutes.

## The flow

1. The supplier runs `init`, which registers it with Avow's sandbox and prints its business id.
2. The buyer runs `init`, which makes its account and lock. The legacy buyer quickstart registers no business, so the buyer books only once Avow's sandbox knows it, with test tUSD to reserve with.
3. The supplier runs `serve`, which stays up.
4. The buyer runs `enroll`, then `book`. The agent agrees terms with the supplier, Avow approves the reserve, the agent funds it while Avow pays the fee, and the supplier accepts it. The supplier grants the capacity once its acceptance lands.
5. At the booking's release date, with nothing reported, Avow's settlement service returns the reserve to the business. When Avow doesn't, the keeper does.
6. A booking cancelled late takes another path. The buyer runs `cancel` once free cancellation has ended, and Avow records when. The supplier runs `report`, and Avow confirms the late-cancellation charge, since it recorded the cancellation once free cancellation had ended and before the charge deadline. Once the contest window closes, the charge pays the supplier at most the late-cancellation amount, and the rest of the reserve goes back to the business. Before free cancellation ends, `cancel` takes the whole reserve back on the lock instead.

7. A charge the business disagrees with is contested. The buyer runs `contest` with a reason and a statement, the root key pauses the charge on the lock, and Avow records the statement for the ruling. Avow's ruling key can rule until 30 minutes after the pause on testnet, and the arbiter after that.

Starting a job comes next.

## Running them

You need Node 22.12 or later and pnpm 10. From the repository's root:

```sh
pnpm install
pnpm build
```

Then follow each quickstart's README, which lists the settings it reads. The testnet publishes its own at https://try.testnet.avow.finance/config.json.

Each quickstart keeps its keys in a state directory beside where it runs. The keys hold testnet funds only. The directory tells git to ignore everything in it, so the keys stay out of commits. Back it up, since the keys can't be made again.

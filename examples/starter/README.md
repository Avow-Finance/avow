# Starter

One command makes a folder holding `business.ts`, `agent.ts`, `service.ts`, `bypass.ts` and a README, then sets up its business in the same terminal, giving its agent $500 of authority on Tempo's Moderato testnet. Developers leave with a small example they can edit and lift into their own agent. [template](template) holds what the folder starts with.

```sh
npx https://try.testnet.avow.finance/create-avow-agent.tgz my-agent
```

You need Node 20 or later. Later, `npm start` in the folder picks the business up again.

## How it fits together

- `create-avow-agent` draws Avow's banner, copies the template into a new folder and starts `npm install` there quietly, with no install scripts and only package versions at least three days old, since hijacked releases run their payload at install and are usually pulled within hours. Once the install is done it runs `npm start` in the folder, which goes on as five numbered steps. The business comes first, then the agent's limits, which end with the agent trying a booking a dollar past them. Then a job runs as two commitments with nothing prepaid, and the next job's customer cancels after work starts, so your business reports the charge its terms allow and Avow confirms it. Last comes an order with no compute behind it, which the customer refuses. The business takes the template's name, `--name` gives it another, `--no-start` stops after the install, and `--no-install` stops after the copy.
- Both commands draw their steps as one rail down the left of the terminal, from `@avow-finance/terminal`, which travels inside both tarballs. Colour follows `NO_COLOR` and `FORCE_COLOR`, and a pipe gets plain text.
- The folder depends on `@avow-finance/sdk` and `tsx`. Until the SDK is on npm, the SDK comes from a tarball on the same host, and the folder imports it exactly as it will after the release.
- `npm start` runs the SDK's `avow-sandbox` command, which is the business. It reads `business.ts` in a process of its own and holds the business's root key, sealed under a passphrase the developer chooses. It registers a sandbox business with Avow's API, waits for its test dollars and creates the lock. Before it signs a mandate it shows it, asks for a yes and asks for the passphrase, and it opens the key only for that signature.
- The runner takes whether the business is set up, and which mandate the agent holds, from the chain, since the agent runs as the developer and can write `.avow`. It sets a business up again only after a yes to a question that says what that replaces.
- When the authority in `business.ts` changes, a transaction of its own from the root key revokes every other key the account's keychain still authorizes, access or admin, read from the chain from the block the factory created the lock in, so nothing the agent writes can keep one live. Then a new agent key goes on the account, and each supplier the new mandate drops comes off the lock in its own transaction. Bookings made under the old authority stay held until their release.
- `agent.ts` runs at each press of Enter in a session of its own with no controlling terminal, its output passed through pipes, with only the agent's key, through `@avow-finance/sdk/agent`. Its environment carries the session and nothing of the business's. Once it exits, its whole process group is ended. The runner won't ask for the passphrase while a process in that group is alive, or while it finds another process holding the terminal open. A process that leaves the group, or whose open files the runner can't read, escapes both checks. The prompts keep no history. The agent gets no key, environment variable or signing function from the runner, but a program running as the developer can read what they type, so in production the business key stays off the agent's machine.
- The session stays with the business in `.avow`, so a restart keeps the screen a developer has open, while Avow's relay takes its events, for a day from the first. A new session, on a first run, after `npm run fresh` or once one closes, gets the agent's current authority signed by the business's key, so the runner asks for the passphrase once and says why.
- Each run reports to the session through Avow's API. The agent's key signs a run's events, and the root key signs an authority change. The screen at `https://try.testnet.avow.finance/#session=<id>` shows a run starting, the authority changing, each refusal with its reason code, layer and amounts, each commitment, and each acceptance.
- `business.ts` names two limits. **$500 held at once** is what Avow refuses past and the lock checks against Avow's approval. **$1,000 a day moved by the key** is what the business sets on chain and the account's keychain holds. After each run the runner shows what the key can still move today, and `npm run fresh` moves a worn business aside for a fresh one.
- With `service.ts` in the folder, `npm start` goes on into the agent session once setup is done, and `npm run job` runs one job with no input. The session talks to a model through one interface, picks only a free local Ollama model on its own, and says which model runs and who pays before the first call. `checkBeforeWork` in `service.ts` runs in a process of its own with no keys, the way `business.ts` is read, and work starts only on its start verdict.
- `npm run loop` runs the SDK's `avow-sandbox loop`, the whole loop in one command once the agent holds a mandate, from this folder's setup or from `avow-sandbox connect` in any folder. The agent books one H100 for four minutes, twice, from Avow's demo GPU supplier, a test business, with a $10 reserve each. It keeps one, which the lock releases whole at the end of its window. It cancels the other once free cancellation has ended, Avow records the cancellation with its own time, the demo supplier reports the late-cancellation charge the terms allow when the booking's own agent asks it to, and Avow confirms it, so the business pays $5 of its test dollars and gets the rest back. The run loads `sandbox/loop.ts` with only the agent's key, approves nothing, and checks the mandate names the supplier and permits `cancel`, the authority left and the key's daily limit before it books anything. It prints each booking's link to check, the report's transaction and when the confirmed charge pays, in about ten minutes.
- `npm run mcp:claude-code` and `npm run mcp:claude-desktop` add the SDK's `avow-sandbox-mcp` server to Claude against the folder's agent, which Claude Code then starts in every folder. It runs as the agent with only the agent's key, offers `connect` and `status` to connect an agent the folder doesn't have yet and `authority`, `book` and `commitments` to commit with it, and posts each call's events to the runner's session marked `mcp`.

## Build the tarballs

```sh
pnpm install
pnpm build
pnpm --filter @avow-examples/starter host
```

This writes `host/create-avow-agent.tgz` and `host/avow-finance-sdk.tgz`. Serve both from the root of https://try.testnet.avow.finance with `Cache-Control: no-cache`, since each new build replaces the files at the same URLs. The SDK tarball carries the spec and the verifier inside it, so npm fetches nothing else from the host. It packs each module the sources make and nothing else a build left behind. Every package inside stays private, so neither tarball can be published to npm. To try a build before it's served, pass `--host http://localhost:8080`, serve `host/` there, and run `npx` against that origin. npx also takes the create tarball from disk with a `file:` prefix, as in `npx file:$PWD/host/create-avow-agent.tgz my-agent`, and the SDK inside it still comes from the origin you passed. A bare path makes npx run the tarball as a script.

## Test

```sh
pnpm --filter @avow-examples/starter test
AVOW_LIVE_TEMPO=1 pnpm --filter @avow-examples/starter test
```

The second line also runs the whole loop on Moderato from keys made for the run. A $200 booking passes and every verifier check passes, a $400 booking is refused by Avow with $300 left of its $500 held at once, and a $250 booking passes as a second commitment. Lowering the authority then revokes the old key on chain. In a second business, two $400 bookings are each cancelled during free cancellation, which leaves the key $200 of its $1,000 a day, so the account's keychain refuses a third $400 that Avow approved. Avow's sandbox pays each run's business its test dollars, so it needs no secrets.

The same line runs two checks that go around the SDK and Avow. In the first, the agent's key sends `reserve` straight to the lock with an approval Avow never signed, and it lands and reverts with `BadSignature`. Then the key tries to let the lock pull more than its daily limit, and the account's keychain refuses with `SpendingLimitExceeded`. In the second, the authority goes down, the node refuses anything the old key signs because the keychain revoked it, the dropped supplier is off the lock, and the new key's calls to the keychain and the lock's supplier list are refused. Neither needs registration, so both run even when the sandbox has no test dollars to pay.

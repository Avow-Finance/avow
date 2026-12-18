# A runnable script for each guide

Each folder holds the script behind one guide in the docs, a README and a test. A script runs top to bottom in the folder of an agent connected the way its guide's "Before you start" says, with that agent's own key in `.avow`, and approves nothing.

| Folder | Guide |
| --- | --- |
| [buy-something](buy-something) | Buy something |
| [negotiate-a-deal](negotiate-a-deal) | Negotiate a price |
| [run-a-tender](run-a-tender) | Run a tender |
| [run-an-auction](run-an-auction) | Run an auction |
| [sell-something](sell-something) | Sell something |
| [check-before-you-deliver](check-before-you-deliver) | Check a commitment before you deliver |
| [resell](resell) | Resell what you buy |

`pnpm --filter @avow-examples/guides test` runs every script offline. Everything runs on Tempo's Moderato testnet with test dollars, and every seller named is a test business.

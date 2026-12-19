# Check a commitment before you deliver

The script behind [Check a commitment before you deliver](https://avow.docs.buildwithfern.com/docs/check-before-you-deliver). It reads a buyer's commitment from its lock on Tempo with the open verifier, through the factories the SDK trusts, and says what the reserve holds and whether it pays you. It never asks Avow.

It needs no agent and no business, only the `#verify=` link the buyer shared and your payout address.

```sh
pnpm install && pnpm build   # once, from the repository's root
node examples/guides/dist/check-before-you-deliver/main.js "<link>" <your payout address>
```

It prints where the commitment stands and whose lock holds it, what the lock holds of the reserve, when free cancellation ends and the reserve releases, and who it pays. It exits with 1 when the chain doesn't back the commitment or it pays someone else.

`main.test.ts` runs it offline with the chain read stood in for. Run by hand against Moderato, it refuses a link to a lock no factory made with `chain.lock_unknown`.

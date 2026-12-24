# Contributing to Avow

Avow is pre-release, and the packages here change often. Issues and pull requests are welcome.

## Set up

You need Node 22.12 or later and pnpm 10.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, the build, type checks and tests. `pnpm format` fixes formatting.

## Making a change

- Open a pull request against `main`. Every change needs passing CI and a review before it merges.
- A change also needs a maintainer's approval when it touches keys or code that signs with them, the workflows, what this repo publishes to npm, or these rules, and when it turns enforcement of a rule on or loosens a check the SDK or the verifier already enforces. Any other change to settlement or dispute rules, mandates, authority checks or permissions needs an independent review, with every finding fixed, before it merges.
- Add or update tests with every change in behavior.
- Keep each pull request to one change.
- Never commit a key, token or `.env` file.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Code we keep out

Every review checks a change for these nine problems, and a finding gets fixed before the change merges.

- **Implicit coupling.** When one module relies on another's format, field names, setting names or ordering, a shared type or a test pins that contract.
- **Layer-first folders.** Code is grouped by feature, so a change to one feature stays in one place.
- **Duplication.** Each rule, constant, ABI, encoding and helper lives in one place, and everything else imports it.
- **Representable illegal states.** Types make forbidden combinations impossible to write, with unions and branded types.
- **God files.** A file owns one responsibility, and gets split when it takes on a second.
- **Shotgun surgery.** A conceptual change, such as a new message type, request field or setting, lands in one place, or a compile error names every other place it has to go.
- **Layering violations.** Dependencies point one way. `spec` depends on no other package, packages import each other only through their entry points, and core logic doesn't depend on HTTP or the chain client.
- **Pass-through wrappers.** A function that only forwards a call gets removed.
- **Validation away from the boundary.** Input becomes a typed value where it enters, whether from HTTP, the environment, a file or the chain, and an error surfaces where it happens.

## Packages

Each package lives in `packages/`. A package stays marked private until it's ready for its first release, so nothing reaches npm by accident. The public ones share one version.

### Releasing

1. Bump every public package to the same new version in one pull request, along with both versions in `server.json` and the MCP server's version in `packages/sdk/src/node/mcp-version.ts`.
2. Once it merges, a maintainer runs the Release workflow from the Actions tab. It runs the checks, packs each public package, installs the packs into an empty project to prove they run, and publishes whatever npm doesn't have yet.
3. A package's first publish uses the `NPM_TOKEN` secret in the `npm` environment. Then the package is set on npm to trust this repository's Release workflow, and the token is deleted, so later releases carry no token at all.
4. Once every package is on npm, the Release workflow publishes the docs site from the same commit, after checking that npm serves every package at that version. A release that stops before npm leaves the docs as they were.
5. A maintainer then lists the new version in the MCP Registry by hand, as [scripts/release/listing.md](scripts/release/listing.md) describes.

### The docs site

The docs site always describes what npm serves, since agents follow it word for word. Only a release puts the docs in `fern/` live. A change to them reaching main runs the Docs workflow, which checks them and publishes a preview at a link of its own, printed in the run's log, and leaves the live site alone. The Docs build job in CI checks them on every pull request too.

A fix that belongs only in the docs, such as a typo or a wrong link, waits for the next release unless a maintainer publishes it sooner from the Actions tab:

1. Merge the fix to main as usual, so the next release carries it.
2. Make a branch from the latest release's tag, such as `git switch -c docs-fix-v0.16.5 v0.16.5`, cherry-pick the fix onto it and push the branch. It may change nothing outside `fern/`.
3. Run the Docs workflow by hand and name that branch as the docs fix. It checks the branch sits on the latest release and changes only `fern/`, checks npm serves that release's version, checks the docs and publishes them.

Run by hand with no docs fix, the Docs workflow publishes the latest release's docs again as they are. It never publishes main, since main can describe commands npm doesn't serve yet.

## Words we use

Product text uses reserve, commitment, charge, dispute and release. It never uses bond, coverage, premium, claim or guarantee.

## License

By contributing, you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).

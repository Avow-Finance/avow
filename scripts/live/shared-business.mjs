#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

/**
 * One sandbox business for a whole run of the live checks. Avow's sandbox registers a few
 * businesses a day for each client and pays each one test dollars, under a daily dollar limit, so a
 * run that registered a business for every file would be refused part way. The runner makes this
 * business once, before any file runs, and names its folder in `SHARED_BUSINESS` for every file.
 *
 * A file takes it with `useSharedBusiness` before it sets its business up. That copies the
 * business's item into the file's own store, so the setup finds a business already registered
 * with its lock on chain, registers nothing, and signs a new mandate for a new agent key of the
 * file's own, which revokes every other key on the account. Each file then holds its own key, its
 * own mandate and its own commitments. The lock is shared, with its test dollars and the approval
 * the account last gave it, so a file that counts the keychain's daily limit runs first.
 *
 * The runner makes a second business the same way, the run's buyer, which `BUYER_BUSINESS` names
 * for the files that buy from Avow's test sellers.
 *
 * Run outside the runner, with nothing named, a file registers a business of its own as before.
 */

/** The variable that names the shared business's folder, or holds nothing when it wasn't made. */
export const SHARED_BUSINESS = 'AVOW_LIVE_BUSINESS'

/**
 * The variable that names the folder of the run's second business, its buyer, or holds nothing
 * when it wasn't made. The runner registers it beside the shared one, and the files `ON_BUYER`
 * lists take it with `useSharedBusiness(store, env, BUYER_BUSINESS)`. They buy from Avow's test
 * sellers through the relay, which the shared business's day of relay gas has no room for, and
 * together they stay inside one business's, so two files cost the run one registration.
 */
export const BUYER_BUSINESS = 'AVOW_LIVE_BUYER'

/** The passphrase every live file seals and opens its business's root key with. */
export const LIVE_PASSPHRASE = 'a passphrase made for this run'

/** The supplier every live business names, Avow's demo GPU supplier, a test business. */
export const LIVE_SUPPLIER = { id: 'avow-demo-gpu', url: 'https://supplier.testnet.avow.finance' }

/**
 * Live files that genuinely need a business of their own, each with why, so each one is one more
 * registration a run makes. Avow's relay pays an agent's reserve fees only up to a day's gas for
 * each sandbox business, about seven reserves on Moderato, so a file that books through the relay
 * once the run's business has used most of that comes here. A file here may still take the run's
 * business for another of its parties.
 */
export const OWN_BUSINESS = Object.freeze({
  'packages/sdk/src/sandbox/negotiate.live.test.ts':
    "A negotiation needs a buyer and a seller in two businesses, since a business doesn't buy from itself. The seller takes the run's business and the buyer registers its own.",
  'packages/sdk/src/sandbox/award-order.live.test.ts':
    "An award needs a buyer and a seller in two businesses, since a business doesn't buy from itself. The seller takes the run's business and the buyer registers its own.",
  'packages/sdk/src/sandbox/loop.live.test.ts':
    "Its two $10 bookings go through Avow's relay, and the files on the run's business already book five reserves through it, near all the relay pays for one sandbox business in a day.",
  'packages/sdk/src/sandbox/one-time-limit.live.test.ts':
    "Its reserve has to go through Avow's relay, and on the run's business it came after the relay had paid for all it does for one business in a day, so the relay refused it before the keychain's limit was reached.",
})

/**
 * Live files that buy on the run's second business, each with what it reserves through Avow's
 * relay there. The relay pays for about seven reserves a day for one sandbox business, so the
 * reserves listed here have to stay under that.
 */
export const ON_BUYER = Object.freeze({
  'packages/sdk/src/sandbox/want-bargain.live.test.ts':
    'One $192 reserve, which on the shared business came after the relay had paid for all it does for one business in a day.',
  'packages/sdk/src/node/docs.live.test.ts':
    "Up to three reserves, $26.40, $192 and $182.40, one for each buying step the developer pages mark: a want at a test seller's listing, a want bargained down, and an order under a tender's award.",
})

/**
 * Live files that register businesses of their own and so run only when started by hand, each
 * with why. Each skips itself when the runner names a shared business, so a nightly run registers
 * no more than its own and the ones `OWN_BUSINESS` lists.
 */
export const BY_HAND = Object.freeze({
  'packages/sdk/src/node/sell-loop.live.test.ts':
    "sell-loop sets up a test buyer of its own, a second business beside the seller the file registers, and one more registration would take a nightly run past the sandbox's daily test dollars for one client.",
})

/**
 * Live files that have to run on the shared business before any other file touches its lock, each
 * with why. The runner runs them first, in this order, ahead of every other file.
 */
export const RUN_FIRST = Object.freeze({
  'examples/starter/src/limits.live.test.ts':
    "It counts the keychain's daily limit, which counts each rise in the lock's approval, and the bypass file leaves an approval on the lock.",
})

/** The SDK as Node loads it, from its build, which the runner's job makes before it runs. */
const sdk = () => import('../../packages/sdk/dist/node.js')

/** Answers yes to every question, with the one passphrase. */
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}

/** Registers one sandbox business under `name` and keeps it in the folder `dir`. */
export async function makeSharedBusiness(dir, name = 'Live Checks') {
  const { fileStore, prepareSandboxBusiness } = await sdk()
  await prepareSandboxBusiness({
    config: { name, authority: 500, dailyLimit: 1000, suppliers: [LIVE_SUPPLIER] },
    prompts,
    store: fileStore(dir),
    session: null,
    log: () => {},
  })
}

/**
 * Puts one of the run's businesses in `store`, the shared one unless `named` is `BUYER_BUSINESS`,
 * and answers whether it did. With nothing named it does nothing, so the file registers its own.
 * When the runner couldn't make the business it throws, so a file fails at once and registers
 * nothing in its place.
 */
export async function useSharedBusiness(store, env = process.env, named = SHARED_BUSINESS) {
  const dir = env[named]
  if (dir === undefined) return false
  if (dir === '') {
    throw new Error(
      named === BUYER_BUSINESS
        ? "The run's buyer, its second sandbox business, couldn't be made, so this file registers none of its own."
        : "The run's shared sandbox business couldn't be made, so this file registers none of its own.",
    )
  }
  const { fileStore } = await sdk()
  const business = await fileStore(dir).read('business')
  if (business === null) throw new Error(`No sandbox business is kept in ${dir}.`)
  await store.write('business', business)
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, name] = process.argv.slice(2)
  if (!dir) {
    console.error('Give the folder to keep the business in, and a name for it if you like.')
    process.exit(2)
  }
  await makeSharedBusiness(dir, name)
}

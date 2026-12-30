import { isReasonCode, type ReasonCode } from './reasons.js'

/**
 * What each reason code means for the one who met it and what to do next, in plain words for a
 * developer or the person behind an agent. `REASON_CODES` holds the sentence a decision carries,
 * and this file holds the two lines the docs and a refusal's output add to it. Where the next step
 * is a person's, the line says whose. No line tells anyone to split a booking or to send something
 * again to get past a limit.
 */

/** The areas the docs group the codes under, in the order the page shows them. */
export const REASON_AREAS = {
  sandbox: 'Sandbox and test dollars',
  setup: 'Setting up a business',
  requests: 'Asking for authority',
  mandate: "Buyer's mandate",
  want: "Reading a person's want",
  booking: 'Bookings and orders',
  keychain: 'Keychain and relay',
  seller: "Seller's mandate",
  offers: 'Offers and listings',
  negotiation: 'Negotiation',
  auctions: 'Auctions',
  slices: 'Slices for workers',
  disputes: 'Cancellations, charges and disputes',
  terms: 'Terms',
  dependencies: 'Commitments that rely on another',
  verifying: 'Checking a commitment',
  payments: 'Payments',
  api: "Requests to Avow's API and signed messages",
  session: 'The agent session',
} as const

export type ReasonArea = keyof typeof REASON_AREAS

/** One code's two lines and the area the docs list it under. */
export interface ReasonGuide {
  area: ReasonArea
  /** What happened, in one line. */
  happened: string
  /** What to do next and who does it, in one line. */
  next: string
}

/**
 * Every reason code's guide. A code added to `REASON_CODES` without an entry here fails to
 * compile, and so does an entry for a code that isn't there.
 */
export const REASON_GUIDE: Record<ReasonCode, ReasonGuide> = {
  // Sandbox and test dollars
  'sandbox.closed': {
    area: 'sandbox',
    happened:
      'Avow has switched off sandbox registration and its faucet for now, so nothing was registered and no test dollars were sent.',
    next: 'Try again later. Nothing on your side changes this, and a business you already set up keeps the test dollars it has.',
  },
  'sandbox.limit_reached': {
    area: 'sandbox',
    happened:
      'A sandbox limit is reached, such as one top-up a day for a business, the businesses one network address sets up in a day, or the setups it has waiting for approval at once.',
    next: 'Wait until the time the answer gives in `retryAt`, then send the same request. The error says which limit it was, and a business keeps the test dollars it already has.',
  },
  'sandbox.budget_spent': {
    area: 'sandbox',
    happened:
      'The faucet has sent every test dollar its total budget allows, so it registers no new business and sends no top-up.',
    next: 'Only Avow can raise the budget. Carry on with a business you already have, and open an issue on the Avow repository if it lasts.',
  },
  'sandbox.pool_empty': {
    area: 'sandbox',
    happened:
      "The faucet's pool of test dollars can't pay another business or top-up for now, so nothing was registered or sent.",
    next: 'Try again later, since Avow refills the pool. Running the same command again picks up where it stopped, and a business you already have keeps its test dollars.',
  },
  'sandbox.faucet_fees_low': {
    area: 'sandbox',
    happened: 'The faucet is short of its own network fees, so it sent nothing.',
    next: 'Try again in a few minutes. The fees usually refill by themselves.',
  },
  'sandbox.taken': {
    area: 'sandbox',
    happened:
      'The account, lock or signing key already belongs to another business or supplier Avow records.',
    next: "Use keys of your own. A new folder makes fresh ones, and a supplier's adapter makes new keys when `init` runs with a new `STATE_DIR`.",
  },
  'sandbox.session_taken': {
    area: 'sandbox',
    happened: 'Another sandbox business already posts its events to this session.',
    next: 'Start a session of your own and post to that one.',
  },
  'sandbox.session_expired': {
    area: 'sandbox',
    happened: 'This session took events for a week after its first one and has ended.',
    next: 'Start a new session and post to that one.',
  },
  'sandbox.session_full': {
    area: 'sandbox',
    happened: 'This session holds as many events as a session can.',
    next: 'Start a new session and post to that one.',
  },
  'sandbox.event_too_large': {
    area: 'sandbox',
    happened: 'The event is larger than a session keeps, so it was not posted.',
    next: 'Post a smaller event.',
  },
  'sandbox.session_rate': {
    area: 'sandbox',
    happened: 'Your business is posting session events faster than the sandbox allows.',
    next: 'Wait until the time the answer gives in `retryAt`, then post again.',
  },

  // Setting up a business
  'setup.terms_invalid': {
    area: 'setup',
    happened:
      "The mandates the setup proposes can't stand as written, such as a limit of zero or an end date already past, so nothing was asked.",
    next: 'Fix the proposal and ask again. Take each limit from your person or the task, and set an end date in the future.',
  },
  'setup.over_ceiling': {
    area: 'setup',
    happened:
      'The setup, or the limits an agent proposed when it connected, asks for more than this deployment lets a setup propose or approve.',
    next: "Propose limits within the ceilings, which the error names and `GET /v1/sandbox/setup-ceilings` lists. When the task needs more, the business's administrator signs a larger mandate in the console once the business exists.",
  },
  'setup.budget_past_week': {
    area: 'setup',
    happened:
      "The setup offered a weekly budget beside a booking whose reserve is released after seven days, so the budget can't carry it.",
    next: 'Propose the setup again with the booking alone, which your person can allow once, or pick a booking released within the week.',
  },
  'setup.approval_mismatch': {
    area: 'setup',
    happened:
      "The approval sent doesn't approve this setup as it was shown, so nothing was set up.",
    next: 'The person opens the setup link again, reviews the card as it stands now and approves again with the passkey.',
  },
  'setup.business_exists': {
    area: 'setup',
    happened:
      'The account already has a business, and this approval only ever makes a new one, so nothing was set up.',
    next: 'Connect to the business that exists, with `connect` or `npx avow-sandbox connect`. Its administrator approves the agent.',
  },
  'setup.buyer_required': {
    area: 'setup',
    happened:
      "The setup proposes no buyer's mandate, and this deployment doesn't take an agent that only sells, so nothing was asked.",
    next: "Propose a buyer's mandate, with a seller's mandate beside it when the agent sells.",
  },
  'setup.approval_used': {
    area: 'setup',
    happened:
      'That approval was already taken for its setup, which has ended, so it approves nothing again.',
    next: 'Start a new setup and have the person approve that one.',
  },
  'setup.booking_missing': {
    area: 'setup',
    happened: 'The setup that approval names approved no booking, so it approves no reserve.',
    next: "Book under the mandate the setup granted. Where that mandate hands a booking to a person, the business's administrator approves it.",
  },
  'setup.booking_mismatch': {
    area: 'setup',
    happened:
      "The reserve isn't the booking the setup approved. Its terms, supplier, payee, reserve, mandate, agent or business differ.",
    next: "Fund exactly the booking the person approved, which `want` with `wait_seconds` does. Any other booking takes new authority from the business's administrator.",
  },
  'setup.booking_used': {
    area: 'setup',
    happened:
      'The one booking the setup approved was reserved already, and its approval is good for one reserve.',
    next: "Nothing more books on that approval. Tell your person, since another booking takes new authority from the business's administrator.",
  },
  'setup.booking_lapsed': {
    area: 'setup',
    happened: "The setup's approval of its one booking has lapsed, so it approves no reserve.",
    next: "Tell your person the booking wasn't made. Booking again takes new authority from the business's administrator.",
  },
  'setup.proof_lapsing': {
    area: 'setup',
    happened:
      "The approval's transaction stops being good within seconds, too soon to reach Tempo, so Avow took none of it.",
    next: 'The person approves again on the setup page, which signs a fresh transaction.',
  },
  'setup.proof_pending': {
    area: 'setup',
    happened:
      "The setup's transaction may still land, since the chain hasn't passed the time it stays good until, so it isn't replaced or cancelled yet.",
    next: 'Wait a minute, then try again from the setup page. Nothing needs signing before then.',
  },
  'setup.proof_endless': {
    area: 'setup',
    happened:
      "The approval's transaction isn't bound to stop being good within a minute, so it could land long after its setup ended, and Avow took none of it.",
    next: "The person approves again on Avow's setup page, which signs a transaction on Tempo's expiring nonce lane.",
  },
  'setup.key_held': {
    area: 'setup',
    happened:
      "The agent's key is already on the account, though Avow saw no receipt for the setup's transaction, so that transaction isn't replaced or cancelled.",
    next: 'Read the setup again with `setup_status`, since whoever reads it carries it on. If it ends as failed, start a new setup.',
  },
  'setup.proof_landed': {
    area: 'setup',
    happened:
      "The setup's transaction landed, or the agent's key is already on the account, so there is nothing to replace.",
    next: 'Read the setup again with `setup_status`, since whoever reads it carries it on.',
  },
  'setup.proof_reverted': {
    area: 'setup',
    happened:
      "The setup's transaction landed and failed on the chain, so the agent's key isn't on the account and the setup stopped there.",
    next: 'Start the setup again and send your person the new link to approve.',
  },
  'setup.cancelled_by_person': {
    area: 'setup',
    happened:
      'The person cancelled the setup from its page while Avow was carrying it out, so nothing was set up.',
    next: 'Ask your person what they want changed, then start the setup again with that proposal.',
  },
  'setup.moved_to_connect': {
    area: 'setup',
    happened:
      "The person signed in to a business they already have, so the setup made nothing and the agent's key asks that business for authority.",
    next: "Wait for that business's administrator to approve the agent in the console, and read where it stands with `status`. Send them the approval link again if they closed the page.",
  },
  'setup.move_unavailable': {
    area: 'setup',
    happened:
      "The agent asked with an SDK that can't carry a setup on as connect, so the setup can't move to a business its person already has.",
    next: "Update the agent's SDK with `npx avow-sandbox@latest` and ask again, or the person creates a new business's passkey on the setup page.",
  },
  'setup.join_unavailable': {
    area: 'setup',
    happened:
      "The setup can't join a business its person already has. Its agent asked with an earlier SDK, it sells or offers no booking, or the business's lock is from before guarded changes.",
    next: 'The person signs in and adds the agent to their business instead, or updates the SDK with `npx avow-sandbox@latest` and asks again.',
  },
  'setup.join_short': {
    area: 'setup',
    happened:
      "The business's account holds less than the booking's reserve, so the agent didn't join it and nothing was booked.",
    next: 'The person tops up the business with test dollars in the console, then opens the link again and allows the booking.',
  },
  'setup.join_bought': {
    area: 'setup',
    happened:
      "An agent of the business bought or asked for this, or something that may be the same, within the hour, and your person hadn't said to buy another, so nothing was booked.",
    next: 'Ask your person to look at the setup page again. It shows what was bought and when, and they choose there whether to buy another.',
  },
  'setup.join_lapsed': {
    area: 'setup',
    happened:
      "The approval ran out before its transaction reached the business's lock, so nothing was booked.",
    next: 'Start the setup again and send your person the new link to allow.',
  },
  'setup.proof_replaced': {
    area: 'setup',
    happened:
      'Another transaction already replaced the one this request names, so this request changes nothing.',
    next: 'Reload the setup page and carry on from what it shows now.',
  },
  'setup.proposal_refreshed': {
    area: 'setup',
    happened:
      "The agent refreshed the setup's booking with a fresh quote after the page showed it, so this approval approves nothing.",
    next: 'The person reviews the booking as the page shows it now and approves again.',
  },
  'setup.refresh_limit': {
    area: 'setup',
    happened:
      "The setup's booking was already refreshed as many times as a setup allows, so it keeps the terms it has.",
    next: 'The person approves before the booking lapses, or the agent starts the setup again for fresh terms.',
  },
  'setup.refresh_mismatch': {
    area: 'setup',
    happened:
      "The refreshed booking isn't the same booking at new times. Its seller, payee, commitment, offer, units, lead time, price, salt or terms differ, so nothing changed.",
    next: 'Refresh only the times of the booking the setup holds. For other terms, cancel the setup and start a new one.',
  },
  'setup.refresh_unavailable': {
    area: 'setup',
    happened:
      "The setup's booking carries no seller's firm quote, or the setup no longer waits for its person, so its booking isn't refreshed.",
    next: 'Read the setup with `setup_status` and act on where it stands. A setup that ended is started again.',
  },
  'setup.refresh_stale': {
    area: 'setup',
    happened:
      "The refresh replaces a revision of the booking that isn't the one Avow holds now, so nothing changed.",
    next: 'Read the setup again and refresh the booking it holds now.',
  },
  'passkey.required': {
    area: 'setup',
    happened:
      "The approval came as a bare key's signature, and a setup is approved only with a passkey used on Avow's site.",
    next: "The person opens the setup link and approves there with the business's passkey. No agent or script approves a setup.",
  },
  'passkey.type_invalid': {
    area: 'setup',
    happened: "The passkey's answer isn't a signature made for signing in, so it approves nothing.",
    next: "The person approves again on Avow's setup page.",
  },
  'passkey.challenge_mismatch': {
    area: 'setup',
    happened: "The passkey signed a different challenge than this approval's.",
    next: 'The person reloads the setup page and approves again, so the passkey signs this setup as it stands.',
  },
  'passkey.origin_mismatch': {
    area: 'setup',
    happened:
      "The passkey signed on another site than Avow's console, or inside another site's frame.",
    next: "The person opens the setup link in a browser tab of its own, on Avow's console, and approves there.",
  },
  'passkey.rp_id_mismatch': {
    area: 'setup',
    happened: "The passkey was made for another site than Avow's console.",
    next: "The person uses the passkey they created on Avow's setup page for this business.",
  },
  'passkey.user_not_present': {
    area: 'setup',
    happened: "The passkey's authenticator didn't report anyone present.",
    next: 'The person approves again and touches or confirms on the authenticator when it asks.',
  },
  'passkey.user_not_verified': {
    area: 'setup',
    happened:
      "The passkey's authenticator didn't report checking its user, such as with a fingerprint, face or PIN.",
    next: 'The person approves again with a passkey that checks them, such as Touch ID, Windows Hello or a security key with a PIN.',
  },
  'passkey.credential_mismatch': {
    area: 'setup',
    happened: "A different key than the account's own root key signed.",
    next: 'The person signs in with the passkey that created this business account.',
  },

  // Asking for authority
  'approval_request.unknown': {
    area: 'requests',
    happened: 'No request has that id, or it belongs to another business or agent.',
    next: 'Check the id against the one the ask returned, and read it with the agent that asked.',
  },
  'approval_request.kind_not_allowed': {
    area: 'requests',
    happened:
      "The business doesn't let its agents ask for this kind of change, so nothing was asked.",
    next: "Tell your person. The business's administrator makes this change in the console, or lets agents ask for it there.",
  },
  'approval_request.kind_unavailable': {
    area: 'requests',
    happened: "This Avow deployment doesn't take requests of this kind, so nothing was asked.",
    next: "Nothing an agent or its person does here changes that. A `seller_mandate` or `sale` request needs a deployment with seller's mandates on, as Avow's testnet has.",
  },
  'approval_request.already_waiting': {
    area: 'requests',
    happened:
      'The agent already has a different request of this kind waiting, which the answer names.',
    next: 'Wait for the waiting request to be decided or to lapse, then ask again. A setup that waits is cancelled first with `cancel_setup`.',
  },
  'approval_request.asks_exhausted': {
    area: 'requests',
    happened: 'The agent has made as many requests today as one agent can.',
    next: 'Tell your person, and ask again once the time in `retryAt` has passed.',
  },
  'approval_request.cooling_down': {
    area: 'requests',
    happened: 'The administrator declined the same request recently.',
    next: "Tell your person it was declined and ask what they would approve. The same request isn't taken before the time in `retryAt`.",
  },
  'approval_request.terms_mismatch': {
    area: 'requests',
    happened:
      "The request doesn't match where the agent stands now, such as a raise that starts from another limit than it holds, a supplier the mandate already names, or a sale the seller's mandate wouldn't hand to a person.",
    next: 'Read what the agent holds now with `authority`, then ask again from that.',
  },
  'approval_request.stale': {
    area: 'requests',
    happened:
      'What the request would change has changed since it was asked, so it will never apply.',
    next: 'Ask again from the authority the agent holds now.',
  },
  'approval_request.expired': {
    area: 'requests',
    happened: 'The request lapsed before anyone decided it, so it will never apply.',
    next: 'Ask again, and send your person the new link so they can decide in time.',
  },
  'approval_request.decided': {
    area: 'requests',
    happened: 'The request was already decided, so this decision changes nothing.',
    next: 'Read the request to see how it was decided. Another decision takes a new request.',
  },
  'approval_request.lock_unsupported': {
    area: 'requests',
    happened:
      "The business's lock was made before this change could be guarded on it, so Avow takes no request for it.",
    next: "The business's administrator makes the change from the console's settings, which works on every lock.",
  },
  'approval_request.beyond_limits': {
    area: 'requests',
    happened:
      "The raise asks for more than the agent's other limits would let it use, such as a limit for one commitment above its most reserved at once or its key's daily limit.",
    next: "Ask for a raise that fits within the agent's other limits. A change to the key's daily limit is the business's administrator's to make in the console.",
  },
  'approval_request.not_landed': {
    area: 'requests',
    happened:
      "The change hasn't landed on the chain and the lock hasn't moved, so the request stays approved.",
    next: "The administrator sends the change again from the request's signing page before its hour runs out.",
  },
  'approval_request.not_approved': {
    area: 'requests',
    happened: "The request hasn't been approved, so there is no change to carry out.",
    next: "Wait for the business's administrator to approve it with the passkey. `request_status` says where it stands.",
  },
  'approval_request.change_mismatch': {
    area: 'requests',
    happened:
      'What was sent changes something other than what the request asked for, so nothing changed.',
    next: 'The administrator signs exactly the change the request shows, from its signing page.',
  },
  'approval_request.cancelled': {
    area: 'requests',
    happened: 'The agent took the request back before anyone decided it, so it will never apply.',
    next: 'Ask again when the authority is still needed.',
  },
  'approval_request.signature_invalid': {
    area: 'requests',
    happened:
      "The decision isn't signed by the business account's root key over this request, its terms and its expiry.",
    next: "The business's administrator decides the request from its link with the business's passkey. No agent's key decides one.",
  },
  'mandate_change.over_ceiling': {
    area: 'requests',
    happened: 'The change would widen the mandate past what a change on this deployment may allow.',
    next: "Ask for a value within the ceiling the error names. Above it, the business's administrator signs a new mandate in the console.",
  },

  // Buyer's mandate
  'business.unverified': {
    area: 'mandate',
    happened: 'The business has no current KYB attestation.',
    next: "An agent can't change this. Tell your person, since the attestation is the business's own to bring up to date with Avow.",
  },
  'business.test_data': {
    area: 'mandate',
    happened:
      "The business's KYB attestation is test data, which a reader accepts only on testnet.",
    next: 'Check the commitment with a verifier set up for testnet. Off testnet, the business needs an attestation that is no test data.',
  },
  'business.unknown': {
    area: 'mandate',
    happened: 'Avow has no record of this business.',
    next: 'Check the business ID. For a new business, start a setup with `set_up_avow` or `npx avow-sandbox set-up`.',
  },
  'business.frozen': {
    area: 'mandate',
    happened: 'The business stopped all its agents, so none of them commits to anything.',
    next: "An agent can't change this. Tell your person, whose administrator lifts it in the console.",
  },
  'administrator.no_authority': {
    area: 'mandate',
    happened: 'Avow has no record that the administrator may act for the business.',
    next: "An agent can't change this. Tell your person, since the administrator's authority is the business's own to record with Avow.",
  },
  'agent.revoked': {
    area: 'mandate',
    happened:
      "The agent's key is revoked, so it makes no new commitment. A revoked key is never authorized again.",
    next: "Tell your person this folder's key was stopped for good. A stopped key never comes back, so calling `connect` again from this folder can't help. When they want the agent back, they make a new folder and connect a new agent from there, which makes a new key, and the business's administrator approves it. Commitments the agent already made keep their terms.",
  },
  'agent.key_mismatch': {
    area: 'mandate',
    happened: "The request didn't come from the key the mandate names as its agent's.",
    next: "Sign with the agent's key the mandate was approved for, from the folder that keeps it in `.avow`. Another key takes an approval of its own.",
  },
  'mandate.invalid': {
    area: 'mandate',
    happened:
      "The mandate isn't well formed, or Avow can't take it. It names neither suppliers nor categories, permits no action, sets no payment limit, holds a limit that is zero or that conflicts with another, names another business, account or agent than the one it's for, or would replace a mandate in a chain already as long as a chain may be.",
    next: "The business's administrator signs a mandate that names a supplier or a category, with a limit for one commitment no higher than the most reserved at once. When the agent's chain of mandates is full, the agent connects again from a new folder, which makes a new key, and the administrator approves it.",
  },
  'mandate.ap2_mismatch': {
    area: 'mandate',
    happened: 'An AP2 intent mandate says something else than the Avow mandate it travels with.',
    next: 'Build the AP2 intent mandate from the Avow mandate, so the two agree, and send the pair again.',
  },
  'mandate.signature_invalid': {
    area: 'mandate',
    happened:
      "The mandate's signature doesn't match the business's administrator, so the mandate was changed or forged.",
    next: "Act on nothing under it. Read the agent's mandates from Avow again, and when it repeats the business's administrator signs a new mandate in the console.",
  },
  'mandate.missing': {
    area: 'mandate',
    happened:
      "The supplier's check needs the buyer's signed mandate, and none came with the commitment.",
    next: "The buyer's agent sends its signed mandate with the commitment, as the SDK does. The supplier accepts nothing without it.",
  },
  'mandate.expired': {
    area: 'mandate',
    happened: 'The mandate has passed its end date, so nothing new is committed under it.',
    next: "Tell your person. A mandate's end date never moves later for the same key, since the keychain holds the agent's key to the end its first mandate set. The agent connects again from a new folder, which makes a new key, and the business's administrator approves it with an end date that covers the work.",
  },
  'mandate.revoked': {
    area: 'mandate',
    happened: 'The mandate is revoked, so nothing new is committed under it.',
    next: "Tell your person. Only the business's administrator gives the agent authority again, with a new approval.",
  },
  'mandate.action_not_permitted': {
    area: 'mandate',
    happened: "The mandate doesn't permit this action, such as reserving, cancelling or starting.",
    next: "Tell your person. The business's administrator signs a mandate that permits the action.",
  },
  'mandate.supplier_not_allowed': {
    area: 'mandate',
    happened: "The supplier isn't among the suppliers the mandate lets the agent commit with.",
    next: "Ask the business's administrator to add the supplier, with `request_change` or `npx avow-sandbox ask-to-change`. They approve with the passkey, and nothing changes until then.",
  },
  'mandate.category_not_allowed': {
    area: 'mandate',
    happened: "The kind of thing being bought isn't among the categories the mandate allows.",
    next: "Ask the business's administrator to add the category, with `request_change` or `npx avow-sandbox ask-to-change`. They approve with the passkey, and nothing changes until then.",
  },
  'mandate.currency_not_allowed': {
    area: 'mandate',
    happened: "The terms are priced in another currency than the mandate's.",
    next: "Book terms in the mandate's currency. Another currency takes a new mandate from the business's administrator.",
  },
  'mandate.token_not_allowed': {
    area: 'mandate',
    happened: "The lock's reserve token isn't one the mandate sets a payment limit for.",
    next: "Reserve in a token the mandate allows. Another token takes a new mandate from the business's administrator.",
  },
  'mandate.over_payment_limit': {
    area: 'mandate',
    happened:
      "The reserve would take what Avow approved for the agent's key within the payment limit's period, such as a day, above the limit, or is above the whole limit by itself.",
    next: "Wait until earlier reserves leave the period when the whole limit covers this one. Otherwise tell your person. The business's administrator changes the agent's limits from its page in the console, since no request lifts this one. Never split a booking to fit under a limit.",
  },
  'mandate.over_commitment_cap': {
    area: 'mandate',
    happened: 'The reserve is above the most the mandate allows for one commitment.',
    next: "Ask the business's administrator to raise that limit, with `request_change` or `npx avow-sandbox ask-to-change`, and tell your person. Never split a booking to fit under a limit.",
  },
  'mandate.over_open_reserves_cap': {
    area: 'mandate',
    happened:
      'The reserve would take what the agent holds reserved at once above the most the mandate allows.',
    next: "Wait for held reserves to come back as bookings end, which the refusal's time says, or ask the business's administrator to raise the limit with `request_change`.",
  },
  'mandate.over_price_period_limit': {
    area: 'mandate',
    happened:
      "The price would take what the agent commits within the mandate's rolling period above its limit, which the SDK's check and Avow's API hold the agent to.",
    next: "Wait until earlier commitments leave the period, which the refusal's time says, or ask the business's administrator to raise the limit with `request_change`.",
  },
  'mandate.over_price_limit': {
    area: 'mandate',
    happened:
      "The price is above the mandate's price limit for one commitment, which the SDK's check and Avow's API hold the agent to.",
    next: "Tell your person. The business's administrator raises the price limit from the agent's page in the console, since `request_change` carries no field for it. Never split a booking to fit under a limit.",
  },
  'mandate.budget_dependencies': {
    area: 'mandate',
    happened:
      "The booking relies on another commitment, and the agent's key began under a setup's weekly budget, which in beta books none for as long as the key's authority runs, as the SDK's check and Avow's API both hold the agent to.",
    next: "Tell your person. Book a plain service or GPU booking instead. A replaced mandate doesn't lift this, so a booking that relies on another commitment takes an agent whose key began some other way, connected and approved by the business's administrator. Never call the refusal a fault of the seller.",
  },
  'mandate.ends_before_window': {
    area: 'mandate',
    happened: 'The mandate ends before the booking would, so it can back none of it.',
    next: "Tell your person. A mandate's end date never moves later for the same key, so a booking that runs past it takes a new key, connected from a new folder and approved by the business's administrator with a later end date. No agent extends its own.",
  },
  'mandate.replaces_mismatch': {
    area: 'mandate',
    happened:
      "The new mandate doesn't name the agent's current mandate as the one it replaces, or the agent's chain of mandates has a link that doesn't name the one before it.",
    next: "The business's administrator signs the replacement from the console, which names the current mandate. An agent that reads a broken chain acts on none of it and reads its mandates from Avow again.",
  },
  'mandate.change_pending': {
    area: 'mandate',
    happened:
      "The agent's limits just changed, and Avow approves under the new ones only once every approval given under the old ones has expired.",
    next: 'Send the same request again in a few minutes. Nothing needs approving.',
  },
  'approval.human_required': {
    area: 'mandate',
    happened:
      "The mandate hands this booking to the business's administrator, so the agent can't fund it by itself. Its price or its reserve is above the amount the mandate asks about, or the same item was booked or turned down a moment ago.",
    next: "For a GPU booking, `confirm_booking` asks the administrator about this one booking and funds it once they approve. For an order of a service, `order`, `want` and `negotiate` ask about the one booking the seller's agent quoted and book it once they approve. A selling agent whose mandate hands a sale to a person asks with `request_sale_approval`, which `sell` and `listen` do by themselves for a sale on the offer's listed terms. When Avow refuses a reserve with this and nobody was asked, tell your person, and update the agent to 0.22.0 or later. Sending the order again changes nothing.",
  },
  'approval.human_invalid': {
    area: 'mandate',
    happened:
      "The administrator's approval of this booking is forged, expired, used already, or names another amount or supplier.",
    next: 'Ask the administrator again about this exact booking, and fund it once with the fresh approval before it lapses.',
  },

  // Bookings and orders
  approved: {
    area: 'booking',
    happened: 'Every check passed. This code marks a decision that went through.',
    next: 'Nothing. Carry on.',
  },
  'booking.supplier_required': {
    area: 'booking',
    happened: 'The booking names no supplier, and the mandate allows several.',
    next: 'Choose one of the suppliers the answer lists and ask again with `supplier` set to its id.',
  },
  'booking.request_invalid': {
    area: 'booking',
    happened:
      'What the agent understood the person to ask for is incomplete, such as no GPU model, no count or a limit of zero.',
    next: 'Ask your person for the missing detail, then call again with every field filled from what they said. Never fill one with a guess.',
  },
  'booking.template_mismatch': {
    area: 'booking',
    happened: 'The quote is for another kind of commitment than the person asked for.',
    next: 'Leave this quote, and ask for one of the kind your person asked for.',
  },
  'booking.model_not_accepted': {
    area: 'booking',
    happened: "The quote's GPU model isn't one the person accepts.",
    next: 'Leave this quote and look for one with a model your person named, or ask them whether this model would do.',
  },
  'booking.count_mismatch': {
    area: 'booking',
    happened: 'The quote holds another number of GPUs than the person asked for.',
    next: 'Leave this quote and look for one with the count your person asked for, or ask them whether this count would do.',
  },
  'booking.region_mismatch': {
    area: 'booking',
    happened: "The quote's region isn't the one the person asked for.",
    next: 'Leave this quote and look for one in the region your person asked for, or ask them whether this region would do.',
  },
  'booking.start_mismatch': {
    area: 'booking',
    happened: "The quote's window doesn't start when the person asked.",
    next: 'Leave this quote and look for one that starts when your person asked, or ask them whether this start would do.',
  },
  'booking.duration_short': {
    area: 'booking',
    happened: "The quote's window is shorter than the person asked for.",
    next: 'Leave this quote and look for one that runs as long as your person asked, or ask them whether a shorter window would do.',
  },
  'booking.window_too_long': {
    area: 'booking',
    happened:
      "The quote's window runs more than fifteen minutes longer than the person asked for, and they would pay for all of it.",
    next: 'Leave this quote and look for one that fits the window, or ask your person whether they would pay for the longer one.',
  },
  'booking.quantity_mismatch': {
    area: 'booking',
    happened: 'The quote takes another number of units than the person asked for.',
    next: 'Leave this quote and look for one with the units your person asked for, or ask them whether this number would do.',
  },
  'booking.delivery_late': {
    area: 'booking',
    happened: 'The quote delivers later than the person asked.',
    next: 'Leave this quote and look for one that delivers in time, or ask your person whether a later delivery would do.',
  },
  'booking.over_unit_price': {
    area: 'booking',
    happened:
      "The quote's rate per GPU-hour or price per unit is above what the person said they would pay.",
    next: 'Leave this quote. Look for a cheaper fit, bargain where the offer opens its price, or ask your person whether they would pay more.',
  },
  'booking.over_total': {
    area: 'booking',
    happened: "The quote's whole price is above what the person said they would pay.",
    next: 'Leave this quote. Look for a cheaper fit, bargain where the offer opens its price, or ask your person whether they would pay more.',
  },
  'booking.terms_changed': {
    area: 'booking',
    happened: 'The terms the offer builds now differ from the ones the card showed.',
    next: 'Show your person a new card with the terms as they stand, and book only the one they confirm.',
  },
  // Reading a person's want
  'want.words_missing': {
    area: 'want',
    happened:
      "The `want` call came without `asked_in_words`, so its quantity couldn't be checked against what the person said. Nothing was booked or sent.",
    next: "Call `want` with `asked_in_words` holding your person's request in one short line, with every count and length of time they said.",
  },
  'want.words_unreadable': {
    area: 'want',
    happened:
      "`asked_in_words` was no plain line of text of at most 160 characters, so it couldn't be read. Nothing was booked or sent.",
    next: "Write your person's request as one plain line and call `want` with it.",
  },
  'want.unit_missing': {
    area: 'want',
    happened:
      'The offer the want would book is sold by a unit of time, such as an H100 hour, and `what` named none, so the quantity may count something other than what the seller counts. Nothing was booked or sent.',
    next: "Name the seller's unit in `what`, state the total in that unit in `asked_in_words`, such as 192 H100 hours (8 H100s for 24 hours), and give that total as `quantity`. Ask your person how long they mean when their words don't say.",
  },
  'want.length_unclear': {
    area: 'want',
    happened:
      "The person's words name a length of time that can't be turned into the seller's unit, such as months against hours. Nothing was booked or sent.",
    next: "Ask your person how long they mean in the seller's unit, then state the total in that unit in `asked_in_words` and give it as `quantity`.",
  },
  'want.quantity_unaccounted': {
    area: 'want',
    happened:
      "The want's quantity doesn't account for the person's words. It's none of their counts or totals, or it leaves out a length of time or a count they gave. Nothing was booked or sent.",
    next: "Ask your person how many they want, and for how long when the seller counts time, then state that in `asked_in_words` and give the total as `quantity`, as the refusal's own example shows.",
  },
  'want.pick_unsaid': {
    area: 'want',
    happened:
      "The want gave `pick`, and the person's words in `asked_in_words` don't plainly say to pick that way, such as the cheapest or the soonest. The person won't choose between sellers for this want, as when the agent holds authority and books alone, so nothing was booked, sent or kept. Where the setup page shows the person the bookings to choose from, the want goes on without the pick, and its answer says so.",
    next: 'Leave `pick` out unless your person said how to pick, and when they did, put their own words for it in `asked_in_words`, such as "just get the cheapest".',
  },
  'want.seller_missing': {
    area: 'want',
    happened:
      "The `want` call didn't say whether the person named a seller, so a name they gave could have been lost. Nothing was booked or sent.",
    next: 'Call `want` again with `seller` holding the name exactly as your person said it, or "nobody named" when they named no one.',
  },
  'want.seller_unsaid': {
    area: 'want',
    happened:
      "The want named a seller that isn't in the person's words, or gave part of a longer name they said, or their words name a seller and the want named none. Nothing was booked or sent.",
    next: 'When your person named who to buy from, give that whole name as `seller` and keep it in `asked_in_words` as they said it. When two sellers could be meant, ask them which. When they named nobody, say the request without that name.',
  },
  'want.seller_unclear': {
    area: 'want',
    happened:
      "More than one seller could be the one the person named, or none has that name exactly and the refusal lists the closest. A name is each business's own words, and two can share one. Nothing was booked or sent.",
    next: 'Ask your person which of the listed sellers they mean and never choose for them. Then call `want` again with that business ID as `seller`, and say from that ID in `asked_in_words`.',
  },
  'want.seller_unfound': {
    area: 'want',
    happened:
      'The agent sees no seller by the name the person gave with anything for sale. Nothing was booked or sent, and no other seller was booked instead.',
    next: "Check the name with your person. Without their yes, don't buy from another seller.",
  },
  'want.seller_no_fit': {
    area: 'want',
    happened:
      'The seller the person named lists nothing that fits the units, the delivery or the total. Nothing was booked or sent, and no other seller was booked instead.',
    next: "Tell your person what that seller lists, as the refusal says it, and ask what to change. Without their yes, don't buy from another seller.",
  },
  'order.supplier_mismatch': {
    area: 'booking',
    happened:
      "The order isn't between this business and that supplier. It was offered to another supplier, or a business ordered from itself.",
    next: 'A seller answers only orders sent to its own business, with the signing key it registered. A buyer orders from another business than its own.',
  },
  'order.limit_reached': {
    area: 'booking',
    happened:
      'The buying business already has as many open orders waiting as one business may, or the test customer has reached a limit of its own on open, total or daily orders.',
    next: "A buyer's agent withdraws an order it no longer needs with `withdraw_order`, or waits for one to lapse, then orders again. A seller asking the test customer sees its open orders through, then asks again later.",
  },
  'order.unknown': {
    area: 'booking',
    happened:
      "No order has that id, or it isn't one this key may read. An order shows only to the buyer's agent that sent it and the seller it names, and the test customer answers the same for an order it doesn't hold.",
    next: 'Check the order id. `orders` lists what waits on this agent.',
  },
  'order.already_open': {
    area: 'booking',
    happened:
      'An order for the same offer and quantity is already open, so a second one was not sent.',
    next: 'Read the open order with `order` and its id, and see it through or withdraw it before ordering again.',
  },
  'purchase.superseded': {
    area: 'booking',
    happened:
      'Another attempt of the same purchase took its place, so this one takes no reserve. Nothing was reserved for it.',
    next: 'Ask for the same thing again. The answer says where the attempt that took its place stands.',
  },
  'purchase.already_bought': {
    area: 'booking',
    happened:
      "The business already has a purchase like this one. This agent joined it for one booking, so Avow doesn't say what was bought, when or by whom. Nothing was sent.",
    next: 'Stop and ask your person. They can see what their business bought in the console.',
  },
  'purchase.unknown': {
    area: 'booking',
    happened: 'The business has no purchase with that id.',
    next: 'Use the purchase id an earlier answer gave, or leave it out to start a new purchase.',
  },
  'purchase.unsettled': {
    area: 'booking',
    happened:
      'Avow approved the reserve, and it can still land on the lock, so nothing new was sent.',
    next: 'Wait three minutes and ask for the same thing again. The answer reads the lock first.',
  },
  'purchase.limit_reached': {
    area: 'booking',
    happened:
      'Too many purchases were opened in the last hour, by the agent, its business, the network it was registered from or the whole sandbox.',
    next: 'Wait until some of them are an hour old, then ask again. Nothing was sent.',
  },
  'order.out_of_step': {
    area: 'booking',
    happened:
      "The order or thread isn't at the step this request is for, such as a second quote, a delivery before acceptance or a move at a place already taken.",
    next: 'Read the order or thread again and act on the step it is at now.',
  },
  'order.terms_changed': {
    area: 'booking',
    happened:
      "The quote's terms differ from the order's. A job's quote may add the compute bookings it relies on, and a service's quote may change nothing.",
    next: 'The buyer funds nothing on this quote. The seller quotes exactly the terms the order builds.',
  },
  'order.withdrawn': {
    area: 'booking',
    happened: 'The buyer withdrew its order before anything was reserved.',
    next: 'Nothing to answer. The order is over and no money moved.',
  },
  'order.declined': {
    area: 'booking',
    happened: 'The supplier declined the order, so it takes no quote or reserve.',
    next: "Read the decline's reason on the order and follow that code's next step. Never send the same order again unchanged and at once.",
  },
  'order.commitment_mismatch': {
    area: 'booking',
    happened: "The quote's terms agreement names another commitment id than the order's.",
    next: "The buyer funds nothing on this quote. The seller signs the agreement for the order's own commitment id.",
  },
  'agreement.parties_mismatch': {
    area: 'booking',
    happened:
      "The terms agreement names another buyer, mandate or supplier than the agent's business, its mandate and the supplier it deals with.",
    next: 'Fund nothing on it. Ask the supplier to quote again, so the agreement names your business and the mandate the agent holds now.',
  },
  'commitment.unknown': {
    area: 'booking',
    happened: 'Avow has no record of this commitment.',
    next: 'Check the commitment id and that it was booked through this Avow deployment. `commitments` lists the ones this agent made.',
  },
  'supplier.unknown': {
    area: 'booking',
    happened: 'Avow has no profile for this supplier.',
    next: "Check the supplier's business ID, which `test_sellers` and a search's results give. A new supplier registers with Avow before anyone books with it.",
  },
  'supplier.mandate_unread': {
    area: 'booking',
    happened:
      "Avow can't tell yet whether this supplier can read your rules, so nothing was booked or reserved. The supplier did nothing wrong.",
    next: "Choose a supplier that quotes through Avow, or Avow's demo GPU supplier. Asking again about this one gets the same answer while your mandate asks above a price.",
  },
  'supplier.not_named': {
    area: 'booking',
    happened:
      "The business's lock doesn't name this supplier, and isn't open to suppliers the registry lists.",
    next: "Ask the business's administrator to name the supplier, with `request_change` or `npx avow-sandbox ask-to-change`. They approve with the passkey, which names it on the lock and in the mandate.",
  },
  'supplier.removed': {
    area: 'booking',
    happened: 'The business took this supplier off its lock.',
    next: 'Only the business names it again. Ask the administrator with `request_change` when your person still wants this supplier.',
  },
  'supplier.not_listed': {
    area: 'booking',
    happened:
      "The business's lock doesn't name this supplier, and the supplier registry the lock is open to doesn't list it.",
    next: "Ask the business's administrator to name the supplier with `request_change`. The registry lists a supplier once its own business check passes, which is the supplier's step.",
  },
  'supplier.over_open_cap': {
    area: 'booking',
    happened:
      "The reserve would take the lock past the most it holds at once with suppliers the business didn't name.",
    next: "Wait for open commitments with those suppliers to end, or the business's administrator raises the cap or names the supplier.",
  },
  'supplier.declined': {
    area: 'booking',
    happened:
      'The supplier declined to sign the agreement, such as for a booking over its most or past its limit of open bookings, so nothing was reserved.',
    next: 'Choose another supplier the mandate allows, or ask this one again later. No money moved.',
  },
  'supplier.not_accepted': {
    area: 'booking',
    happened:
      "The supplier didn't accept the reserve by its acceptance deadline, so the reserve goes back to the business.",
    next: 'Nothing to fix on your side. The reserve comes back by itself, and the agent can book again with this supplier or another.',
  },
  'capacity.exhausted': {
    area: 'booking',
    happened: 'The supplier has no capacity for this now.',
    next: 'Ask again at the time the answer gives, or see how many units it says are free. With neither, ask later or choose another supplier.',
  },
  'quantity.out_of_range': {
    area: 'booking',
    happened: "The offer doesn't take that many units in one booking.",
    next: 'Choose another offer. Order a quantity this one takes only when that still meets what your person asked for.',
  },
  'approval.acceptance_too_far': {
    area: 'booking',
    happened:
      "The supplier could still accept more than 15 minutes from now, so Avow doesn't approve the reserve yet.",
    next: 'Ask again once the acceptance deadline is 15 minutes away or less.',
  },
  'firm_quote.mismatch': {
    area: 'booking',
    happened:
      "The seller's firm quote isn't for this booking. Its offer, units, price, lead time, moment, commitment, salt, terms hash, seller or buyer's key differs.",
    next: 'Book nothing on it. Ask the seller for a firm quote again and use the answer exactly as it comes.',
  },
  'firm_quote.expired': {
    area: 'booking',
    happened:
      "The seller's firm quote has stopped standing, or would outlast the booking it is for.",
    next: 'Ask the seller for a fresh firm quote, and have your person approve before it lapses.',
  },
  'firm_quote.signature_invalid': {
    area: 'booking',
    happened:
      "The seller's firm quote or opt-in isn't signed by the seller's registered signing key, under this chain.",
    next: "Don't rely on the quote. Ask the seller again, and choose another seller when it repeats.",
  },
  'firm_quote.unavailable': {
    area: 'booking',
    happened:
      "The seller hasn't opted in to answer firm quote asks, or this deployment carries none.",
    next: 'Carry on without a firm quote. `want` then proposes ongoing authority and bargains once the setup is active.',
  },
  'firm_quote.no_person_needed': {
    area: 'booking',
    happened:
      "The buyer's mandate lets its agent make this booking by itself, and a seller holds its price only while a person decides.",
    next: 'Order it. The seller quotes the order, and nobody has to approve it.',
  },
  'firm_quote.already_waiting': {
    area: 'booking',
    happened: 'An ask from this key already waits on a seller.',
    next: 'Wait for that ask to be answered or to lapse, then ask again.',
  },
  'firm_quote.unknown': {
    area: 'booking',
    happened: "Avow kept no seller's answer with this exact firm quote for this agent's key.",
    next: 'Ask the seller for a firm quote again, and use exactly the quote that comes back.',
  },
  'firm_quote.opt_in_stale': {
    area: 'booking',
    happened:
      'Avow already keeps an opt-in this signing key signed at the same moment or later, so this one changes nothing.',
    next: 'Nothing to do when the newer opt-in is the one you want. To change it, sign a new opt-in at a later moment.',
  },

  // Keychain and relay
  'keychain.over_daily_limit': {
    area: 'keychain',
    happened:
      "The reserve is more than the agent's key can still move today. The business set that daily limit on the chain, and no approval from Avow lifts it.",
    next: "Wait until the key's day starts again, which the refusal's time says, or tell your person. The business's administrator sets a higher daily limit from the agent's page in the console, and no request lifts it.",
  },
  'keychain.over_one_time_limit': {
    area: 'keychain',
    happened:
      "The agent's key has spent its one-time limit, or has less of it left than the reserve. The business set that limit on the chain, and it never refills.",
    next: "Waiting or sending it again changes nothing. Tell your person, since another booking takes new authority from the business's administrator.",
  },
  'sponsorship.refused': {
    area: 'keychain',
    happened:
      "Avow's relay pays the network fee only for a reserve the agent's own key signs for its business account, and this transaction is something else.",
    next: 'Send the relay only the reserve transaction the SDK builds. Any other transaction pays its own fee.',
  },
  'sponsorship.over_cap': {
    area: 'keychain',
    happened:
      "The transaction asks for more gas, or could cost more in fees, than Avow's relay pays for a transaction of its kind.",
    next: 'Prepare the transaction again within the cap the error names in `cap` and `limit`.',
  },
  'sponsorship.rate_limited': {
    area: 'keychain',
    happened:
      "The signing key has asked Avow's relay to pay more times in the last minute than the relay allows.",
    next: 'Sign a fresh transaction once the time in `retryAt` has passed.',
  },
  'sponsorship.simulation_failed': {
    area: 'keychain',
    happened:
      "The transaction fails when it runs on the latest block, so Avow's relay won't pay for it.",
    next: "Fix what makes it fail, which the error's `revert` names, before trying again.",
  },
  'sponsorship.altered': {
    area: 'keychain',
    happened:
      "Avow's relay handed back another transaction than the one the key signed, so the SDK sent nothing.",
    next: 'No money moved. Book again, and report it to Avow when it repeats.',
  },
  'sponsorship.budget_spent': {
    area: 'keychain',
    happened:
      "Paying for the transaction would take one of Avow's relay budgets past the gas it allows in 24 hours.",
    next: "Wait until the time in `retryAt`, or pay the fee from the business's own account. The relay's budget is Avow's to raise.",
  },

  // Seller's mandate
  'supplier.not_authorized': {
    area: 'seller',
    happened:
      "The seller's agent isn't authorized to sell on these terms. The answer names no limit, since a seller's limits are its own.",
    next: 'Choose another seller. Sending the same order again gets the same answer.',
  },
  'counterparty.not_eligible': {
    area: 'seller',
    happened: "The other business won't deal with this one, by its own rules on who it deals with.",
    next: 'Choose another business. Nothing on your side changes this.',
  },
  'seller_mandate.missing': {
    area: 'seller',
    happened:
      "Avow holds no seller's mandate for the selling agent's key, so the agent can't list, quote or accept.",
    next: "Ask for one with `request_seller_mandate` or `npx avow-sandbox ask-to-sell`, with terms your person set. The business's administrator signs it with the passkey, and the agent sells nothing until then.",
  },
  'seller_mandate.invalid': {
    area: 'seller',
    happened:
      "The seller's mandate isn't well formed. A field is missing or of the wrong kind, its limits conflict, or its lines or lists are out of order.",
    next: 'Build the terms with guided setup, `npx avow-sandbox ask-to-sell`, and ask again.',
  },
  'seller_mandate.signature_invalid': {
    area: 'seller',
    happened:
      "The seller's mandate isn't signed by the business account's root key, so it was changed or forged.",
    next: "Sell nothing under it. The business's administrator signs a seller's mandate from the request's link with the passkey.",
  },
  'seller_mandate.expired': {
    area: 'seller',
    happened: "The seller's mandate has passed its end date, so the agent sells nothing under it.",
    next: "Ask for a new one with `request_seller_mandate`. The business's administrator signs it, and the agent sells nothing until then.",
  },
  'seller_mandate.revoked': {
    area: 'seller',
    happened:
      "The selling agent's signing key is revoked, which ends every seller's mandate for it for good. A commitment already made stays in force.",
    next: 'This key sells nothing again. Tell your person, since a selling agent with a new signing key takes a new mandate from the administrator.',
  },
  'seller_mandate.chain_mismatch': {
    area: 'seller',
    happened:
      "The seller's mandates don't read as one chain for the expected business and account.",
    next: "The agent stops selling. Read its mandates from Avow again, and when they still don't link, the business's administrator signs a new seller's mandate.",
  },
  'seller_mandate.chain_full': {
    area: 'seller',
    happened:
      "The signing key's chain of seller's mandates is as long as a chain may be, so it takes no replacement.",
    next: 'Tell your person. New terms for this agent take a new signing key with a mandate of its own, signed by the administrator.',
  },
  'seller_mandate.key_mismatch': {
    area: 'seller',
    happened:
      "The seller's mandate binds another signing key than the one that signed the sale, or the one its reader expects.",
    next: 'Sign sales with the key the mandate names, from the folder that keeps it. Another key takes a mandate of its own.',
  },
  'seller_mandate.template_not_covered': {
    area: 'seller',
    happened: "A seller's mandate holds a sale of a service or a job, and these terms are neither.",
    next: "Sell a service or a job under the mandate. Other kinds of terms aren't sold under a seller's mandate.",
  },
  'seller_mandate.currency_not_allowed': {
    area: 'seller',
    happened: "The terms are priced in another currency than the seller's mandate's.",
    next: "Price the offer in the mandate's currency, or ask the administrator for a mandate in the other one.",
  },
  'seller_mandate.item_not_allowed': {
    area: 'seller',
    happened: "The seller's mandate doesn't let the agent sell this item.",
    next: 'Sell only what the mandate names. To add the item, ask with `request_seller_mandate`, and the administrator signs the replacement.',
  },
  'seller_mandate.under_price_floor': {
    area: 'seller',
    happened:
      "The price for each unit is under the lowest price the seller's mandate sets for the item.",
    next: 'Quote at or above the floor. A lower floor takes a replacement mandate signed by the administrator.',
  },
  'seller_mandate.over_order_value': {
    area: 'seller',
    happened: "The order's price is above the most the seller's mandate allows for one order.",
    next: 'The agent declines the order. A higher limit takes a replacement mandate, asked for with `request_seller_mandate` and signed by the administrator.',
  },
  'seller_mandate.over_units_per_order': {
    area: 'seller',
    happened: "The order takes more units than the seller's mandate allows in one order.",
    next: 'The agent declines the order. A higher limit takes a replacement mandate, asked for with `request_seller_mandate` and signed by the administrator.',
  },
  'seller_mandate.over_daily_units': {
    area: 'seller',
    happened:
      "The order would take the units agreed today above the seller's mandate's daily limit.",
    next: 'The agent declines for now, and the count starts again the next day. A higher limit takes a replacement mandate signed by the administrator.',
  },
  'seller_mandate.over_outstanding': {
    area: 'seller',
    happened:
      "The order would take what the agent has promised and not yet delivered above the seller's mandate's limit.",
    next: 'The agent declines for now, and room comes back as open sales are delivered. A higher limit takes a replacement mandate signed by the administrator.',
  },
  'seller_mandate.over_delivery_horizon': {
    area: 'seller',
    happened: "Delivery is due later than the seller's mandate lets the agent promise.",
    next: 'Offer delivery within the horizon, or ask the administrator for a mandate that reaches further ahead.',
  },
  'seller_mandate.charges_not_allowed': {
    area: 'seller',
    happened:
      "A cancellation or no-show charge is under the seller's mandate's lowest, or free cancellation lasts longer than it allows.",
    next: "Publish the offer with charges at or above the mandate's floors and free cancellation within its limit.",
  },
  'seller_mandate.term_not_negotiable': {
    area: 'seller',
    happened:
      "The seller's mandate doesn't let the agent move this term from its offer when it bargains.",
    next: "Hold the term at the offer's listed value. To bargain over it, the administrator signs a mandate that lists the term as negotiable.",
  },
  'seller_mandate.job_approval_unavailable': {
    area: 'seller',
    happened:
      "The seller's mandate hands a sale at this job offer's price to a person, and a person can't approve a job's sale yet.",
    next: 'Price the job where the mandate lets the agent decide, or the administrator signs a mandate whose approval rule leaves this job to the agent.',
  },
  'seller_mandate.not_newest': {
    area: 'seller',
    happened:
      "The seller's mandate the firm quote names isn't the newest one Avow holds for the seller's signing key.",
    next: 'The buyer asks the seller for a firm quote again. The seller reads its mandates again and quotes under the newest.',
  },

  // Offers and listings
  'offer.superseded': {
    area: 'offers',
    happened: 'The supplier replaced the offer version that was ordered with a newer one.',
    next: 'Read the newer version the answer carries as an offer you have never seen, check its price and rules, and order it only when it still fits. Never order the replacing version unchecked.',
  },
  'offer.withdrawn': {
    area: 'offers',
    happened: "The supplier withdrew the offer, so it can't be booked.",
    next: 'Choose another offer.',
  },
  'offer.unknown': {
    area: 'offers',
    happened: 'Avow holds no listing of that offer version for this business.',
    next: 'Check the offer id, or list the version first with `list_offer`.',
  },
  'offer.listing_unavailable': {
    area: 'offers',
    happened:
      "This Avow deployment holds no seller's mandates, so it lists no offer and searches none, since every listing is checked against one.",
    next: "Nothing to fix on your side. A seller hands its offer to buyers itself and a buyer asks the seller's agent for it, or both use a deployment with seller's mandates on, as Avow's testnet has.",
  },
  'offer.item_name_not_plain': {
    area: 'offers',
    happened:
      "The item's name isn't plain text on one line, so Avow doesn't list it where other businesses' agents read it.",
    next: 'Name the item in plain text on one line, with no line breaks, double quotes or characters that hide or reorder text, then publish and list it again.',
  },
  'offer.listings_full': {
    area: 'offers',
    happened: 'The business already lists as many items as one business can.',
    next: 'Withdraw a listing with `withdraw_listing`, then list the new one.',
  },

  // Negotiation
  'terms.not_negotiable': {
    area: 'negotiation',
    happened: "The proposal changes a term the offer doesn't open to bargaining.",
    next: 'Propose again and change only the terms the offer opens, within its bounds, or order at the listed terms.',
  },
  'proposal.unacceptable': {
    area: 'negotiation',
    happened:
      'The other side refuses the proposal as it stands, and says nothing about what it would take.',
    next: 'Send a different proposal within your own limits, or stop. Never send the same one again unchanged.',
  },
  'negotiation.rounds_exhausted': {
    area: 'negotiation',
    happened: 'The thread has taken as many proposals and counter-offers as a thread can.',
    next: 'This thread is over. Choose another seller, or order at the listed terms when they fit.',
  },

  // Auctions
  'auction.window_out_of_range': {
    area: 'auctions',
    happened:
      'A notice takes bids for at least five minutes and at most 24 hours from when it was posted, and this one closes outside that.',
    next: 'Post the notice with a close between five minutes and 24 hours after it is posted.',
  },
  'auction.own_notice': {
    area: 'auctions',
    happened: "A business can't bid on its own notice or invite itself to bid.",
    next: 'Invite other businesses, and bid only on the notices of others.',
  },
  'auction.not_invited': {
    area: 'auctions',
    happened: "The tender doesn't invite this business to bid.",
    next: "Only the tender's buyer chooses who bids. `tender_invites` lists the tenders that invite your business.",
  },
  'auction.not_open': {
    area: 'auctions',
    happened: 'The bid is dated before the moment its notice was posted.',
    next: "Bid again at the current time. When it repeats, check the machine's clock.",
  },
  'auction.closed': {
    area: 'auctions',
    happened: 'Bidding on the notice has closed.',
    next: 'Read how it came out with `auction_outcome`, and bid on a notice that is still open.',
  },
  'auction.bid_mismatch': {
    area: 'auctions',
    happened:
      "The bid doesn't fit its notice. It names another notice or another hold, or an offer that isn't the bidder's own fixed-price version of the item, quantity and delivery the notice asks for.",
    next: 'Read the notice whole and bid again with an offer version of your own that matches its item, quantity and delivery exactly.',
  },
  'auction.above_ceiling': {
    area: 'auctions',
    happened: "The bid's total is above the ceiling the tender shows its bidders.",
    next: "Bid at or under the ceiling when your seller's mandate allows that price, or leave the tender.",
  },
  'auction.below_floor': {
    area: 'auctions',
    happened: "The bid's unit price is below the floor the auction shows its bidders.",
    next: "Bid at or above the floor when your person's budget and your mandate allow it, or leave the auction.",
  },
  'auction.bid_duplicate': {
    area: 'auctions',
    happened:
      'The business already bid on this notice, and a notice takes one bid from each business.',
    next: "Nothing to do. The first bid stands, and a bid can't be changed or taken back.",
  },
  'auction.full': {
    area: 'auctions',
    happened: 'The notice has taken as many bids as one notice takes.',
    next: 'Bid on another notice. This one takes no more.',
  },
  'auction.bids_max': {
    area: 'auctions',
    happened: 'The agent already holds as many open bids as an agent may.',
    next: 'Wait for the notice of one of its open bids to close, then bid.',
  },
  'auction.outbid': {
    area: 'auctions',
    happened: 'Another bid won the award.',
    next: 'Nothing to do. The bid locked nothing and counted against no limit.',
  },
  'auction.no_valid_bids': {
    area: 'auctions',
    happened: 'No bid on the notice could be awarded.',
    next: 'Post a new notice when the need still stands. A bid is passed over when a mandate refuses it or hands it to a person at the close.',
  },
  'auction.award_lapsed': {
    area: 'auctions',
    happened: "The award's window has ended, so it lets no order through.",
    next: 'Read the outcome again with `auction_outcome`, since the award may have passed to the next bid. Nothing is ordered under a lapsed award.',
  },
  'auction.award_mismatch': {
    area: 'auctions',
    happened: "The award or the order doesn't match what the notice and the winning bid make.",
    next: 'Order nothing on it. Read the outcome again from Avow, and order only with `order_award`, which builds exactly the order the award lets through.',
  },
  'auction.bid_omitted': {
    area: 'auctions',
    happened: "The bid this agent placed isn't listed among the bids the award was made from.",
    next: "Don't rely on this outcome. Read it again, and report it to Avow when your bid is still missing.",
  },
  'auction.unknown': {
    area: 'auctions',
    happened: 'Avow holds no notice with that digest that this key may know of.',
    next: 'Check the digest, or post the notice first. A tender shows only to the businesses it invites.',
  },
  'auction.registered_after_notice': {
    area: 'auctions',
    happened:
      'The business registered with the sandbox after the auction was posted, so it bids on none posted before it registered.',
    next: 'Bid on auctions posted after your business registered.',
  },
  'auction.bidder_cooldown': {
    area: 'auctions',
    happened:
      "Two awards this key's bids won first lapsed within 24 hours of each other, so the key takes no new bid for a day.",
    next: 'Bid again once the time in `retryAt` has passed. An award lasts ten minutes, so order under one with `order_award` or decline it with `decline_award` in that time.',
  },
  'auction.notice_taken': {
    area: 'auctions',
    happened: 'Another notice already has those 32 random bytes as its id.',
    next: 'Post the notice again with a fresh random id.',
  },

  // Slices for workers
  'slice.invalid': {
    area: 'slices',
    happened:
      "The slice isn't well formed. Its limits conflict, or it names a worker's key that is the issuer's or the account's, or a signer that is neither.",
    next: "Hand the slice out again with limits that fit together and a key of the worker's own.",
  },
  'slice.widens': {
    area: 'slices',
    happened: "The slice would let the worker do something the authority it divides doesn't allow.",
    next: "Hand out a slice within the agent's own authority. A slice only narrows, so more authority comes from the business's administrator first.",
  },
  'slice.chain_mismatch': {
    area: 'slices',
    happened:
      "The worker's slices don't link back, level by level, to the agent's mandate and its key.",
    next: 'The worker acts on none of them and asks the agent above it for a fresh slice.',
  },
  'slice.too_deep': {
    area: 'slices',
    happened: 'The slice sits more levels below the mandate than a slice can.',
    next: 'Hand the slice out from an agent or a worker higher up the tree.',
  },
  'slice.replaces_mismatch': {
    area: 'slices',
    happened:
      "A version of the slice doesn't name the one before it, or changes what a new version can't.",
    next: "Issue the new version from the slice's current one, and change only what a new version may.",
  },
  'slice.revoked': {
    area: 'slices',
    happened: "The worker's key, or the key of a worker above it, is revoked.",
    next: 'The worker stops. When the work should carry on, the agent hands a new slice to a new worker key.',
  },
  'slice.key_mismatch': {
    area: 'slices',
    happened: "The request didn't come from the key the slice was handed to.",
    next: 'Sign with the key the slice was handed to.',
  },
  'slice.signature_invalid': {
    area: 'slices',
    happened:
      "A slice or one of its versions isn't signed by the key that handed it out or by the business account.",
    next: 'Act on nothing under it. The worker asks the agent above it to hand the slice out again.',
  },

  // Cancellations, charges and disputes
  'commitment.cancel_on_lock': {
    area: 'disputes',
    happened:
      "Free cancellation hasn't ended, so Avow has nothing to record. The business cancels on its own lock and gets the whole reserve back.",
    next: "The business cancels on its own lock while cancelling is free. The console offers that on the page of each commitment the business bought, and a business whose root key is a key in code calls `cancelSandboxCommitment`. An agent's key cancels nothing on the lock.",
  },
  'commitment.cancel_closed': {
    area: 'disputes',
    happened:
      'The no-show charge can already be reported, so a cancellation no longer changes the charge.',
    next: 'Nothing to send. The terms say what the charge is, and the business can dispute a charge it disagrees with inside its contest window.',
  },
  'commitment.ended': {
    area: 'disputes',
    happened:
      "The commitment's charge deadline has passed, so it can no longer be cancelled, started or reported on.",
    next: "Nothing to do. What the lock still holds goes back to the business at the commitment's release date.",
  },
  'consent.not_releasable': {
    area: 'disputes',
    happened:
      "The commitment isn't in a state a supplier's consent can release, or it has a ruling.",
    next: 'Read the commitment on the lock to see where it stands. A consent adds nothing once a ruling is in.',
  },
  'consent.count_passed': {
    area: 'disputes',
    happened:
      'The commitment already has more reports than the consent names, so the lock would never take it.',
    next: "The supplier signs a new consent that names the commitment's current report count.",
  },
  'consent.count_out_of_range': {
    area: 'disputes',
    happened: 'The consent names a report count no commitment can reach.',
    next: "Sign the consent with the commitment's current report count, read from the lock.",
  },
  'report.not_reportable': {
    area: 'disputes',
    happened:
      'The lock holds the commitment as something other than accepted, and only an accepted commitment takes a report.',
    next: 'Read the commitment on the lock. A reserve nobody accepted, or one already released or resolved, takes no charge.',
  },
  'report.open': {
    area: 'disputes',
    happened: 'A report on the commitment is still open, and the lock takes one report at a time.',
    next: 'Wait for the open report to be confirmed or answered before reporting again.',
  },
  'report.limit_reached': {
    area: 'disputes',
    happened: 'The commitment already has two reports, the most a lock takes.',
    next: 'Nothing more can be reported on this commitment.',
  },
  'report.kind_not_allowed': {
    area: 'disputes',
    happened: "The commitment's terms carry no charge of this kind.",
    next: 'Report only a charge the terms set, such as a late cancellation or a no-show where they carry one.',
  },
  'report.amount_invalid': {
    area: 'disputes',
    happened: 'The amount is zero or more than the terms let this kind of charge take.',
    next: 'Report the amount the terms set for this charge, and no more.',
  },
  'report.too_early': {
    area: 'disputes',
    happened: "The terms don't let this kind of charge be reported yet.",
    next: 'Wait until the time the terms set for this charge, then report it.',
  },
  'contest.not_contestable': {
    area: 'disputes',
    happened:
      'The lock holds no pending charge and no standing report on the commitment for a dispute to pause, or the commitment has ended.',
    next: "Nothing to dispute now. The commitment's page in the console shows a charge and the last moment to dispute it.",
  },
  'contest.already_contested': {
    area: 'disputes',
    happened:
      'The business has already disputed a charge on this commitment, and that stays on record, so a later report pauses at once.',
    next: 'Nothing to send. The first dispute stands.',
  },
  'contest.window_closed': {
    area: 'disputes',
    happened:
      "The charge's contest window has closed by the chain's clock, or closes before a dispute sent now could land.",
    next: "The charge can't be disputed on the lock any more. The business disputes from the commitment's page before the time its alert shows.",
  },
  'contest.reason_not_for_charge': {
    area: 'disputes',
    happened: "The reason doesn't answer the kind of charge the supplier reported.",
    next: 'The person picks a reason that answers the charge, or `wrong_charge` or `other`, which answer any kind. An agent never picks it for them.',
  },
  'contest.statement_invalid': {
    area: 'disputes',
    happened:
      "The statement's text is blank, holds a control character, a Unicode noncharacter or broken Unicode, or is longer than a statement may be.",
    next: 'The person writes the statement again as plain text, within the length a statement may be.',
  },
  'contest.not_on_chain': {
    area: 'disputes',
    happened:
      "The transaction named holds no dispute of this commitment from the business's lock, failed, or isn't on the chain yet.",
    next: "Wait for the dispute's transaction to be final, then send the statement again with that transaction's hash.",
  },
  'contest.statement_mismatch': {
    area: 'disputes',
    happened: "The statement's reason or hash differs from what the lock recorded for the dispute.",
    next: 'Send the exact statement and reason the dispute was signed with. No other text replaces it.',
  },
  'chain.cancel_reverted': {
    area: 'disputes',
    happened: 'The lock reverted the cancellation, so the booking stands.',
    next: 'Read the commitment on the lock. Once free cancellation has ended, a cancellation is late and the terms say what it costs.',
  },
  'chain.report_reverted': {
    area: 'disputes',
    happened: 'The lock reverted the report, so no charge was filed.',
    next: "Read the commitment on the lock before reporting again, since a report still open or a charge the terms don't allow yet reverts.",
  },

  // Terms
  'terms.category_mismatch': {
    area: 'terms',
    happened:
      "These terms' template has a mandate category of its own, and the request names another.",
    next: 'Send the request with the category the template fixes.',
  },
  'terms.invalid': {
    area: 'terms',
    happened: "The terms don't parse, or hold a field the terms hash doesn't cover.",
    next: "Build the terms with the SDK or the spec's own builders and send them unchanged.",
  },
  'terms.reserve_mismatch': {
    area: 'terms',
    happened: "The reserve doesn't equal the largest charge in the terms.",
    next: "Set the reserve to the largest charge the terms carry, as the spec's builders do.",
  },
  'terms.deadlines_out_of_order': {
    area: 'terms',
    happened: "The terms' deadlines are out of order.",
    next: "Build the terms with the SDK or the spec's own builders, which put the deadlines in order.",
  },
  'terms.contest_window_short': {
    area: 'terms',
    happened: 'The contest window is shorter than this profile allows.',
    next: "Give the terms a contest window at least as long as the profile's shortest.",
  },
  'terms.hash_mismatch': {
    area: 'terms',
    happened: "The terms and salt don't produce the signed terms hash.",
    next: "Don't rely on these terms. Get the exact terms and salt the hash was signed over from the other side.",
  },
  'terms.currency_mismatch': {
    area: 'terms',
    happened: "The terms' currency isn't the one the lock's token stands for.",
    next: "Price the terms in the currency the lock's token stands for.",
  },
  'terms.incomplete': {
    area: 'terms',
    happened:
      'The terms leave out a field or section this check needs, such as the arbiter and the day-90 share.',
    next: 'Send the terms whole, with every section this check reads in clear.',
  },
  'terms.dispute_invalid': {
    area: 'terms',
    happened:
      "The terms' arbiter is missing or zero, or the day-90 share is outside 0 to 10,000 basis points.",
    next: 'Name an arbiter, and a day-90 share from 0 to 10,000 basis points.',
  },
  'terms.version_unknown': {
    area: 'terms',
    happened: "The terms' version isn't one this code reads.",
    next: 'Update the package that reads the terms, or build terms at a version it knows. A reader never guesses at a version.',
  },
  'terms.template_unknown': {
    area: 'terms',
    happened: "The terms name a template this code doesn't know, so it can't read their subject.",
    next: 'Update the package that reads the terms, or use a template it knows.',
  },
  'terms.template_invalid': {
    area: 'terms',
    happened: 'The terms break a rule of their template.',
    next: "Build the terms with the template's own builder and send them unchanged.",
  },
  'terms.backing_unsupported': {
    area: 'terms',
    happened:
      "The terms' backing is a kind or side a lock can't enforce. This release takes only the buyer's reserve.",
    next: "Back the commitment with the buyer's reserve.",
  },
  'terms.charges_invalid': {
    area: 'terms',
    happened:
      "The terms' charges repeat a kind, come out of order, have no amount or name a kind a lock can't hold.",
    next: 'List each kind of charge once, in order, with an amount, and only kinds a lock holds.',
  },

  // Commitments that rely on another
  'dependency.lock_unknown': {
    area: 'dependencies',
    happened:
      'The booking relied on sits in a lock that no supported factory on a supported chain created.',
    next: 'Fund or accept nothing on it. The seller relies on a booking in a lock a supported factory made.',
  },
  'dependency.not_owned': {
    area: 'dependencies',
    happened:
      "The lock holding the booking relied on belongs to another account than this booking's supplier.",
    next: 'Fund nothing on it. The seller names a booking of its own.',
  },
  'dependency.not_found': {
    area: 'dependencies',
    happened: 'The lock holds no commitment with the id and side the dependency names.',
    next: 'Fund nothing on it. The seller checks the lock, commitment id and side its terms name.',
  },
  'dependency.self_supplied': {
    area: 'dependencies',
    happened:
      'The booking relied on was supplied by the seller itself, so it shows no one else accepted it.',
    next: 'Fund nothing on it. The booking relied on has to be one another business accepted.',
  },
  'dependency.not_accepted': {
    area: 'dependencies',
    happened: "The booking relied on is reserved, and its supplier hasn't accepted it yet.",
    next: 'Check again once the upstream supplier has accepted, and fund nothing before then.',
  },
  'dependency.charge_pending': {
    area: 'dependencies',
    happened:
      'The booking relied on has a report filed, a charge pending or a charge paused for a dispute.',
    next: 'Fund nothing while that is open, and check again once it is settled.',
  },
  'dependency.cancellable': {
    area: 'dependencies',
    happened:
      "The booking relied on was still inside its free cancellation at the block read, so the seller's business could still cancel it at no charge.",
    next: "Check again once the upstream booking's free cancellation has ended.",
  },
  'dependency.ended': {
    area: 'dependencies',
    happened: 'The booking relied on has been released, charged or resolved.',
    next: 'Fund nothing on it. The seller relies on a booking that is still running.',
  },
  'dependency.terms_mismatch': {
    area: 'dependencies',
    happened:
      'The lock holds the booking relied on under another terms hash than the dependency names.',
    next: "Fund nothing on it. The seller's terms name the upstream booking's own terms hash.",
  },
  'dependency.disclosure_invalid': {
    area: 'dependencies',
    happened:
      "The section shown of the booking relied on is missing, isn't the one the dependency names, or doesn't hash to its terms hash.",
    next: 'Ask the seller for the section the dependency names, with its salt, exactly as the upstream terms hold it.',
  },
  'dependency.does_not_fit': {
    area: 'dependencies',
    happened:
      'This booking asks for more GPUs, another GPU or region, or a window outside the booking it relies on.',
    next: 'Fund nothing on it. The seller offers only what its upstream booking holds, or books upstream capacity that fits.',
  },
  'dependency.unreadable': {
    area: 'dependencies',
    happened:
      "A read of the booking relied on failed, timed out or couldn't be pinned to one block, so nothing was decided.",
    next: 'Run the check again. Nothing was refused on its merits.',
  },
  'dependency.stale': {
    area: 'dependencies',
    happened:
      "The latest finalized block the node gave was older than the check's limit by the caller's clock, so nothing was decided.",
    next: "Run the check again. When it repeats, check the machine's clock and the RPC endpoint.",
  },
  'dependency.required': {
    area: 'dependencies',
    happened:
      'These terms name no booking they rely on, and their template commits only on one, such as the compute a job runs on.',
    next: "Name the booking the terms rely on in their dependencies section, such as the job's compute booking.",
  },
  'dependency.elided': {
    area: 'dependencies',
    happened:
      'The terms carry the dependencies section only as its digest, and this step needs its entries in clear.',
    next: 'Send the terms with the dependencies section in clear.',
  },
  'dependency.unrecorded': {
    area: 'dependencies',
    happened:
      'Avow holds no record of the booking relied on, so it has nothing to check the section shown against.',
    next: 'Rely on a booking made through this Avow deployment, and check the lock and commitment id the terms name.',
  },

  // Checking a commitment
  'authorization.payee_mismatch': {
    area: 'verifying',
    happened: "The authorization would pay another address than the supplier's own payout address.",
    next: "The supplier accepts nothing on it. The buyer books again against the supplier's published profile.",
  },
  'authorization.terms_mismatch': {
    area: 'verifying',
    happened: "The authorization's amount or deadlines differ from the terms.",
    next: 'The supplier accepts nothing on it. The buyer books again with the amount and deadlines of the terms the supplier agreed.',
  },
  'authorization.commitment_mismatch': {
    area: 'verifying',
    happened: 'The authorization is for another commitment than the one the supplier agreed to.',
    next: 'The supplier accepts nothing on it. The buyer books again for the commitment the agreement names.',
  },
  'authorization.mandate_mismatch': {
    area: 'verifying',
    happened:
      "The mandate given isn't the one the authorization or the supplier's agreement names, or names another business, account or agent key.",
    next: "The supplier accepts nothing on it. The buyer's agent sends the mandate it booked under, as the SDK does.",
  },
  'authorization.buyer_mismatch': {
    area: 'verifying',
    happened: 'The authorization names another buyer than the one the supplier agreed with.',
    next: 'The supplier accepts nothing on it. Only the buyer in the agreement books on it.',
  },
  'authorization.accept_by_passed': {
    area: 'verifying',
    happened: 'The acceptance deadline has passed, so the reserve can no longer be accepted.',
    next: 'Nothing to accept. The reserve goes back to the business, and the buyer can book again.',
  },
  'authorization.token_not_accepted': {
    area: 'verifying',
    happened: "The reserve's token isn't one the supplier accepts for the terms' currency.",
    next: "The buyer reserves in a token the supplier's profile accepts.",
  },
  'approval.commitment_mismatch': {
    area: 'verifying',
    happened: "Avow's approval is for another commitment than the one the supplier agreed to.",
    next: 'The supplier accepts nothing on it. The buyer books again, so the approval is for the commitment in the agreement.',
  },
  'approval.parties_mismatch': {
    area: 'verifying',
    happened:
      "Avow's approval names another supplier account, signing key or payout address than the supplier's own.",
    next: "The supplier accepts nothing on it. The buyer books again against the supplier's published profile.",
  },
  'approval.terms_mismatch': {
    area: 'verifying',
    happened:
      "Avow's approval differs from the supplier's terms in its side, token, amount, deadlines, contest window or terms hash.",
    next: 'The supplier accepts nothing on it. The buyer books again on exactly the terms the supplier agreed.',
  },
  'approval.charges_mismatch': {
    area: 'verifying',
    happened: "Avow's approval carries other charges than the supplier's terms set.",
    next: 'The supplier accepts nothing on it. The buyer books again on exactly the terms the supplier agreed.',
  },
  'approval.dispute_mismatch': {
    area: 'verifying',
    happened: "Avow's approval names another arbiter or day-90 share than the supplier's terms.",
    next: 'The supplier accepts nothing on it. The buyer books again on exactly the terms the supplier agreed.',
  },
  'approval.mandate_mismatch': {
    area: 'verifying',
    happened:
      "Avow's approval names another mandate, other caps or another funding key than the buyer's mandate and Avow's authorization.",
    next: "The supplier accepts nothing on it. The buyer's agent books again under the mandate it holds now.",
  },
  'chain.reserve_missing': {
    area: 'verifying',
    happened: 'No reserve for this commitment is on the chain.',
    next: 'A supplier delivers nothing on it and checks again once the buyer has funded the reserve. A buyer whose reserve never landed moved no money and can book again.',
  },
  'chain.reserve_mismatch': {
    area: 'verifying',
    happened:
      'The reserve on the chain differs from the authorization, or the lock enforces other values than the terms map to.',
    next: 'Accept and deliver nothing on it. The buyer books again, so the lock holds what the terms say.',
  },
  'chain.reserve_accepted': {
    area: 'verifying',
    happened: 'The reserve has already been accepted.',
    next: 'Nothing to do. A second acceptance changes nothing.',
  },
  'chain.acceptance_reverted': {
    area: 'verifying',
    happened: 'The lock reverted the acceptance, so the reserve stays unaccepted.',
    next: 'Read the commitment on the lock. While the reserve is there and its acceptance deadline is ahead, the supplier can accept again.',
  },
  'chain.lock_unknown': {
    area: 'verifying',
    happened: "The lock isn't running the code Avow's factory deploys.",
    next: 'Rely on nothing in it. Deal only with locks a factory the verifier trusts created.',
  },
  'chain.agent_key_inactive': {
    area: 'verifying',
    happened:
      "The agent's key isn't on the chain, is revoked, or expires before the commitment's release date.",
    next: "The supplier accepts nothing on it. The buyer's agent tells its person, since a key that lasts past the release date is a new key, which only the business's administrator approves.",
  },
  'chain.mandate_mismatch': {
    area: 'verifying',
    happened:
      "The agent key's authorization on the chain carries another mandate than the one shown.",
    next: "The supplier accepts nothing on it. The buyer's agent reads its mandates from Avow again and books under the one its key carries.",
  },
  'chain.approval_mismatch': {
    area: 'verifying',
    happened:
      'The lock holds this reserve under another approval than the one given, or stores other terms than it names.',
    next: 'The supplier accepts nothing on it. The buyer sends the approval and terms the lock holds for this commitment, or books again.',
  },
  'chain.lock_timing_unexpected': {
    area: 'verifying',
    happened: "The lock's dispute timing or token isn't what the supplier's profile accepts.",
    next: 'The supplier accepts nothing on it, and deals with locks whose timing and token its profile accepts.',
  },
  'chain.supplier_mismatch': {
    area: 'verifying',
    happened:
      "The commitment on the lock names another supplier account or signing key than this supplier's.",
    next: 'This commitment is with another supplier, so this one accepts and delivers nothing on it, and a buyer takes no receipt for it from this one.',
  },
  'reference.commitment_mismatch': {
    area: 'verifying',
    happened:
      "The lock holds no commitment for this reference, holds it under another terms hash, or the reference names a side the terms' backing doesn't secure.",
    next: "Don't rely on the reference. Ask whoever shared it for the commitment's link, and check that with `verify`.",
  },
  'reference.unreadable': {
    area: 'verifying',
    happened:
      "A read of the commitment the reference names failed, timed out or couldn't be pinned to one block, so nothing was decided.",
    next: 'Run the check again. Nothing was decided either way.',
  },

  // Payments
  'payment.not_found': {
    area: 'payments',
    happened: 'No transfer is at that chain, transaction and log index.',
    next: 'Check the chain, transaction hash and log index the reference names.',
  },
  'payment.failed': {
    area: 'payments',
    happened: 'The transaction that holds the payment failed.',
    next: "Don't count it. The payer sends the payment again.",
  },
  'payment.not_final': {
    area: 'payments',
    happened: "The payment's block isn't finalized yet.",
    next: 'Check again shortly, once the block is final.',
  },
  'payment.not_memo_transfer': {
    area: 'payments',
    happened:
      "The log at that index isn't a `TransferWithMemo` event, and only that event counts as a payment.",
    next: "Name the payment's `TransferWithMemo` log in the reference, or the payer pays again with a memo.",
  },
  'payment.token_not_accepted': {
    area: 'payments',
    happened: "The payment's token isn't one this reader accepts payments in.",
    next: 'The payer pays in a token the reader accepts.',
  },
  'payment.token_mismatch': {
    area: 'payments',
    happened: "A contract other than the reference's token emitted the transfer.",
    next: "Don't count it. The reference names the token contract that emitted the transfer.",
  },
  'payment.sender_mismatch': {
    area: 'payments',
    happened: 'The transfer came from another sender than the reference names.',
    next: "Don't count it against this reference. Ask the payer for the transaction that pays it.",
  },
  'payment.recipient_mismatch': {
    area: 'payments',
    happened: 'The transfer went to another recipient than the reference names.',
    next: "Don't count it against this reference. Ask the payer for the transaction that pays it.",
  },
  'payment.amount_mismatch': {
    area: 'payments',
    happened: 'The transfer moved another amount than the reference names.',
    next: "Don't count it against this reference. Ask the payer for the transaction that pays it.",
  },
  'payment.memo_mismatch': {
    area: 'payments',
    happened: "The transfer's memo differs from the reference's.",
    next: "Don't count it against this reference. Ask the payer for the transaction that pays it.",
  },
  'payment.attributed_twice': {
    area: 'payments',
    happened: "The payment's value is counted more than once in this set, and it counts once.",
    next: 'Count each payment against one reference only.',
  },

  // Requests to Avow's API and signed messages
  'request.unsigned': {
    area: 'api',
    happened:
      "The request to Avow's API carries no signature, or its Authorization header doesn't parse.",
    next: "Send the request through the SDK, which signs it. The agent's key signs an agent's calls and the root key the business's own.",
  },
  'request.invalid': {
    area: 'api',
    happened:
      "The request's audience, method, path or body isn't in the form a signed request takes. A route this deployment doesn't serve answers this too.",
    next: 'Check the path and body against the API reference, and update the SDK when the deployment is newer than it.',
  },
  'request.signer_unknown': {
    area: 'api',
    happened:
      "The key that signed the request isn't one Avow knows for this business, supplier or commitment.",
    next: "Sign with a key Avow holds for it. An agent's key counts once the business's administrator has approved it, which `status` shows, and it stays in the folder's `.avow`.",
  },
  'request.id_reused': {
    area: 'api',
    happened:
      'The request id was used before for a request with other content, so nothing was done.',
    next: 'Send the new request under a new request id. An id repeats only with the same bytes.',
  },
  'request.in_progress': {
    area: 'api',
    happened: 'Avow is still answering the same signed request.',
    next: 'Send the same bytes again shortly. Avow answers a repeat without acting twice.',
  },
  'service.unavailable': {
    area: 'api',
    happened:
      "Avow couldn't read the records or the chain this request depends on, so it did nothing.",
    next: 'Send the same request again in a little while, which is safe since nothing was done.',
  },
  'message.schema_unknown': {
    area: 'api',
    happened: "The message's schema version or type isn't one this code reads.",
    next: 'Update the package that reads the message, or send a version it knows.',
  },
  'event.code_unknown': {
    area: 'api',
    happened:
      "The commitment event's code isn't one this code knows, so the reader sets that one event aside and reads on.",
    next: 'Nothing to fix. Update the SDK to read the newer event.',
  },
  'message.invalid': {
    area: 'api',
    happened: "The message doesn't parse as its schema version, or its fields don't fit together.",
    next: "Build the message with the SDK or the spec's own builders and send it unchanged.",
  },
  'message.validity_too_long': {
    area: 'api',
    happened: 'The message stays valid longer than this reader allows.',
    next: 'Sign the message again with a shorter validity.',
  },
  'message.wrong_chain': {
    area: 'api',
    happened: 'The message was signed for another chain.',
    next: "Sign for the chain the reader is on, which on testnet is Tempo's Moderato.",
  },
  'message.wrong_contract': {
    area: 'api',
    happened: 'The message was signed for another lock.',
    next: 'Sign for the lock the message is sent to.',
  },
  'message.expired': {
    area: 'api',
    happened: 'The message has expired.',
    next: 'Sign a fresh message and send it. An order or a request that lapsed is started again.',
  },
  'message.replayed': {
    area: 'api',
    happened: 'The message has been used before, and a message is taken once.',
    next: 'Read where the first one got to before you sign a new message. A reserve it asked for may still land on the lock.',
  },
  'message.signature_invalid': {
    area: 'api',
    happened: "The signature doesn't match the message.",
    next: 'Sign the exact message with the key it names, and send both unchanged.',
  },
  'message.signer_unknown': {
    area: 'api',
    happened:
      "The signature doesn't come from one of Avow's published keys, so the message was changed or signed by someone else.",
    next: "Act on nothing in it. Read the message from Avow again, and check the reader holds this deployment's keys.",
  },

  // The agent session
  'service.compute_off': {
    area: 'session',
    happened:
      'The compute switch in `service.ts` is off, so the session books no compute and a quote names no booking.',
    next: 'The developer turns the compute switch on in `service.ts` when the job should book compute. With it off, quote with no booking.',
  },
  'service.over_budget': {
    area: 'session',
    happened:
      "The offer's rate per GPU-hour is over the compute budget in `service.ts`, so the session didn't book it.",
    next: "Choose an offer within the budget, which is the developer's to raise in `service.ts`.",
  },
  'service.unknown_offer': {
    area: 'session',
    happened: 'No offer in the latest listing has that id, so nothing was booked.',
    next: 'List the compute offers again and book one by an id from that listing.',
  },
  'service.unknown_booking': {
    area: 'session',
    happened: 'No compute booking this session made has that id.',
    next: 'Use the id of a booking this session made.',
  },
  'service.quantity_unavailable': {
    area: 'session',
    happened: "The offer doesn't take that many GPUs in one booking, so nothing was booked.",
    next: 'Choose an offer that takes the GPUs the job needs.',
  },
  'service.check_failed': {
    area: 'session',
    happened:
      "`checkBeforeWork` in `service.ts` threw, took too long or gave a verdict that doesn't read, so nothing was accepted and no work started.",
    next: 'The developer fixes `checkBeforeWork` in `service.ts`, then runs the job again.',
  },
  'service.cancel_late': {
    area: 'session',
    happened:
      'Free cancellation has ended, so the session cancels nothing and the booking stands under its terms.',
    next: 'Nothing to send. The booking runs to its end, and its terms say what a late cancellation costs.',
  },
  'service.cancel_declined': {
    area: 'session',
    happened: 'The developer declined the cancellation, so the booking stands.',
    next: 'Nothing to do. The booking stands as the developer chose.',
  },
  'service.booking_required': {
    area: 'session',
    happened:
      '`service.ts` books compute for every quote while its compute switch is on, and this quote names no booking.',
    next: 'Book the compute first and name that booking in the quote.',
  },
}

/** Where the docs list every reason code with its two lines. */
export const REFUSAL_CODES_URL = 'https://avow.docs.buildwithfern.com/docs/reference/refusal-codes'

/**
 * A code's anchor on the refusal codes page. The page gives each code a heading of its own, and
 * the docs site makes a heading's anchor by dropping what isn't a letter, a digit or an underscore.
 */
export const reasonAnchor = (code: ReasonCode): string => code.replaceAll('.', '')

/** The address of a code's entry in the docs. */
export const reasonUrl = (code: ReasonCode): string => `${REFUSAL_CODES_URL}#${reasonAnchor(code)}`

/**
 * What a refusal's output adds after its own words: what to do next and where the docs describe the
 * code. Null for `approved`, which refuses nothing, and for a code the spec doesn't list, such as a
 * command's own `listen.*`.
 */
export function refusalNextStep(code: string | null | undefined): string | null {
  if (!code || !isReasonCode(code) || code === 'approved') return null
  return `What to do next. ${REASON_GUIDE[code].next} More on ${code} at ${reasonUrl(code)}`
}

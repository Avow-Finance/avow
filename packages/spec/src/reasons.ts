/**
 * Reason codes for every decision Avow makes and every refusal a verifier returns. Each code is
 * a stable string a machine can act on, with a sentence for a person.
 */
export const REASON_CODES = {
  approved: 'Every check passed',
  'business.unverified': 'The business has no current KYB attestation',
  'business.test_data': 'The KYB attestation is test data, which only testnet accepts',
  'administrator.no_authority': "The administrator's authority to bind the business isn't recorded",
  'agent.revoked': "The agent's key is revoked",
  'agent.key_mismatch': "The request didn't come from the mandate's agent key",
  'mandate.invalid': 'The mandate names neither suppliers nor categories, or its caps conflict',
  'mandate.ap2_mismatch':
    'An AP2 intent mandate says something the Avow mandate it travels with does not',
  'mandate.signature_invalid':
    "The mandate's signature doesn't match the business's administrator, so it was changed or forged",
  'mandate.missing':
    "The supported acceptance path needs the buyer's signed mandate, and none was given",
  'mandate.expired': 'The mandate has expired',
  'mandate.revoked': 'The mandate is revoked',
  'mandate.action_not_permitted': "The mandate doesn't permit this action",
  'mandate.supplier_not_allowed': "The supplier isn't on the mandate's list",
  'mandate.category_not_allowed': "The category isn't on the mandate's list",
  'terms.category_mismatch':
    "These terms' template has a mandate category of its own, and the request names another",
  'offer.superseded':
    'The supplier replaced the offer version booked with a newer one, which the answer carries for review before booking again',
  'offer.withdrawn': "The supplier withdrew the offer, so it can't be booked",
  'offer.unknown': 'Avow holds no listing of that offer version for this business',
  'offer.listing_unavailable':
    "This Avow deployment doesn't hold seller's mandates, so it lists no offer, since every listing is checked against one",
  'offer.item_name_not_plain':
    "The item's name isn't plain text on one line, so Avow doesn't list it where other businesses' agents read it. Name it without line breaks, double quotes or characters that hide or reorder text",
  'offer.listings_full':
    'The business already lists as many items as one business can, so withdraw one before listing another',
  'capacity.exhausted':
    'The supplier has no capacity for this now. The answer says when to ask again, or how many units are free, when the supplier gave them',
  'quantity.out_of_range':
    "The offer doesn't take that many units in one booking. The answer says how many it takes when the supplier gave it",
  'terms.not_negotiable': "The proposal changes a term the offer doesn't open to bargaining",
  'proposal.unacceptable':
    'The other side refuses the proposal as it stands, and says nothing about what it would take',
  'counterparty.not_eligible': "The other business isn't one this side may deal with",
  'supplier.not_authorized':
    "The supplier's agent isn't authorized to sell on these terms. The answer names no limit, since a seller's limits are its own",
  'seller_mandate.missing':
    "The supplier's agent holds no seller's mandate, so it can't list, quote or accept",
  'seller_mandate.invalid':
    "The seller's mandate isn't well formed. A field is missing or of the wrong kind, its limits conflict, or its lines or lists are out of order",
  'seller_mandate.signature_invalid':
    "The seller's mandate isn't signed by the business account's root key, so it was changed or forged",
  'seller_mandate.expired': "The seller's mandate has expired",
  'seller_mandate.revoked':
    "The selling agent's signing key is revoked, which ends every seller's mandate for it and stops new approvals and quotes under it. It can't invalidate a commitment already made or an approval already issued on-chain. A reader of a key's mandates answers this when a revocation came with them, before anyone checks who signed it",
  'seller_mandate.chain_mismatch':
    "The seller's mandates aren't one chain for the expected business and account. One of them names another, or doesn't name the one before it as the one it replaces",
  'seller_mandate.chain_full':
    "The signing key's chain of seller's mandates is as long as a chain may be, so it takes no replacement",
  'seller_mandate.key_mismatch':
    "The seller's mandate binds another signing key than the one that signed the sale, or the one its reader expects",
  'seller_mandate.template_not_covered':
    "A seller's mandate covers the terms of a service or a job, and these are neither's",
  'seller_mandate.currency_not_allowed': "The terms' currency isn't the seller's mandate's",
  'seller_mandate.item_not_allowed': "The seller's mandate doesn't let the agent sell this item",
  'seller_mandate.under_price_floor':
    "The price for each unit is under the seller's mandate's floor for the item",
  'seller_mandate.over_order_value':
    "The order's price is above the seller's mandate's most for one order",
  'seller_mandate.over_units_per_order':
    "The order takes more units than the seller's mandate allows in one order",
  'seller_mandate.over_daily_units':
    "The order would take the units agreed today above the seller's mandate's daily limit",
  'seller_mandate.over_outstanding':
    "The order would take what the agent has promised and not yet delivered above the seller's mandate's limit",
  'seller_mandate.over_delivery_horizon':
    "Delivery is due later than the seller's mandate lets the agent promise",
  'seller_mandate.charges_not_allowed':
    "A cancellation or no-show charge is under the seller's mandate's lowest, or free cancellation lasts longer than it allows",
  'seller_mandate.term_not_negotiable':
    "The seller's mandate doesn't let the agent move this term from its offer when it bargains",
  'seller_mandate.job_approval_unavailable':
    "The seller's mandate asks a person to decide a sale at this job offer's price, and a person can't approve a job's sale yet",
  'auction.window_out_of_range':
    'A notice takes bids for at least five minutes and at most 24 hours from when it was posted',
  'auction.own_notice': "A business can't bid on its own notice or invite itself to bid",
  'auction.not_invited': "The tender doesn't invite this business to bid",
  'auction.not_open': "The notice doesn't take bids before the moment it was posted",
  'auction.closed': 'Bidding on the notice has closed',
  'auction.bid_mismatch':
    "The bid doesn't fit its notice, since it names another notice or another hold, or an offer that isn't the bidder's own fixed-price version of the item, quantity and delivery the notice asks for",
  'auction.above_ceiling': "The bid's total is above the ceiling the tender shows its bidders",
  'auction.below_floor': "The bid's unit price is below the floor the auction shows its bidders",
  'auction.bid_duplicate':
    'The business already bid on this notice, and a notice takes one bid from each business',
  'auction.full': 'The notice has taken as many bids as one notice takes',
  'auction.bids_max': 'The agent already holds as many open bids as an agent may',
  'auction.outbid': 'Another bid won the award',
  'auction.no_valid_bids': 'No bid on the notice could be awarded',
  'auction.award_lapsed': "The award's window has ended, so it lets no order through",
  'auction.award_mismatch':
    "The award or the order doesn't match what the notice and the winning bid make",
  'auction.bid_omitted': "The bid isn't listed among the bids the award was made from",
  'auction.unknown':
    'Avow holds no notice with that digest that this key may know of, so post the notice or check its digest',
  'auction.registered_after_notice':
    'Avow holds no sandbox registration of your business from before the auction was posted, so it may bid only on auctions posted after it registered',
  'auction.bidder_cooldown':
    "Two awards this key's bids won first lapsed within 24 hours of each other, so it takes no new bid until `retryAt`",
  'auction.notice_taken':
    'Another notice already has those 32 random bytes as its id, so post the notice with an id of its own',
  'negotiation.rounds_exhausted':
    'The thread has taken as many proposals and counter-offers as a thread can',
  'mandate.currency_not_allowed': "The terms' currency isn't the mandate's",
  'mandate.token_not_allowed': "The lock's token isn't one the mandate allows",
  'mandate.over_payment_limit': "The amount is above the mandate's payment limit for the token",
  'mandate.over_commitment_cap': 'The amount is above the cap per commitment',
  'mandate.over_open_reserves_cap': "The amount would take open reserves above the mandate's cap",
  'mandate.over_price_period_limit':
    "The commitment would take the prices committed within the mandate's period above its limit, which the SDK and Avow hold an agent to",
  'mandate.over_price_limit':
    "The commitment's price is above the mandate's price limit, which the SDK and Avow hold an agent to",
  'mandate.ends_before_window': 'The mandate expires before the booking window ends',
  'mandate.budget_dependencies':
    "The agent's key began under a setup's weekly budget, which in beta books nothing that relies on another commitment, which the SDK and Avow hold an agent to",
  'mandate.replaces_mismatch':
    "The new mandate doesn't name the agent's current mandate as the one it replaces, or one in the agent's chain of mandates doesn't name the one before it",
  'mandate.change_pending':
    "The agent's limits just changed, and Avow approves under the new ones once every approval given under the old ones has expired, which takes at most a few minutes, so send it again then",
  'approval.human_required': 'The mandate asks the administrator to approve this booking',
  'slice.invalid':
    "The slice isn't well formed: its limits conflict, or it names a worker's key that is the issuer's or the account's, or a signer that is neither",
  'slice.widens':
    'The slice would let the worker do something the authority it divides does not, so it was refused',
  'slice.chain_mismatch':
    "The worker's slices don't link back, level by level, to the agent's mandate and its key",
  'slice.too_deep': 'The slice sits more levels below the mandate than a slice can',
  'slice.replaces_mismatch':
    "A version of the slice doesn't name the one before it, or changes what a new version can't",
  'slice.revoked': "The worker's key, or the key of a worker above it, is revoked",
  'slice.key_mismatch': "The request didn't come from the key the slice was handed to",
  'slice.signature_invalid':
    "A slice or one of its versions isn't signed by the key that handed it out or by the business account",
  'approval.acceptance_too_far':
    "The supplier could still accept more than 15 minutes from now, so Avow doesn't approve the reserve yet. Ask again closer to the acceptance deadline",
  'approval.human_invalid':
    "The administrator's approval is forged, expired, used already, or names another amount or supplier",
  'terms.invalid': "The terms don't parse, or hold a field the terms hash doesn't cover",
  'terms.reserve_mismatch': "The reserve doesn't equal the largest charge in the terms",
  'terms.deadlines_out_of_order': "The terms' deadlines are out of order",
  'terms.contest_window_short': 'The contest window is shorter than this profile allows',
  'terms.hash_mismatch': "The terms and salt don't produce the signed terms hash",
  'terms.currency_mismatch': "The terms' currency isn't the one the lock's token stands for",
  'terms.incomplete':
    'The terms leave out a field or section this check needs, such as the arbiter and the day-90 share',
  'terms.dispute_invalid':
    "The terms' arbiter is missing or zero, or the day-90 share is outside 0 to 10,000 basis points",
  'terms.version_unknown': "The terms' version isn't one this code reads",
  'terms.template_unknown':
    "The terms name a template this code doesn't know, so it can't read their subject",
  'terms.template_invalid': 'The terms break a rule of their template',
  'terms.backing_unsupported':
    "The terms' backing is a kind or side a lock can't enforce, and this release takes only the buyer's reserve",
  'terms.charges_invalid':
    "The terms' charges repeat a kind, come out of order, have no amount or name a kind a lock can't hold",
  'message.schema_unknown': "The message's schema version or type isn't one this code reads",
  'event.code_unknown':
    "The commitment event's code isn't one this code knows, so a reader sets that event aside and reads on",
  'message.invalid':
    "The message doesn't parse as its schema version, or its fields don't fit together",
  'message.validity_too_long': 'The message stays valid longer than this reader allows',
  'message.wrong_chain': 'The message was signed for another chain',
  'message.wrong_contract': 'The message was signed for another lock',
  'message.expired': 'The message has expired',
  'message.replayed': 'The message has been used before',
  'message.signature_invalid': "The signature doesn't match the message",
  'message.signer_unknown':
    "The signature doesn't come from one of Avow's published keys, so the message was changed or signed by someone else",
  'request.unsigned':
    "The request to Avow's API carries no signature, or its Authorization header doesn't parse",
  'request.invalid':
    "The request's audience, method, path or body isn't in the form a signed request takes",
  'request.signer_unknown':
    "The key that signed the request isn't one Avow knows for this business, supplier or commitment",
  'request.id_reused':
    'The request id was used before for a request with other content, so nothing was done',
  'request.in_progress':
    'Avow is still answering the same signed request, so send the same bytes again shortly',
  'service.unavailable':
    "Avow couldn't read the records or the chain this request depends on, so it did nothing, and the same request can be sent again",
  'sponsorship.refused':
    "Avow's relay pays only for a reserve the agent's own key signs for its business account, which approves the reserve token to the business's lock and reserves on it",
  'sponsorship.over_cap':
    "The transaction asks for more gas, or could cost more in fees, than Avow's relay pays for a transaction of its kind",
  'sponsorship.rate_limited':
    "The signing key has asked Avow's relay to pay more times in the last minute than the relay allows",
  'sponsorship.simulation_failed':
    "The transaction fails when it runs on the latest block, so Avow's relay won't pay for it",
  'sponsorship.altered':
    "Avow's relay handed back another transaction than the one the key signed, so nothing was sent",
  'sponsorship.budget_spent':
    "Paying for the transaction would take one of Avow's relay budgets past the gas it allows in 24 hours",
  'business.unknown': 'Avow has no record of this business',
  'business.frozen':
    "The business froze its agents, so Avow takes no enrollment, order, offer, bid, reserve or sponsored fee from them. Stop and tell your person. It ends when the business's administrator lifts the freeze with their passkey, and an agent whose key was revoked has to connect again with a new one",
  'supplier.unknown': 'Avow has no profile for this supplier',
  'supplier.mandate_unread':
    "Avow can't tell yet whether this supplier can read the buyer's mandate, so nothing was booked",
  'supplier.not_named':
    "The business's lock doesn't name this supplier, and isn't open to suppliers the registry lists",
  'supplier.removed': 'The business removed this supplier from its lock',
  'supplier.not_listed':
    "The business's lock doesn't name this supplier, and the supplier registry doesn't list it",
  'supplier.over_open_cap':
    "The reserve would take the lock past the most it holds at once with suppliers the business didn't name",
  'order.supplier_mismatch':
    "The order was offered to another supplier, so only that supplier's signing key can quote it or report its delivery",
  'order.limit_reached':
    'The supplier already holds as many open orders as the test customer allows, or the customer has reached its own total or daily limit',
  'order.unknown': 'The test customer has no order with that id',
  'booking.supplier_required':
    'The booking names no supplier and the mandate allows several, so the agent chooses one of them and asks again',
  'order.already_open':
    'An order for the same offer and quantity is already open, so a second one was not sent',
  'purchase.superseded':
    'Another attempt of the same purchase took its place, so this one takes no reserve',
  'purchase.already_bought':
    'The business already has a purchase like this one, so nothing was sent. Stop and ask your person',
  'purchase.unknown': 'The business has no purchase with that id',
  'purchase.unsettled':
    'Avow approved the reserve and it can still land on the lock, so nothing new was sent',
  'purchase.limit_reached':
    'Too many purchases were opened in the last hour, by the agent, its business, the network it was registered from or the sandbox',
  'order.out_of_step':
    "The order isn't at the step this request is for, such as a second quote or a delivery before acceptance",
  'order.terms_changed':
    "The quote's terms differ from the order's. A job's quote may add the compute bookings it relies on, and a service's quote may change nothing",
  'order.withdrawn': 'The buyer withdrew its order before anything was reserved',
  'order.declined':
    "The supplier declined the order, so it takes no quote or reserve. The order carries the supplier's reason",
  'order.commitment_mismatch':
    "The quote's terms agreement names another commitment id than the order's",
  'agreement.parties_mismatch':
    "The terms agreement names another buyer, mandate or supplier than the agent's business, its mandate and the supplier it deals with",
  'commitment.unknown': 'Avow has no record of this commitment',
  'commitment.cancel_on_lock':
    "Free cancellation hasn't ended, so the business cancels on the lock and gets the whole reserve back",
  'commitment.cancel_closed':
    'The no-show charge can already be reported, so a cancellation no longer changes the charge',
  'commitment.ended':
    "The commitment's charge deadline has passed, so it can no longer be cancelled, started or reported on",
  'authorization.payee_mismatch': "The payee isn't the supplier's own payout address",
  'authorization.terms_mismatch': "The authorization's amount or deadlines differ from the terms",
  'authorization.commitment_mismatch':
    'The authorization is for another commitment than the one the supplier agreed to',
  'authorization.mandate_mismatch':
    "The mandate given isn't the one the authorization or the supplier's agreement names, or names another business, account or agent key",
  'authorization.buyer_mismatch':
    'The authorization names another buyer than the one the supplier agreed with',
  'authorization.accept_by_passed':
    'The acceptance deadline has passed, so the reserve can no longer be accepted',
  'authorization.token_not_accepted':
    "The reserve's token isn't one the supplier accepts for the terms' currency",
  'approval.commitment_mismatch':
    "Avow's approval is for another commitment than the one the supplier agreed to",
  'approval.parties_mismatch':
    "Avow's approval names another supplier account, signing key or payout address than the supplier's own",
  'approval.terms_mismatch':
    "Avow's approval differs from the supplier's terms in its side, token, amount, deadlines, contest window or terms hash",
  'approval.charges_mismatch':
    "Avow's approval carries other charges than the supplier's terms set",
  'approval.dispute_mismatch':
    "Avow's approval names another arbiter or day-90 share than the supplier's terms",
  'approval.mandate_mismatch':
    "Avow's approval names another mandate, other caps or another funding key than the buyer's mandate and Avow's authorization",
  'consent.not_releasable':
    "The commitment isn't in a state a supplier's consent can release, or it has a ruling",
  'consent.count_passed':
    'The commitment already has more reports than the consent names, so the lock would never take it',
  'consent.count_out_of_range': 'The consent names a report count no commitment can reach',
  'report.not_reportable':
    'The lock holds the commitment as something other than accepted, and only an accepted commitment takes a report',
  'report.open':
    'A report on the commitment is still open, and the lock takes one report at a time',
  'report.limit_reached': 'The commitment already has two reports, the most a lock takes',
  'report.kind_not_allowed': "The commitment's terms carry no charge of this kind",
  'report.amount_invalid': 'The amount is zero or more than the terms let this kind of charge take',
  'report.too_early': "The terms don't let this kind of charge be reported yet",
  'contest.not_contestable':
    'The lock holds no pending charge and no standing report on the commitment for a contest to pause, or the commitment has ended',
  'contest.already_contested':
    'The business has already contested a charge on this commitment, and the contest stays on record, so a later report pauses at once',
  'contest.window_closed':
    "The charge's contest window has closed by the chain's clock, or closes before a contest sent now could land",
  'contest.reason_not_for_charge':
    "The reason doesn't answer the kind of charge the supplier reported, and wrong_charge and other answer any kind",
  'contest.statement_invalid':
    "The statement's text is blank, holds a control character, a Unicode noncharacter or broken Unicode, or is longer than a statement may be",
  'contest.not_on_chain':
    "The transaction named holds no contest of this commitment from the business's lock, failed, or isn't on the chain yet",
  'contest.statement_mismatch':
    "The statement's reason or hash differs from what the lock recorded for the contest",
  'chain.reserve_missing': 'No reserve for this commitment is on-chain',
  'keychain.over_daily_limit':
    "The agent's key would move more than its daily limit, which the business account's keychain holds",
  'keychain.over_one_time_limit':
    "The agent's key has spent its one-time limit, or has less of it left than the reserve. The business account's keychain holds that limit, and it never refills",
  'chain.reserve_mismatch':
    'The on-chain reserve differs from the authorization, or the lock enforces other values than the terms map to',
  'chain.reserve_accepted': 'The reserve has already been accepted',
  'chain.acceptance_reverted': 'The lock reverted the acceptance, so the reserve stays unaccepted',
  'chain.lock_unknown': "The lock isn't running the code Avow's factory deploys",
  'chain.agent_key_inactive':
    "The agent's key isn't on the chain, is revoked, or expires before the commitment's release date",
  'chain.mandate_mismatch': "The agent key's authorization on-chain carries a different mandate",
  'chain.approval_mismatch':
    'The lock holds this reserve under another approval than the one given, or stores other terms than it names',
  'chain.lock_timing_unexpected':
    "The lock's dispute timing or token isn't what the supplier's profile accepts",
  'chain.supplier_mismatch':
    "The commitment on the lock names another supplier account or signing key than this supplier's",
  'reference.commitment_mismatch':
    "The lock holds no commitment for this reference, holds it under another terms hash, or the reference names a side the terms' backing doesn't secure",
  'reference.unreadable':
    "A read of the commitment the reference names failed, timed out or couldn't be pinned to one block, so nothing was decided",
  'payment.not_found': 'No transfer is at that chain, transaction and log index',
  'payment.failed': 'The transaction that holds the payment failed',
  'payment.not_final': "The payment's block isn't finalized yet",
  'payment.not_memo_transfer':
    "The log at that index isn't a TransferWithMemo event, and only that event counts as a payment",
  'payment.token_not_accepted': "The payment's token isn't one this reader accepts payments in",
  'payment.token_mismatch': "A contract other than the reference's token emitted the transfer",
  'payment.sender_mismatch': 'The transfer came from another sender than the reference names',
  'payment.recipient_mismatch': 'The transfer went to another recipient than the reference names',
  'payment.amount_mismatch': 'The transfer moved another amount than the reference names',
  'payment.memo_mismatch': "The transfer's memo differs from the reference's",
  'payment.attributed_twice':
    "The payment's value is attributed more than once in this set, and this release lets it count once",
  'dependency.lock_unknown':
    'The booking relied on sits in a lock that no supported factory on a supported chain created',
  'dependency.not_owned':
    "The lock holding the booking relied on belongs to another account than this booking's supplier",
  'dependency.not_found': 'The lock holds no commitment with the id and side the dependency names',
  'dependency.self_supplied':
    'The booking relied on was supplied by the seller itself, so it shows no one else accepted it',
  'dependency.not_accepted':
    "The booking relied on is reserved, and its supplier hasn't accepted it",
  'dependency.charge_pending':
    'The booking relied on has a report filed, a charge pending or a charge paused for a dispute',
  'dependency.cancellable':
    "The booking relied on was still inside its free cancellation at the block read, so the seller's business could still cancel it at no charge",
  'dependency.ended': 'The booking relied on has been released, charged or resolved',
  'dependency.terms_mismatch':
    'The lock holds the booking relied on under another terms hash than the dependency names',
  'dependency.disclosure_invalid':
    "The section shown of the booking relied on is missing, isn't the one the dependency names, or doesn't hash to its terms hash",
  'dependency.does_not_fit':
    'This booking asks for more GPUs, another GPU or region, or a window outside the booking it relies on',
  'dependency.unreadable':
    "A read of the booking relied on failed, timed out or couldn't be pinned to one block, so nothing was decided",
  'dependency.stale':
    "The latest finalized block the node gave was older than the check's limit by the caller's clock, so nothing was decided",
  'dependency.required':
    'These terms name no booking they rely on, and their template commits only on a booking it relies on, such as the compute a job runs on',
  'dependency.elided':
    'The terms carry the dependencies section only as its digest, and this step needs its entries in clear',
  'dependency.unrecorded':
    'Avow holds no record of the booking relied on, so it has nothing to check the section shown against',
  'service.compute_off':
    'The compute switch in service.ts is off, so the tool layer books no compute and a quote names no booking',
  'service.over_budget':
    "The offer's rate per GPU-hour is over the compute budget in service.ts, so the tool layer didn't book it",
  'service.unknown_offer': 'No offer in the latest listing has that id, so nothing was booked',
  'service.unknown_booking': 'No compute booking this session made has that id',
  'service.quantity_unavailable':
    "The offer doesn't take that many GPUs in one booking, so nothing was booked",
  'supplier.declined':
    'The supplier declined to sign the agreement, such as for a booking over its most or past its limit of open bookings, so nothing was reserved',
  'supplier.not_accepted':
    "The supplier didn't accept the reserve by its acceptance deadline, so it goes back to the business then",
  'service.check_failed':
    "checkBeforeWork in service.ts threw, took too long or gave a verdict that doesn't read, so nothing was accepted and no work started",
  'service.cancel_late':
    'Free cancellation has ended, so the session cancels nothing and the booking stands under its terms',
  'service.cancel_declined': 'The developer declined the cancellation, so the booking stands',
  'chain.cancel_reverted': 'The lock reverted the cancellation, so the booking stands',
  'chain.report_reverted': 'The lock reverted the report, so no charge was filed',
  'service.booking_required':
    'service.ts books compute for every quote while its compute switch is on, so a quote has to name a booking',
  'sandbox.closed':
    'Sandbox registration and its faucet are switched off for now, so nothing was registered or paid',
  'sandbox.limit_reached':
    'Registering or topping up would take one of the sandbox limits past what it allows, so send it again once `retryAt` has passed',
  'sandbox.budget_spent':
    'The faucet has sent everything its total budget allows, so it registers no more businesses until Avow raises it',
  'sandbox.pool_empty':
    "The faucet's pool of test dollars can't pay another business yet, so nothing was registered",
  'sandbox.faucet_fees_low':
    "The faucet's own fees are too low to send a payout, so nothing was registered. They usually refill on their own within a few minutes, so register again then",
  'sandbox.taken':
    'The account, lock or signing key already belongs to another business or supplier Avow records',
  'sandbox.session_taken':
    'Another sandbox business already posts to this session, so start a session of your own',
  'sandbox.session_expired':
    'This session took events for a week after its first and has ended, so start a new session',
  'sandbox.session_full':
    'This session holds as many events as a session can, so start a new session',
  'sandbox.event_too_large': 'The event is larger than a session keeps, so nothing was posted',
  'sandbox.session_rate':
    'Your business is posting events faster than the sandbox allows, so send it again once `retryAt` has passed',
  'approval_request.unknown': 'No request has that id, or it belongs to another business or agent',
  'approval_request.kind_not_allowed':
    "The business doesn't let its agents ask for this kind of change, so nothing was asked",
  'approval_request.kind_unavailable':
    "Avow doesn't take requests of this kind yet, so nothing was asked",
  'approval_request.already_waiting':
    'The agent already has a different request of this kind waiting, which the answer names, so ask again once it is decided or has lapsed',
  'approval_request.asks_exhausted':
    'The agent has made as many requests today as one agent can, so ask again once `retryAt` has passed',
  'approval_request.cooling_down':
    'The administrator declined the same request recently, so the agent can ask it again once `retryAt` has passed',
  'approval_request.terms_mismatch':
    "The request's starting value isn't what the agent holds now, so nothing was asked",
  'approval_request.stale':
    'What the request would change has changed since it was asked, so it will never apply. Ask again from the authority the agent holds now',
  'approval_request.expired': 'The request lapsed before anyone decided it, so it will never apply',
  'approval_request.decided': 'The request was already decided, so this decision changes nothing',
  'approval_request.lock_unsupported':
    "The business's lock was made before this change could be guarded on it, so Avow won't take a request for it. A business on a newer lock can ask",
  'approval_request.beyond_limits':
    "The raise asks for more than the agent's other limits let it use, such as a commitment above its most reserved at once or its key's daily limit, so nothing was asked",
  'approval_request.not_landed':
    "The change hasn't landed on the chain, and the lock hasn't moved, so the request stays approved and can be sent again before its hour runs out",
  'approval_request.not_approved':
    "The request hasn't been approved, so there's no change to carry out",
  'approval_request.change_mismatch':
    'What was sent changes something other than what the request asked for, so nothing changed',
  'approval_request.cancelled':
    'The agent took the request back before anyone decided it, so it will never apply',
  'mandate_change.over_ceiling':
    'The change asks for more than a change to a mandate on this deployment may allow',
  'setup.terms_invalid':
    "The setup's mandates can't stand as they are, such as a limit of zero or an end date already past, so nothing was asked",
  'setup.over_ceiling': 'The setup asks for more than a setup on this deployment may allow',
  'setup.approval_mismatch':
    "The approval doesn't approve this setup as it was shown, so nothing was set up",
  'setup.budget_past_week':
    "The booking's reserve is released after a week, so a weekly budget can't carry it and the booking can be allowed once only",
  'setup.business_exists':
    'The account already has a business, and this approval only ever makes a new one, so nothing was set up',
  'setup.buyer_required':
    "This deployment doesn't take a setup without a buyer's mandate, so nothing was asked",
  'setup.approval_used':
    'That approval was already taken for its setup, which has ended, so it approves nothing again',
  'setup.booking_missing':
    'The setup that approval names approved no booking, so it approves no reserve',
  'setup.booking_mismatch':
    "The reserve isn't the booking the setup approved, by its terms, supplier, payee, reserve, mandate, agent or business, so the setup's approval doesn't cover it",
  'setup.booking_used':
    'The booking the setup approved was reserved once already, and its approval covers one reserve',
  'setup.booking_lapsed':
    "The setup's approval of its booking has lapsed, so it approves no reserve, and booking again takes more authority from the business's administrator",
  'firm_quote.mismatch':
    "The seller's firm quote isn't for this booking: its offer, units, price, lead time, moment, commitment, salt, terms hash, seller or buyer's key differs",
  'firm_quote.expired':
    "The seller's firm quote has stopped standing, or would outlast the booking it's for, so the seller has to be asked again",
  'firm_quote.signature_invalid':
    "The seller's firm quote or opt-in isn't signed by the seller's registered signing key, under this chain",
  'firm_quote.unavailable':
    "The seller hasn't opted in to answer firm quote asks with a signed setting Avow keeps, or this deployment carries none",
  'firm_quote.no_person_needed':
    "The buyer's mandate lets its agent make this booking without asking a person, so no seller is asked to hold its price",
  'firm_quote.already_waiting':
    'An ask from this key already waits on a seller, so a different one waits until that one is answered or lapses',
  'firm_quote.unknown':
    "Avow kept no seller's answer with this exact firm quote for this agent's key",
  'firm_quote.opt_in_stale':
    'Avow already keeps an opt-in this signing key signed at the same moment or later, so this one changes nothing',
  'seller_mandate.not_newest':
    "The seller's mandate the firm quote names isn't the newest one Avow holds for the seller's signing key",
  'setup.proof_lapsing':
    "The approval's transaction stops being good within seconds, too soon to reach Tempo, so Avow took none of it. Sign it again",
  'setup.proof_pending':
    "The setup's transaction may still land, since the chain hasn't passed the time it stays good until, so it isn't replaced yet. Try again once it has",
  'setup.proof_endless':
    "The approval's transaction isn't bound to stop being good within a minute on Tempo's expiring nonces, so it could land long after its setup ended, and Avow takes none of it. Sign it again",
  'setup.key_held':
    "The agent's key is already on the account, though Avow saw no receipt for the setup's transaction, so that transaction isn't replaced or cancelled",
  'setup.proof_landed':
    "The setup's transaction landed, or the agent's key is already on the account, so it isn't replaced",
  'setup.proof_reverted':
    "The setup's transaction landed and failed on the chain, so the agent's key isn't on the account and the setup stops there. Start it again",
  'setup.cancelled_by_person':
    'The person cancelled the setup from its page while Avow was carrying it out, once its transaction could never land, so nothing was set up. Start it again',
  'setup.moved_to_connect':
    "The person added the agent to a business they already have, so the setup made nothing and the agent's key asks that business for authority instead",
  'setup.move_unavailable':
    "The agent asked with an SDK that can't carry a setup on as connect, so the setup can't move to a business its person already has. Create the business's passkey on the setup page, or update the agent's SDK and ask again",
  'setup.join_unavailable':
    "This setup can't join a business its person already has, since its agent asked with an earlier SDK, it sells or offers no booking, or the business's lock is from before guarded changes",
  'setup.join_short':
    "The business's account holds less than the booking's reserve, so the agent didn't join it and nothing was booked",
  'setup.join_bought':
    'An agent of the business bought or asked for this, or something that may be the same, within the hour, and the approval names no answer to that, so nothing was booked',
  'setup.join_lapsed':
    "The approval ran out before its transaction reached the business's lock, so the agent joined nothing and nothing was booked",
  'setup.proof_replaced':
    "The setup's transaction isn't the one named any more, since another replaced it first, so this changes nothing",
  'setup.proposal_refreshed':
    "The agent refreshed the setup's booking with a fresh quote after the page showed it, so this approval approves nothing. Review the booking as it stands now and approve again",
  'setup.refresh_limit':
    "The setup's booking was already refreshed as many times as a setup allows, so it keeps the terms it has. Start the setup again for fresh ones",
  'setup.refresh_mismatch':
    "The refreshed booking isn't the same booking at new times: its seller, payee, commitment, offer, units, lead time, price, salt or terms differ, so nothing changed",
  'setup.refresh_unavailable':
    "The setup's booking carries no seller's firm quote, or the setup no longer waits for its person, so its booking isn't refreshed",
  'setup.refresh_stale':
    "The refresh replaces a revision of the booking that isn't the one Avow holds now, so nothing changed. Read the setup and refresh the booking it holds",
  'passkey.required':
    "A setup is approved only with a passkey assertion made for Avow's site, so a bare key's signature approves nothing",
  'passkey.type_invalid': "The passkey's answer isn't a signature it made when asked to sign in",
  'passkey.challenge_mismatch': 'The passkey signed another challenge than this approval',
  'passkey.origin_mismatch':
    "The passkey signed on another site than Avow's console, or inside another site's frame",
  'passkey.rp_id_mismatch': "The passkey was made for another site than Avow's console",
  'passkey.user_not_present': "The passkey's authenticator doesn't report anyone present",
  'passkey.user_not_verified':
    "The passkey's authenticator doesn't report verifying its user, such as with a fingerprint, face or PIN",
  'passkey.credential_mismatch':
    "Another key than the account's own signed, so it isn't the account's root key",
  'approval_request.signature_invalid':
    "The decision isn't signed by the business account's root key over this request, its terms and its expiry",
  'booking.request_invalid':
    'What the agent understood the person to ask for is incomplete, such as no GPU model, no count or a limit of zero',
  'booking.template_mismatch':
    'The quote is for another kind of commitment than the person asked for',
  'booking.model_not_accepted': "The quote's GPU model isn't one the person accepts",
  'booking.count_mismatch': 'The quote holds another number of GPUs than the person asked for',
  'booking.region_mismatch': "The quote's region isn't the one the person asked for",
  'booking.start_mismatch': "The quote's window doesn't start when the person asked",
  'booking.duration_short': "The quote's window is shorter than the person asked for",
  'booking.window_too_long':
    "The quote's window runs more than fifteen minutes longer than the person asked for, and they'd pay for all of it",
  'booking.quantity_mismatch': 'The quote takes another number of units than the person asked for',
  'booking.delivery_late': 'The quote delivers later than the person asked',
  'booking.over_unit_price':
    "The quote's rate per GPU-hour or price per unit is above what the person said they'd pay",
  'booking.over_total': "The quote's whole price is above what the person said they'd pay",
  'booking.terms_changed':
    'The terms the offer builds now differ from the ones the card showed, so the person needs a new card',
  'want.words_missing':
    "The want came without the person's request in words, so its quantity can't be checked against them",
  'want.words_unreadable':
    "The person's request in words isn't plain text on one line of at most 160 characters",
  'want.unit_missing':
    'The offer is sold by a unit of time and the want names none, so its quantity may count something other than the seller counts',
  'want.length_unclear':
    "The person's words name a length of time that can't be turned into the seller's unit",
  'want.quantity_unaccounted':
    "The want's quantity doesn't account for the person's words. It's none of their counts or totals, or it leaves out a length of time or a count they gave",
  'want.pick_unsaid':
    "The want asks the agent to pick between sellers in a way the person's words don't say",
  'want.seller_missing': "The want didn't say whether the person named a seller to buy from",
  'want.seller_unsaid':
    "The want names a seller the person's words don't, or the words name one the want leaves out",
  'want.seller_unclear':
    'More than one seller could be the one the person named, or none has that name exactly',
  'want.seller_unfound': 'The agent sees no seller by the name the person gave',
  'want.seller_no_fit': 'The seller the person named lists nothing that fits what they want',
} as const

export type ReasonCode = keyof typeof REASON_CODES

/** A reason `want` refuses a want's words with, which the SDK answers as status `restate`. */
export type WantReason = Extract<ReasonCode, `want.${string}`>

/** Every reason `want` refuses a want's words with, read from `REASON_CODES`. */
export const WANT_REASONS: readonly WantReason[] = (
  Object.keys(REASON_CODES) as ReasonCode[]
).filter((code): code is WantReason => code.startsWith('want.'))

/** Whether a string is one of the reason codes, such as one read from an answer or an error. */
export const isReasonCode = (code: string): code is ReasonCode => Object.hasOwn(REASON_CODES, code)

export function describeReason(code: ReasonCode): string {
  return REASON_CODES[code]
}

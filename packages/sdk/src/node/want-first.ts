/**
 * What every answer an agent reads before it holds authority says about a purchase, so a model
 * that starts anywhere, at status, connect or set_up_avow, takes `want` for a stated need. `want`
 * proposes the business and one booking at an agreed price together, behind one link and one
 * passkey, which a setup built by hand can't do.
 */
export const WANT_FIRST =
  "When your person says what they want to buy, call want with their words. It sets up the business and the booking together, with one link and one passkey, so don't call set_up_avow or test_sellers first."

/** What an agent waiting for its approval does next for a purchase. */
export const ONCE_CONNECTED =
  "Once connected, call want with your person's words for anything they want to buy."

/**
 * What a setup `set_up_avow` proposed adds, since it approves no booking. `want` would have
 * approved one at an agreed price with the same one link.
 */
export const SETUP_BOOKS_NOTHING =
  'This setup approves a budget and no booking. When your person asked to buy something, want would have proposed one booking at an agreed price with this same one link, so call cancel_setup and then want with their words, unless they asked for a budget with no particular purchase.'

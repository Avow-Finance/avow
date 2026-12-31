/**
 * Every place outside `held-words.ts` that says nothing is reserved or booked, with why it may say so
 * without `moneyReader`. A sentence about an order or a request that ended never belongs here: it
 * takes the money the reader found and goes through `held-words.ts`.
 */
const WHY = {
  lock: "Said from the lock's own answer, read on the way to the line",
  before: 'Said by a call that stopped before it ordered anything',
  until: 'Says what has to happen first, before anybody agreed terms or a person decided',
  rule: 'Describes how the product works, about no booking',
  other: 'About something other than what a commitment holds',
} as const

export const MONEY_SAID: Readonly<
  Record<string, { why: (typeof WHY)[keyof typeof WHY]; says: readonly string[] }>
> = {
  'node/booked-chat.ts': {
    why: WHY.lock,
    says: ["if (acceptance === 'missed') return ['Nothing is due, since nothing was booked"],
  },
  'node/booked-report.ts': {
    why: WHY.lock,
    says: ['y} Call ${tool} with order ${orderId} to carry it on, which reserves nothing'],
  },
  'node/booking-card.ts': {
    why: WHY.until,
    says: [
      'const MISSED = "The seller didn\'t accept in time, so nothing is booked and the reserve',
      "append(el('p', 'text', 'Nothing is booked",
      "append(open, stateLineOf('waiting', 'Nothing is booked",
      "change, sentence: 'Nothing is booked",
      "append(el('p', 'title', 'Nothing booked",
    ],
  },
  'node/booking-input.ts': {
    why: WHY.before,
    says: [
      'id book answered with when it asked your administrator, so nothing was booked',
      'g has to be the id a card gave, such as bk_1a2b3c4d5e6f, so nothing was booked',
    ],
  },
  'node/booking-tools.ts': {
    why: WHY.before,
    says: [
      'Nothing was booked',
      'It lapsed, was booked already or was never given, so nothing was booked',
      'Nothing was booked',
      "' : 'Nothing on this card can be booked",
    ],
  },
  'node/booking-words.ts': {
    why: WHY.until,
    says: [
      "re a booking this size, and this one wasn't put to them, so nothing was booked",
      'Nothing is booked',
      'Nothing is booked',
    ],
  },
  'node/commitments-answers.ts': {
    why: WHY.lock,
    says: [
      "? 'Nothing this agent booked",
      'Nothing this agent booked',
      ": 'Nothing this agent booked",
    ],
  },
  'node/commitments-rows.ts': {
    why: WHY.lock,
    says: ['return "The lock holds nothing'],
  },
  'node/connected-tools.ts': {
    why: WHY.rule,
    says: ['Nothing is booked', 'Nothing is booked'],
  },
  'node/first-run.ts': {
    why: WHY.rule,
    says: ['Every firm offer costs more than that, so your agent books nothing'],
  },
  'node/help.ts': {
    why: WHY.rule,
    says: ['books nothing'],
  },
  'node/listen.ts': {
    why: WHY.until,
    says: [
      "r waits', 'orders wait')} for a quote, and each lapses with nothing reserved",
      '${id}: lapsed or was withdrawn while the ask waited, so nothing was booked',
    ],
  },
  'node/loop.ts': {
    why: WHY.lock,
    says: ['the lock holds nothing', "? ['The run booked nothing, so nothing is held"],
  },
  'node/mailbox.ts': {
    why: WHY.until,
    says: ['Nothing is reserved'],
  },
  'node/mcp-agent.ts': {
    why: WHY.before,
    says: [
      'Nothing is booked',
      'Nothing was booked',
      'Nothing was booked',
      "${hours} hour${hours === 1 ? '' : 's'} would pass now, and nothing was booked",
      'Nothing was booked',
      'Nothing is booked',
    ],
  },
  'node/mcp-auctions.ts': {
    why: WHY.until,
    says: [
      'Posting checks no mandate and reserves nothing',
      'A bid reserves nothing',
      "'Nothing is reserved",
      "'It reserves nothing",
      'Nothing counts as booked',
    ],
  },
  'node/mcp-commitments.ts': {
    why: WHY.rule,
    says: ["An order still waiting on its seller's quote has reserved nothing"],
  },
  'node/mcp-held.ts': {
    why: WHY.until,
    says: ["xt: 'The seller is still being asked to hold its price, and nothing is booked"],
  },
  'node/mcp-tools.ts': {
    why: WHY.rule,
    says: [
      'It books nothing',
      'with the count and hours they said, and no reserve: it then books nothing',
      'a booking, confirming asks them about that one booking and books nothing',
      'It sends the order with nothing reserved',
    ],
  },
  'node/mcp-want.ts': {
    why: WHY.rule,
    says: [
      'An answer to a new want that books nothing',
      'It answers restate and books nothing',
      'When your mandate refuses every fit, it books nothing',
      'It books nothing',
      'Nothing waits to be booked',
    ],
  },
  'node/person-words.ts': {
    why: WHY.until,
    says: ['Nothing is booked'],
  },
  'node/sell-loop.ts': {
    why: WHY.other,
    says: ['${where}, and your business reserved nothing'],
  },
  'node/services.ts': {
    why: WHY.until,
    says: [
      'Nothing is reserved',
      "quote ? 'no reserve reported' : 'nothing reserved",
      'Nothing is reserved',
    ],
  },
  'node/set-up.ts': {
    why: WHY.other,
    says: ['Avow is carrying the setup out, and the agent holds nothing'],
  },
  'node/thread-tools.ts': {
    why: WHY.until,
    says: ['Nothing is reserved', '${stands(order)} Nothing is reserved'],
  },
  'node/try-ask.ts': {
    why: WHY.before,
    says: [
      'Declining stops the scenario with nothing booked',
      'Nothing was booked',
      'state}, so nothing changed and the scenario stops with nothing more booked',
    ],
  },
  'node/try-limits.ts': {
    why: WHY.before,
    says: [
      'only for changes to the mandate, never for one booking, so nothing was booked',
      'Nothing was booked',
      'andate hands this booking to your administrator as well, so nothing was booked',
    ],
  },
  'node/unheard-want.ts': {
    why: WHY.before,
    says: [
      "This want's setup is on its way to Avow, so nothing was withdrawn or booked",
      'Nothing was booked',
    ],
  },
  'node/want-bargain.ts': {
    why: WHY.until,
    says: ['quantity))}, and reserves nothing'],
  },
  'node/want-command.ts': {
    why: WHY.other,
    says: ['Avow is carrying the setup out, and the agent holds nothing'],
  },
  'node/want-setup.ts': {
    why: WHY.before,
    says: [
      'Nothing was booked',
      "ed price is a firm quote the'} seller's agent signed, which reserves nothing",
      'Nothing is booked',
      'Nothing was booked',
      'Nothing was booked',
      'Nothing was booked',
      'Nothing was booked',
      'item)}, and nothing was booked',
      'This agent holds no authority and booked nothing',
      '${why} Nothing was booked',
      'offsetMinutes)}, which has passed, so nothing was booked',
      ": ' Your person sees the booking on the page, and nothing is booked",
      'No want waits here, so this call booked nothing',
    ],
  },
  'node/want-tender.ts': {
    why: WHY.until,
    says: [
      'Nothing is reserved',
      'offsetMinutes)}, and nothing is shown or reserved',
      'Nothing was ordered or reserved',
    ],
  },
  'node/want-words.ts': {
    why: WHY.before,
    says: [
      'Nothing was booked',
      'they said it, or nobody named when they named no one, since nothing was booked',
      'Nothing was booked',
      'Nothing was booked',
    ],
  },
  'node/want.ts': {
    why: WHY.before,
    says: [
      'One thing to add, and nothing was booked',
      'Nothing was booked',
      'Nothing was booked',
      "_REFUSE = \"This agent's limits don't allow this booking, so nothing was booked",
      "'You approved one booking, and this would be another, so nothing was booked",
      "efore this booking would, and its key can't last longer, so nothing was booked",
      '"This app\'s connection ends before this booking would, so nothing was booked',
      "\"This app's limits don't allow this booking, so nothing was booked",
      '"This booking can\'t go ahead now, so nothing was booked',
      'Nothing was booked',
    ],
  },
  'sandbox/agent.ts': {
    why: WHY.before,
    says: [
      'The mandate asks the administrator before this booking, so nothing was booked',
      "Request ${requestId} doesn't ask about a booking, so nothing was booked",
      'ooking under the mandate your agent holds now, so this call booked nothing',
      'This folder holds no booking for request ${requestId}, so nothing was booked',
    ],
  },
  'sandbox/cancellation.ts': {
    why: WHY.other,
    says: [
      'If the seller reports nothing, the whole ${reserve',
      'The terms set no late-cancellation charge, so it costs nothing from the reserve',
    ],
  },
  'sandbox/dropped.ts': {
    why: WHY.lock,
    says: ["at === 'nothing') return 'Your lock holds nothing"],
  },
  'sandbox/intents.ts': {
    why: WHY.lock,
    says: ["${did('ordered')}, and its reserve never landed, so nothing was booked"],
  },
  'sandbox/landed-reserve.ts': {
    why: WHY.lock,
    says: ['rve landed, so carry the order on to report it again, which reserves nothing'],
  },
  'sandbox/loop.ts': {
    why: WHY.before,
    says: [
      'opens}-second late window, so the run books nothing',
      'reserve} booking, and this run asks nobody, so it books nothing',
    ],
  },
  'sandbox/services.ts': {
    why: WHY.lock,
    says: ['The lock shows nothing reserved'],
  },
  'sandbox/shared.ts': {
    why: WHY.lock,
    says: ["none: () => 'The lock holds nothing"],
  },
  'sandbox/want-pick.ts': {
    why: WHY.before,
    says: ['Nothing was booked'],
  },
  'sandbox/want-quantity.ts': {
    why: WHY.before,
    says: ["const NOTHING_SENT = 'Nothing was booked"],
  },
  'sandbox/want-seller.ts': {
    why: WHY.before,
    says: ["const NOTHING = 'Nothing was booked", '${NOTHING}, and nobody else was booked'],
  },
  'sandbox/want-setup.ts': {
    why: WHY.before,
    says: [
      'setup for a want from this folder is on its way to Avow, so nothing was sent, withdrawn or booked',
    ],
  },
  'session/scripted.ts': {
    why: WHY.before,
    says: ['I booked nothing'],
  },
}

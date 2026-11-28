/**
 * The card a client that renders MCP Apps shows when the model calls `book` with what a person
 * asked for, and again with `confirm_booking`'s answer. It shows the request as the agent
 * understood it, then each quote that fits, best first, with the rows that differ between them
 * marked, and a Confirm button for each that books exactly that quote through `confirm_booking`.
 * The card signs nothing. A tap reaches the server as a tool call the model could make too, so it
 * says on every card that the agent asks before booking and that Avow does not check it.
 */

import { CARD_MIME, cardPage } from './card-frame.js'

/** The address `book` and `confirm_booking` name for the card. */
export const BOOKING_CARD_URI = 'ui://avow-sandbox/booking'

/** The type an MCP Apps client expects of a card. */
export const BOOKING_CARD_MIME = CARD_MIME

const STYLE = `
.section { margin-top: 14px; }
.label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
.rows { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin-top: 6px; }
.rows dt { color: var(--muted); }
.rows dd { margin: 0; overflow-wrap: anywhere; }
.differs { font-weight: 600; }
.option { border: 1px solid color-mix(in srgb, var(--muted) 35%, transparent); border-radius: 12px; padding: 12px 14px; margin-top: 10px; }
.note { color: var(--muted); margin-top: 12px; font-size: 13px; }
button[disabled] { opacity: 0.55; cursor: default; }
`

// The booking card's own part of the page. The frame gives it root, send, notify, el and resize.
const SCRIPT = `
let card = null;
let busy = false;
// An order's states, as the card says them.
const ORDER_WORDS = {
  requested: 'Sent, waiting for the seller to quote',
  quoted: 'Quoted, being checked and funded',
  reserved: 'Reserve funded, waiting for the seller to accept',
  accepted: 'Accepted on the lock',
  expired: 'Lapsed, so nothing is owed',
  declined: 'Declined by the seller',
  withdrawn: 'Withdrawn',
};

function rows(list) {
  const dl = el('dl', 'rows');
  for (const row of list) {
    dl.append(el('dt', '', row.label), el('dd', row.differs ? 'differs' : '', row.value));
  }
  return dl;
}

async function confirm(choice) {
  if (busy || !card) return;
  busy = true;
  for (const b of root.querySelectorAll('button')) b.disabled = true;
  root.append(el('p', 'state waiting', 'Booking option ' + choice + ' as you confirmed'));
  resize();
  try {
    const result = await send('tools/call', { name: 'confirm_booking', arguments: { pending: card.pending, choice } });
    render(result && result.structuredContent);
  } catch {
    busy = false;
    render(card);
  }
}

function renderCard(c) {
  card = c;
  busy = false;
  const many = c.options.length > 1;
  root.append(el('p', 'title', many ? 'Choose one to book' : 'Confirm this booking'));
  root.append(el('p', 'text', 'Nothing is booked until you confirm. This stands until ' + c.expires.local + '.'));
  const asked = el('div', 'section');
  asked.append(el('p', 'label', 'What you asked for'), rows(c.asked));
  root.append(asked);
  for (const o of c.options) {
    const box = el('div', 'option');
    box.append(el('p', 'label', many ? 'Option ' + o.choice : 'The quote'), rows(o.rows));
    const actions = el('div', 'actions');
    if (!o.passes) {
      actions.append(el('p', 'text failed', o.refusal.sentence));
    } else {
      const b = el('button', '', many ? 'Confirm option ' + o.choice : 'Confirm');
      b.type = 'button';
      b.addEventListener('click', () => confirm(o.choice));
      actions.append(b);
    }
    box.append(actions);
    root.append(box);
  }
  root.append(el('p', 'note', c.enforcement));
}

function render(c) {
  if (!c || !c.status) return;
  root.replaceChildren();
  if (c.status === 'needs_confirmation' || c.status === 'needs_choice') {
    renderCard(c);
  } else if (c.status === 'committed') {
    card = null;
    root.append(el('p', 'title', 'Booked'));
    if (c.startAt) root.append(el('p', 'text', 'Starts ' + c.startAt.local + ', which is ' + c.startAt.utc + '.'));
    root.append(el('p', 'text', 'Anyone can check the commitment at ' + c.link));
    root.append(stateLineOf('done', 'Reserve funded in your business lock'));
  } else if (c.status === 'expired') {
    card = null;
    root.append(el('p', 'title', 'Nothing booked'), el('p', 'text', 'This card lapsed or was used. Ask your agent for a new one.'));
  } else if (typeof c.order === 'string') {
    // An order's own answer, after a Confirm or when the agent reads where it stands.
    card = null;
    const words = ORDER_WORDS[c.status] || 'Where it stands: ' + c.status;
    root.append(el('p', 'title', 'Order for ' + c.quantity + ' of ' + JSON.stringify(c.item)), el('p', 'text', words));
    if (c.link) root.append(el('p', 'text', 'Anyone can check the commitment at ' + c.link));
  } else if (c.status === 'no_fit') {
    const by = c.fitting > 0 && c.refusedBy ? c.refusedBy.by : null;
    const what = c.what || 'booked';
    root.append(
      el('p', 'title', by ? 'Refused by ' + by : 'Nothing fits'),
      el('p', 'text', by
        ? by.charAt(0).toUpperCase() + by.slice(1) + ' refuses every offer that fits what you asked for, so nothing was ' + what + '.'
        : 'No offer carries out what you asked for, so nothing was ' + what + '.'),
    );
  } else if (c.cardStands && card) {
    // Refused before anything was signed, so the card stays, with the refusal above it.
    renderCard(card);
    root.prepend(el('p', 'text failed', c.sentence || c.code));
  } else {
    card = null;
    root.append(el('p', 'title', 'Not booked'), el('p', 'text failed', c.sentence || c.code || c.status));
  }
  resize();
}

function stateLineOf(kind, words) {
  const line = el('p', 'state ' + kind);
  line.append(el('span', 'dot'), el('span', '', words));
  return line;
}
`

/** The card's page, one self-contained file with no outside scripts, styles or fonts. */
export function bookingCardHtml(): string {
  return cardPage({
    title: 'Avow booking',
    app: 'avow-sandbox-booking',
    style: STYLE,
    script: SCRIPT,
  })
}

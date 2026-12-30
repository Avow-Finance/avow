/**
 * The card a client that renders MCP Apps shows when the model calls `book` with what a person
 * asked for, and again with `confirm_booking`'s answer. It shows the request as the agent
 * understood it, then each quote that fits, best first, with the rows that differ between them
 * marked, and a Confirm button for each that books exactly that quote through `confirm_booking`.
 * The card signs nothing. A tap reaches the server as a tool call the model could make too, so it
 * says on every card that the agent asks before booking and that Avow does not check it.
 *
 * When the mandate asks the administrator before a booking, a Confirm asks them about that one
 * booking. The card then shows the booking as they will see it, a "Review on Avow" button that
 * opens the request's signing page, and reads `request_status` every few seconds. Once the request
 * is approved it offers to book, through `confirm_booking` with the request's id.
 */

import { ASKS_ADMINISTRATOR } from './booking-words.js'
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
.address { overflow-wrap: anywhere; }
button.link { background: none; color: var(--accent); padding: 0; text-decoration: underline; }
button[disabled] { opacity: 0.55; cursor: default; }
`

// The booking card's own part of the page. The frame gives it root, send, notify, el and resize.
const SCRIPT = `
const ASKS_ADMINISTRATOR = ${JSON.stringify(ASKS_ADMINISTRATOR)};
let card = null;
let busy = false;
let waiting = null;
let timer = null;
const REFRESH_MS = 4000;
// An order's states, as the card says them.
const ORDER_WORDS = {
  requested: 'Sent, waiting for the seller to quote',
  quoted: 'Quoted, being checked and funded',
  reserved: 'Reserve funded, waiting for the seller to accept',
  accepted: 'Booked',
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

const MISSED = "The seller didn't accept in time, so nothing is booked and the reserve goes back to your business";

// Dollars as a person reads them, such as $748.80.
const usd = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(n);

// A link by a short label. The client opens it, and shows the address only when it can't.
function linkTo(label, url) {
  const actions = el('div', 'actions');
  const open = el('button', 'link', label);
  open.type = 'button';
  open.addEventListener('click', () =>
    send('ui/open-link', { url }).then((r) => { if (r && r.isError) throw r; }).catch(() => {
      open.replaceWith(el('p', 'text address', label + ': ' + url));
      resize();
    }));
  actions.append(open);
  return actions;
}

// Where an order stands. It reads as booked only once the seller's acceptance is on the lock.
function renderOrder(c) {
  const seller = c.sellerShown;
  const booked = c.status === 'accepted';
  const missed = c.acceptance === 'missed';
  const what = c.quantity + ' of ' + JSON.stringify(c.item);
  const words = missed
    ? MISSED
    : ORDER_WORDS[c.status] || 'Where it stands: ' + c.status;
  root.append(el('p', 'title', booked && seller ? 'Booked with ' + seller.said : booked ? 'Booked' : 'Order for ' + what));
  if (!booked) root.append(el('p', 'text', words));
  const facts = [];
  if (booked) facts.push({ label: 'What', value: what });
  if (typeof c.price === 'number') facts.push({ label: 'Price', value: usd(c.price) });
  if (seller) facts.push({ label: 'Seller', value: seller.said + ' (' + seller.label + ')' });
  if (facts.length > 0) root.append(rows(facts));
  if (c.receipt) root.append(linkTo('See the receipt', c.receipt));
  else if (c.link) root.append(linkTo('Check this booking', c.link));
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
      if (o.needsAdministrator) actions.append(el('p', 'text', ASKS_ADMINISTRATOR));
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

// A booking that waits on the administrator, as book's answer or request_status gives it.
function renderWaiting(w) {
  waiting = w;
  card = null;
  const at = w.state;
  root.append(el('p', 'title', at === 'approved' ? 'Approved by your administrator' : at === 'waiting' ? 'Waiting for your administrator' : 'Not booked'));
  if (w.sentence) root.append(el('p', 'text', w.sentence));
  if (w.change && w.change.rows) {
    const box = el('div', 'section');
    box.append(el('p', 'label', w.change.title || 'The booking'), rows(w.change.rows));
    root.append(box);
  }
  const actions = el('div', 'actions');
  if (at === 'waiting') {
    const open = el('button', '', 'Review on Avow');
    open.type = 'button';
    open.addEventListener('click', () => send('ui/open-link', { url: w.link }).catch(() => {}));
    actions.append(open, stateLineOf('waiting', 'Nothing is booked until your administrator approves'));
  } else if (at === 'approved') {
    const b = el('button', '', 'Book it');
    b.type = 'button';
    b.addEventListener('click', () => bookApproved(w.id));
    actions.append(b);
  }
  root.append(actions);
  watch();
}

async function bookApproved(id) {
  if (busy) return;
  busy = true;
  for (const b of root.querySelectorAll('button')) b.disabled = true;
  try {
    const result = await send('tools/call', { name: 'confirm_booking', arguments: { request: id } });
    stop();
    render(result && result.structuredContent);
  } catch {
    busy = false;
  }
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function watch() {
  if (!waiting || (waiting.state !== 'waiting' && waiting.state !== 'approved')) return stop();
  if (timer) return;
  timer = setInterval(async () => {
    if (busy || !waiting) return;
    try {
      const result = await send('tools/call', { name: 'request_status', arguments: { id: waiting.id } });
      const c = result && result.structuredContent;
      if (c && c.kind === 'booking' && c.state !== waiting.state) render(c);
    } catch {}
  }, REFRESH_MS);
}

function render(c) {
  if (!c) return;
  // request_status answers with the request's facts, which carry its kind and no status.
  if (c.kind === 'booking' && c.id) {
    root.replaceChildren();
    busy = false;
    renderWaiting({ id: c.id, state: c.state, link: c.link, change: c.change, sentence: c.sentence });
    resize();
    return;
  }
  if (!c.status) return;
  root.replaceChildren();
  if (c.status === 'needs_administrator') {
    renderWaiting({ id: c.request, state: c.state, link: c.link, change: c.change, sentence: 'Nothing is booked yet. Your mandate asks your administrator before this booking. Their approval is for this one booking only and changes none of your limits.' });
  } else if (c.status === 'needs_confirmation' || c.status === 'needs_choice') {
    renderCard(c);
  } else if (c.status === 'committed') {
    card = null;
    const booked = c.acceptance === 'accepted';
    const missed = c.acceptance === 'missed';
    root.append(el('p', 'title', booked ? 'Booked' : missed ? 'Not booked' : 'Reserved, waiting for the seller to accept'));
    if (missed) root.append(el('p', 'text', MISSED));
    if (c.seller) root.append(el('p', 'text', 'With ' + c.seller));
    if (c.startAt) root.append(el('p', 'text', 'Starts ' + c.startAt.local + ', which is ' + c.startAt.utc + '.'));
    if (c.receipt || c.link) root.append(linkTo(c.receipt ? 'See the receipt' : 'Check this booking', c.receipt || c.link));
    if (!missed) root.append(stateLineOf('done', 'Reserve funded in your business lock'));
  } else if (c.status === 'expired') {
    card = null;
    root.append(el('p', 'title', 'Nothing booked'), el('p', 'text', 'This card lapsed or was used. Ask your agent for a new one.'));
  } else if (typeof c.order === 'string') {
    // An order's own answer, after a Confirm or when the agent reads where it stands.
    card = null;
    renderOrder(c);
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

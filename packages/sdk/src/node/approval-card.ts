/**
 * The card a client that renders MCP Apps shows when the model calls `connect`, `request_change`,
 * `request_seller_mandate` or `request_sale_approval`. For a connection it shows the agent's name, its pairing code and a
 * button that opens the approval link. For a change it shows each value as it stands now beside
 * the value asked for, and a button that opens the request's signing page. When Avow takes no ask
 * of that kind yet, it shows Avow's notice and that nothing was asked. Only the administrator's
 * passkey approves either, on Avow's page. While a request is open the card asks `status` or
 * `request_status` every few seconds and changes on its own. The card signs nothing and holds no
 * key, and a client that renders no card still gets the same text and link.
 */

import { CARD_MIME, cardPage } from './card-frame.js'

/** The address the `connect` tool names for its card. */
export const APPROVAL_CARD_URI = 'ui://avow-sandbox/approval'

/** The type an MCP Apps client expects of a card. */
export const APPROVAL_CARD_MIME = CARD_MIME

/** How often the card asks where the request stands while it waits, in milliseconds. */
const REFRESH_MS = 4000

// The approval card's own part of the page. The frame gives it root, send, notify, el and resize.
const SCRIPT = `
const REFRESH_MS = ${REFRESH_MS};
let state = null;
let timer = null;
onTeardown = () => { if (timer) clearInterval(timer); };

function day(seconds) {
  return new Date(seconds * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
function stateLine(kind, words) {
  const line = el('p', 'state ' + kind);
  line.append(el('span', 'dot'), el('span', '', words));
  return line;
}

// A request the card shows waiting only moves forward: approved, connected, failed or lapsed. A
// status that knows less, such as from a server that hasn't picked the request up yet, changes
// nothing on the card.
const FORWARD = ['waiting', 'enrolling', 'connected', 'failed'];

// A change request moves on its own until it settles. These are the states it can still leave.
const REQUEST_OPEN = ['waiting', 'approved', 'executing'];
const REQUEST_STATES = {
  approved: ['waiting', 'Approved, waiting for the change to land'],
  executing: ['waiting', 'Landing'],
  active: ['done', 'Active, so your agent can use it'],
  declined: ['failed', 'Declined, so nothing changed'],
  expired: ['failed', 'Lapsed, so nothing changed'],
  stale: ['failed', 'Out of date, so it can never apply'],
  failed: ['failed', "Didn't land, so nothing changed"],
};

// One sale changes no limit. It can be made while approved, once, and is active once made.
const SALE_STATES = {
  approved: ['done', 'Approved, so this one sale can be made'],
  active: ['done', 'Made, so the approval is used up'],
  declined: ['failed', 'Declined'],
  expired: ['failed', 'Lapsed, so it needs asking for again'],
  stale: ['failed', 'Out of date, so it can never be used'],
};

function renderRequest(c) {
  root.append(el('p', 'title', c.change.title));
  for (const row of c.change.rows) {
    // A request that changes nothing that stood before states each fact once.
    const words = 'value' in row ? row.value : row.before + ' now, ' + row.after + ' if approved';
    root.append(el('p', 'text', row.label + ': ' + words));
  }
  if (c.state === 'waiting') {
    root.append(el('p', 'text', 'Only your administrator\\'s passkey approves, on Avow. The link grants nothing by itself.'));
    const actions = el('div', 'actions');
    const open = el('button', '', 'Review on Avow');
    open.type = 'button';
    open.addEventListener('click', () => send('ui/open-link', { url: c.link }).catch(() => {}));
    actions.append(open, stateLine('waiting', 'Waiting for your administrator until ' + day(c.expiresAt)));
    root.append(actions);
  } else {
    const shown = (c.kind === 'sale' ? SALE_STATES : REQUEST_STATES)[c.state] || ['waiting', c.state];
    root.append(stateLine(shown[0], shown[1]));
  }
}

function render(c) {
  if (c && c.asked === false) {
    // Nothing was asked, so there's no request to show or to watch.
    state = c;
    root.replaceChildren(el('p', 'title', 'Not asked'), el('p', 'text', c.notice));
    resize();
    return;
  }
  if (c && c.id && c.change) {
    // A card shows one request, and a reading of another changes nothing on it.
    if (state && state.id && state.id !== c.id) return;
    state = c;
    root.replaceChildren();
    renderRequest(c);
    resize();
    watch();
    return;
  }
  if (state && state.at === 'waiting' && c && !FORWARD.includes(c.at)) return;
  state = c;
  root.replaceChildren();
  if (!c || !c.at) return;
  if (c.at === 'waiting') {
    root.append(
      el('p', 'title', c.shownLabel + ' asks for authority'),
      el('p', 'text', (c.businessId ? '' : 'Sign in, or set up your business, then approve. ') + 'Approve only if Avow shows this code. The link grants nothing by itself, and only your administrator\\'s passkey approves.'),
      el('p', 'code', c.pairingCode),
    );
    const actions = el('div', 'actions');
    const open = el('button', '', 'Review on Avow');
    open.type = 'button';
    open.addEventListener('click', () => send('ui/open-link', { url: c.link }).catch(() => {}));
    actions.append(open, stateLine('waiting', 'Waiting for approval until ' + day(c.expiresAt)));
    root.append(actions);
  } else if (c.at === 'enrolling') {
    root.append(el('p', 'title', 'Approved'), stateLine('waiting', 'Picking up its authority from Avow'));
  } else if (c.at === 'connected') {
    root.append(
      el('p', 'title', 'Connected'),
      el('p', 'text', (c.onlySells ? 'It can sell for ' + c.businessId + ', and can\\'t buy anything, until ' : 'It can commit for ' + c.businessId + ' within the limits your administrator set, until ') + day(c.expiry) + '.'),
      stateLine('done', 'Approved'),
    );
  } else if (c.at === 'failed') {
    root.append(el('p', 'title', 'Not connected'), el('p', 'text failed', c.reason));
  } else {
    root.append(el('p', 'title', 'Not connected yet'), el('p', 'text', 'Ask your agent to connect to your Avow business.'));
  }
  resize();
  watch();
}

function watch() {
  const live = state && (state.id
    ? REQUEST_OPEN.includes(state.state)
    : state.at === 'waiting' || state.at === 'enrolling');
  if (live && !timer) {
    timer = setInterval(async () => {
      try {
        const call = state.id
          ? { name: 'request_status', arguments: { id: state.id } }
          : { name: 'status', arguments: {} };
        const result = await send('tools/call', call);
        if (result && result.structuredContent) render(result.structuredContent);
      } catch {}
    }, REFRESH_MS);
  } else if (!live && timer) {
    clearInterval(timer);
    timer = null;
  }
}
`

/** The card's page, one self-contained file with no outside scripts, styles or fonts. */
export function approvalCardHtml(): string {
  return cardPage({
    title: 'Avow approval',
    app: 'avow-sandbox-approval',
    style: '',
    script: SCRIPT,
  })
}

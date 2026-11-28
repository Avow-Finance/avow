/**
 * What every card the MCP server serves shares: the look, and the bridge a card in a client's
 * sandboxed frame speaks to the client over, the MCP Apps dialect of JSON-RPC over postMessage. A
 * card's own script defines `render(structuredContent)` and may set `onTeardown`. Every value a
 * card shows goes in as text, never as markup, and a card loads nothing from anywhere.
 */

/** The type an MCP Apps client expects of a card. */
export const CARD_MIME = 'text/html;profile=mcp-app'

const STYLE = `
:root {
  --bg: var(--color-background-primary, #ffffff);
  --fg: var(--color-text-primary, #16151a);
  --muted: var(--color-text-secondary, #67646f);
  --accent: #7856f0;
  --accent-fg: #ffffff;
  --done: var(--color-text-success, #1a7f4b);
  --danger: var(--color-text-danger, #b42318);
  color-scheme: light;
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #17161b);
  --fg: var(--color-text-primary, #f2f1f5);
  --muted: var(--color-text-secondary, #a19eaa);
  --accent: #9a80f5;
  --accent-fg: #ffffff;
  --done: var(--color-text-success, #4cc38a);
  --danger: var(--color-text-danger, #f97066);
  color-scheme: dark;
}
* { box-sizing: border-box; margin: 0; }
body {
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.45 var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  padding: 18px 20px;
}
.title { font-size: 15px; font-weight: 600; }
.text { color: var(--muted); margin-top: 4px; }
.code {
  font: 600 28px/1.1 var(--font-mono, ui-monospace, Menlo, monospace);
  letter-spacing: 0.06em;
  margin-top: 14px;
}
.actions { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 16px; }
button {
  font: inherit; font-weight: 600; border: 0; cursor: pointer;
  background: var(--accent); color: var(--accent-fg);
  padding: 9px 16px; border-radius: 10px;
}
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.state { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
.waiting .dot { animation: pulse 1.6s ease-in-out infinite; }
.done { color: var(--done); }
.done .dot { background: var(--done); }
.failed { color: var(--danger); }
@keyframes pulse { 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) { .waiting .dot { animation: none; } }
`

const BRIDGE_START = `
const root = document.getElementById('card');
let next = 1;
const pending = new Map();
let onTeardown = () => {};

function send(method, params) {
  const id = next++;
  window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
function notify(method, params) {
  window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
}
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function resize() {
  // The body's own height, which shrinks with its content, unlike the frame's.
  notify('ui/notifications/size-changed', { height: Math.ceil(document.body.getBoundingClientRect().height) });
}
`

const bridgeEnd = (app: string) => `
function theme(context) {
  if (!context) return;
  if (context.theme) document.documentElement.dataset.theme = context.theme;
  const vars = context.styles && context.styles.variables;
  if (vars) for (const [key, value] of Object.entries(vars)) if (value) document.documentElement.style.setProperty(key, value);
}

window.addEventListener('message', (event) => {
  // Only the client that framed the card speaks to it.
  if (event.source !== window.parent) return;
  const m = event.data;
  if (!m || m.jsonrpc !== '2.0') return;
  if (m.id !== undefined && pending.has(m.id) && !m.method) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(m.error); else p.resolve(m.result);
    return;
  }
  if (m.method === 'ui/notifications/tool-result') render(m.params && m.params.structuredContent);
  else if (m.method === 'ui/notifications/host-context-changed') theme(m.params);
  else if (m.method === 'ui/resource-teardown') {
    onTeardown();
    window.parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
  }
});

send('ui/initialize', {
  appInfo: { name: '${app}', version: '1' },
  appCapabilities: {},
  protocolVersion: '2026-01-26',
}).then((result) => {
  theme(result && result.hostContext);
  notify('ui/notifications/initialized', {});
}).catch(() => {});
`

/** A card's page, one self-contained file, from its own styles and script. */
export function cardPage(c: { title: string; app: string; style: string; script: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${c.title}</title>
<style>${STYLE}${c.style}</style>
</head>
<body>
<main id="card" aria-live="polite"></main>
<script>${BRIDGE_START}${c.script}${bridgeEnd(c.app)}</script>
</body>
</html>`
}

import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { bookingCardHtml } from './booking-card.js'

/** Just enough of a page for the card's script to write itself into. */
class FakeNode {
  className = ''
  own = ''
  type = ''
  disabled = false
  children: FakeNode[] = []
  parent: FakeNode | null = null
  clicks: (() => void)[] = []
  readonly tag: string
  constructor(tag: string) {
    this.tag = tag
  }
  set textContent(text: string) {
    this.own = text
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('\n')
  }
  append(...nodes: FakeNode[]) {
    for (const n of nodes) n.parent = this
    this.children.push(...nodes)
  }
  prepend(...nodes: FakeNode[]) {
    this.children.unshift(...nodes)
  }
  replaceChildren() {
    this.children = []
  }
  replaceWith(node: FakeNode) {
    if (!this.parent) return
    this.parent.children = this.parent.children.map((c) => (c === this ? node : c))
  }
  addEventListener(_: string, run: () => void) {
    this.clicks.push(run)
  }
  getBoundingClientRect() {
    return { height: 1 }
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())]
  }
}

interface Posted {
  id?: number
  method: string
  params: { url?: string }
}

/** The card in a client, given one tool answer's facts. */
function card(facts: Record<string, unknown>) {
  const root = new FakeNode('main')
  const posted: Posted[] = []
  let hear: (event: unknown) => void = () => {}
  const parent = { postMessage: (m: Posted) => posted.push(m) }
  const page = bookingCardHtml()
  const script = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'))
  runInNewContext(script, {
    document: {
      getElementById: () => root,
      createElement: (tag: string) => new FakeNode(tag),
      body: root,
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
    },
    window: { parent, addEventListener: (_: string, run: typeof hear) => (hear = run) },
    setInterval,
    clearInterval,
  })
  const from = (data: unknown) => hear({ source: parent, data })
  from({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { structuredContent: facts },
  })
  return { root, posted, from, link: () => root.all().find((n) => n.className === 'link') }
}

const RECEIPT = `https://example.test/#receipt=${'a'.repeat(400)}`
const order = {
  order: 'ab'.repeat(16),
  status: 'accepted',
  acceptance: 'accepted',
  item: 'H100 hour',
  quantity: 384,
  price: 748.8,
  receipt: RECEIPT,
  link: `https://example.test/#verify=${'b'.repeat(400)}`,
  sellerShown: { said: '"Hillside GPU"', label: 'sandbox business, not verified' },
}

describe('the booking card once an order is funded', () => {
  it('says whom it booked with, the price and a short link, and no address', () => {
    const { root, posted, link } = card(order)
    const text = root.textContent
    expect(root.children[0]?.textContent).toBe('Booked with "Hillside GPU"')
    expect(text).toContain('$748.80')
    expect(text).toContain('384 of "H100 hour"')
    expect(text).toContain('"Hillside GPU" (sandbox business, not verified)')
    expect(text).toContain('See the receipt')
    expect(text).not.toMatch(/https:|on the lock|commitment/)
    link()?.clicks[0]?.()
    expect(posted.at(-1)).toMatchObject({ method: 'ui/open-link', params: { url: RECEIPT } })
  })

  it('shows the address, wrapped, only when the client opens no links', async () => {
    const { root, posted, from, link } = card(order)
    link()?.clicks[0]?.()
    from({ jsonrpc: '2.0', id: posted.at(-1)?.id, error: { code: -32601, message: 'No' } })
    await new Promise((done) => setTimeout(done, 0))
    const shown = root.all().find((n) => n.className === 'text address')
    expect(shown?.textContent).toBe(`See the receipt: ${RECEIPT}`)
  })

  it('never says booked while the seller is awaited, or once it missed its time', () => {
    const waits = card({ ...order, status: 'reserved', acceptance: 'awaited' }).root.textContent
    expect(waits).toContain('waiting for the seller to accept')
    expect(waits).toContain('"Hillside GPU"')
    expect(waits).not.toMatch(/Booked/)
    const missed = card({ ...order, status: 'reserved', acceptance: 'missed' }).root.textContent
    expect(missed).toContain('nothing is booked and the reserve goes back to your business')
    expect(missed).not.toMatch(/Booked|waiting/)
    const late = card({ status: 'committed', acceptance: 'missed', seller: 'a seller' }).root
    expect(late.textContent).toContain('Not booked')
    expect(late.textContent).toContain('the reserve goes back to your business')
    expect(late.textContent).not.toMatch(/waiting|Reserve funded|Booked/)
    const gpu = { status: 'committed', acceptance: 'awaited', seller: 'a seller', receipt: RECEIPT }
    const reserved = card(gpu).root.textContent
    expect(reserved).toContain('Reserved, waiting for the seller to accept')
    expect(reserved).not.toMatch(/Booked|https:/)
  })
})

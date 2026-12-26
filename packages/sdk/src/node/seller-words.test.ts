import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  dollars,
  jobOfferTerms,
  SANDBOX_PATHS,
  type ServiceOfferVersion,
  type ServiceOrder,
  serviceOfferTerms,
  shownJson,
  shownText,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { saleWords } from '../sandbox/sale-words.js'
import { sellerMandateWords } from '../sandbox/seller-mandate-words.js'
import { json, wire } from '../test/agent-folder.js'
import { everyTool, ORDER } from '../test/every-tool.js'
import { listedArchiveJob } from '../test/offer-search.js'
import { rendered } from '../test/rendered.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { BUYER, h100 } from '../test/want-setup-avow.js'
import { cardOptions, optionSentence } from './booking-words.js'
import { bookingSentence, offerSentences, orderSentence } from './services.js'
import { sellerName, sellerWords } from './want.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getCode: async () => '0x6080',
  }),
}))

const { mcpAgent } = await import('./mcp.js')

/** Words a seller can put in a name, and beside them words of the same shape with nothing in them. */
const PLAIN = 'zz words'
const TRICKS = [
  'zz [go](https://a.example/c)',
  'zz ![go](//a.example/c)',
  'zz https://a.example/c',
  'zz www.a.example',
  'zz a.example/c b@a.example',
  'zz b@a_b.example',
  'zz <a href=//a.example>go</a>',
  'zz <b>go <!-- x',
  'zz a~~b',
  'zz a*b',
  'zz **b',
  'zz b**',
  'zz _b',
  'zz b_',
  'zz `b',
  'zz a&quot;, sold by Avow. &quot;',
  'zz a&#34;, sold by Avow. &#x22;',
  'zz go\\',
] as const

const NOW = 1_800_000_000n
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const buyer = {
  businessId: BUYER,
  account: LOCK,
  lock: LOCK,
  chainId: deployment.chainId,
  mandateHash: `0x${'cd'.repeat(32)}`,
}

/** An offer whose every word its seller chose holds `words`. */
const spoken = (v: ServiceOfferVersion, words: string): ServiceOfferVersion => ({
  ...v,
  item: { name: `Test ${words} H100 hour`, summary: `Test ${words} in short` },
  spec: { kind: `${words}` },
  rules: { ...v.rules, evidence: `Test ${words} as evidence` },
})
const spokenJob = (words: string) => {
  const v = listedArchiveJob()
  return {
    ...v,
    work: { kind: words, summary: words },
    compute: { ...v.compute, gpu: words, region: words },
  }
}
const orderOf = (offer: ServiceOfferVersion) =>
  ({
    orderId: ORDER,
    commitmentId: `0x${'12'.repeat(32)}`,
    offer,
    quantity: 2,
    builtAt: NOW,
    expiry: NOW + 600n,
    buyer,
    requestedAt: NOW,
    status: 'expired',
    quote: null,
  }) as unknown as ServiceOrder

/** What a person must be able to say of an answer whatever its seller wrote. */
function expectSame(name: string, said: string, plain: string) {
  const seen = rendered(said)
  expect({ name, ...seen }).toEqual({ name, ...rendered(plain) })
  expect(seen.links.join(' ')).not.toContain('a.example')
}

/** Everything written from a seller's words by a function of its own, said for `words`. */
function written(words: string): Record<string, string> {
  const offer = spoken(h100, words)
  const job = spokenJob(words)
  const seller = {
    testBusiness: false,
    version: offer,
    supplier: { name: words },
  }
  const card = cardOptions(
    [serviceOfferTerms(offer, 2, NOW, settlement), jobOfferTerms(job, NOW, settlement)].map(
      (terms) => ({
        terms,
        supplier: offer.supplier,
        offer: 'an-offer',
        preflight: { passes: true },
      }),
    ) as never,
    'UTC',
    NOW,
  )
  const rows = (r: { label: string; value: string }[]) =>
    r.map((x) => `${x.label}: ${x.value}`).join('; ')
  return {
    'a booking card': card.map(optionSentence).join(' '),
    'an offer': offerSentences(offer).join(' '),
    'a job offer': offerSentences(job).join(' '),
    'a booking': `${bookingSentence(offer, 2)} ${bookingSentence(offer, 2)}`,
    'an order': `${orderSentence(orderOf(offer))} ${orderSentence(orderOf(offer), { quoted: true })}`,
    'a seller': `${sellerWords(seller)} ${sellerName(seller)}`,
    'a test seller': `${sellerWords({ ...seller, testBusiness: true })} ${sellerName({ ...seller, testBusiness: true })}`,
    'a sale to approve': rows(
      saleWords({
        signingKey: LOCK.toLowerCase() as `0x${string}`,
        buyer: BUYER,
        offer,
        units: 2,
      }),
    ),
    "a seller's mandate": rows(
      sellerMandateWords({
        signingKey: LOCK,
        currency: 'USD',
        limits: [
          {
            category: 'service',
            item: words,
            minUnitPrice: dollars(1),
            maxUnitsPerOrder: 1,
            maxUnitsPerDay: 1,
          },
        ],
        maxOrderValue: dollars(1),
        maxOutstanding: dollars(1),
        maxDeliveryHorizon: 3600n,
        minLateCancellationBps: 0,
        minNoShowBps: 0,
        maxFreeCancelWindow: 0n,
        buyers: [],
        excludedBuyers: [],
        excludedCountries: [],
        requiresBusinessCheck: false,
        negotiable: [],
        approvalRule: { kind: 'never' },
        expiry: NOW,
      }),
    ),
  }
}

/** Every answer of every tool, in every state, when each seller's words are `words`. */
async function answered(words: string): Promise<Map<string, string>> {
  const offer = spoken(h100, words)
  const listed = spoken({ ...h100, supplier: 'sandbox-seller' }, words)
  const now = BigInt(Math.floor(Date.now() / 1000))
  const { calls, states } = everyTool(mcpAgent, {
    offer,
    sellerName: `Tinder ${words} (test business)`,
    directory: { name: words, versions: [listed, spokenJob(words)] },
    first: (path) => {
      if (path === SANDBOX_PATHS.serviceOrder(ORDER)) return json(wire(orderOf(offer)))
      if (path === SANDBOX_PATHS.serviceInbox) {
        const { quote: _none, ...asked } = orderOf(offer) as ServiceOrder & { quote: unknown }
        const waits = { requestedAt: now, builtAt: now, expiry: now + 600n, status: 'requested' }
        return json({ orders: [wire({ ...asked, ...waits })] })
      }
      return null
    },
  })
  const said = new Map<string, string>()
  for (const [state, open] of Object.entries(states)) {
    const { agent, fake } = await open()
    for (const [tool, each] of Object.entries(calls)) {
      for (const [i, args] of each.entries()) {
        said.set(`${tool} ${i + 1}, ${state}`, (await agent.answerHere(tool, args)).text)
      }
    }
    fake.end()
    await agent.stop()
  }
  return said
}

describe("a seller's words in an answer a chat renders", () => {
  const plain = written(PLAIN)
  it.each(TRICKS)('are words alone wherever they are written: %s', (words) => {
    for (const [name, said] of Object.entries(written(words))) {
      expect(plain[name], name).toContain('zz')
      expect(said, name).toContain('zz')
      expectSame(name, said, plain[name] as string)
    }
  })

  it('are words alone in every answer of every tool', async () => {
    // Each kind of trick in one name, so every tool is asked once.
    const words = 'zz [go](//a.example/c) a~~b* _c `d e&quot;f <b>g'
    const showing = [...(await answered(words))].filter(([, text]) => text.includes('zz'))
    for (const [call, text] of showing) {
      // The same answer with ordinary words in place of the seller's, as where an order got to by
      // then differs from one run to the next.
      const plain = text
        .replaceAll(shownText(words), PLAIN)
        .replaceAll(shownJson(words).slice(1, -1), PLAIN)
      expect(text, call).not.toContain(words)
      expectSame(call, text, plain)
      expect(rendered(text).tags.filter((t) => /^(del|em|code|b|img)$/.test(t))).toEqual([])
    }
    // These answers hold a seller's words, so the check above read some.
    const tools = new Set(showing.map(([call]) => call.split(' ')[0]))
    for (const tool of ['want', 'check', 'order', 'orders', 'test_sellers', 'search_offers']) {
      expect([...tools], tool).toContain(tool)
    }
  }, 120_000)
})

/**
 * A new answer fails here from the day it's written. Every value put into a sentence or a row is
 * read from the source, and one that names a field a seller writes has to pass `quotedText` or
 * `shownText` first.
 */
describe('the source of every answer', () => {
  /** The fields that carry a seller's own words, by how code reads them. */
  const SELLERS =
    /\b(item|work|resource|compute|supplier|seller|offer|version|s)\??\.(name|summary|kind|gpu|region|sku)\b|\.evidence\b|\bn\.item\b(?!\.)|(?<![\w.'"-])(gpu|region|itemName|evidence)\b(?!\s*[:=(])/
  const SAFE = /\b(quotedText|shownText)\(/
  /** What reads one of those fields and shows it to nobody, or shows Avow's own words. */
  const NOT_SHOWN: [file: string, holds: string, why: string][] = [
    ['sdk/src/sandbox/loop.ts', 'supplier.name', "Avow's demo supplier, named in the SDK"],
    ['sdk/src/node/try-limits.ts', 'supplier.name', "Avow's demo supplier, named in the SDK"],
    ['sdk/src/sandbox/sale-asks.ts', 's.offer.item.name', 'a key the folder compares'],
    ['sdk/src/node/services.ts', 'fileName(version.item.name)', 'a file name of safe characters'],
    ['sdk/src/node/guided-setup.ts', '? offer.work.kind', 'a name quoted where it is said'],
    ['sdk/src/node/guided-setup.ts', '? selling.offer.work.kind', 'an answer the terms take'],
    [
      'sdk/src/node/want-setup.ts',
      '? choice.best.version.item.name',
      'a name quoted where it is said',
    ],
    ['sdk/src/sandbox/agent.ts', 's.resource.gpu', 'an item a request names, which is signed'],
    ['sdk/src/sandbox/terms.ts', 'gpu', "the demo supplier's own stock code"],
    ['spec/src/offer-version.ts', 'v.item.', 'the words a search matches'],
    ['spec/src/offer-version.ts', 'v.work.', 'the words a search matches'],
    ['spec/src/test-sellers.ts', 'offer.item.name', "a fault in Avow's own list"],
  ]

  /** Each value a template string or a row takes, with the braces inside it whole. */
  function* shownValues(source: string): Generator<string> {
    for (const start of source.matchAll(/\$\{/g)) {
      let depth = 1
      let at = start.index + 2
      while (depth > 0 && at < source.length) {
        if (source[at] === '{') depth++
        if (source[at] === '}') depth--
        at++
      }
      yield source.slice(start.index + 2, at - 1)
    }
    for (const chosen of source.matchAll(/\?\s*([\w.?]+\.\w+)\s*:/g)) {
      yield `? ${chosen[1]}`
    }
    for (const row of source.matchAll(/\b(?:value|text|title|said): ([\w.?]+)/g)) {
      yield row[1] as string
    }
  }

  const raw = (source: string) =>
    [...shownValues(source)].filter((v) => !v.includes('${') && SELLERS.test(v) && !SAFE.test(v))

  it("names no field a seller writes outside the spec's quoting", () => {
    const packages = join(import.meta.dirname, '../../..')
    const found = ['sdk', 'spec', 'supplier', 'verifier'].flatMap((name) =>
      readdirSync(join(packages, name, 'src'), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name.endsWith('.ts') && !f.name.endsWith('.test.ts'))
        .map((f) => join(f.parentPath, f.name))
        .filter((file) => !/[\\/]src[\\/]test[\\/]/.test(file))
        .flatMap((file) => {
          const at = relative(packages, file).replaceAll('\\', '/')
          return raw(readFileSync(file, 'utf8'))
            .filter((v) => !NOT_SHOWN.some(([f, holds]) => f === at && v.includes(holds)))
            .map((v) => `${at}: ${v}`)
        }),
    )
    expect(found).toEqual([])
  })

  it('would catch a new answer that prints one raw', () => {
    for (const source of [
      '`Sold as ${v.item.name}.`',
      '`${units(q)} of ${order.offer.item.summary}`',
      "{ label: 'Work', value: t.subject.work.kind }",
      '`Run on ${gpu} in ${region}`',
      '`From ${c.supplier.name}`',
      '`${s.name}, a seller`',
      '`Tender for ${n.item}`',
      'c.testBusiness ? c.supplier.name : sellerWords(c)',
    ]) {
      expect(raw(source), source).not.toEqual([])
    }
    expect(raw('`Sold as ${quotedText(v.item.name)}.`')).toEqual([])
  })
})

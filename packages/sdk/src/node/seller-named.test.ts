import { describe, expect, it } from 'vitest'
import { sandboxSupplierName } from '../sandbox/supplier-profile.js'
import { json } from '../test/agent-folder.js'
import { TEST_SELLERS_UNREAD } from './business-words.js'
import { sellerNamed } from './seller-named.js'

const ID = 'sandbox-practice'
const KEY = `0x${'0a'.repeat(20)}`
const profile = { businessId: ID, account: KEY, payee: KEY, signingKey: KEY }
const answering = (answer: () => Response | Promise<Response>) =>
  (async () => answer()) as unknown as typeof fetch
const nameFrom = (answer: () => Response | Promise<Response>) =>
  sandboxSupplierName('https://api.example', ID, answering(answer))

describe("a seller's name from Avow", () => {
  it('is the one it registered, in plain text', async () => {
    expect(await nameFrom(() => json({ ...profile, name: 'Practice GPU Co' }))).toBe(
      'Practice GPU Co',
    )
    const marked = await nameFrom(() => json({ ...profile, name: 'Co\n\u202eevil' }))
    expect(marked).not.toMatch(/[\n\u202e]/)
  })

  it.each<[string, () => Response | Promise<Response>]>([
    ['held back past the limit', () => json({ ...profile, nameHeldBack: true })],
    ['left out', () => json(profile)],
    ['no text', () => json({ ...profile, name: 7 })],
    ['blank', () => json({ ...profile, name: '  ' })],
    ["another business's", () => json({ ...profile, businessId: 'other', name: 'Other' })],
    ['refused', () => json({ error: { reason: 'supplier.unknown' } }, 404)],
    ['unreadable', () => new Response('no', { status: 200 })],
    ['out of reach', () => Promise.reject(new Error('down'))],
  ])('is none when it is %s', async (_, answer) => {
    expect(await nameFrom(answer)).toBeNull()
  })
})

describe('how a booking names its seller', () => {
  const tests = new Map([['sandbox-tinder', 'Tinderbrook Compute (test business)']])
  const named = (id: string, name: string | null, read = async () => tests as typeof tests) =>
    sellerNamed(id, { tests: read, name: async () => name })

  it('labels only the test businesses the sandbox lists', async () => {
    expect((await named('sandbox-tinder', null)).seller).toBe('Tinderbrook Compute (test business)')
    expect((await named(ID, 'Practice GPU Co')).seller).toBe(
      'sandbox business "Practice GPU Co", which no check has verified',
    )
    // One that calls itself a test business is quoted as its own words, and no more.
    expect((await named(ID, 'Tinderbrook Compute (test business)')).seller).toBe(
      'sandbox business "Tinderbrook Compute (test business)", which no check has verified',
    )
    expect((await named(ID, null)).seller).toBe(
      `sandbox business ${ID}, which no check has verified`,
    )
  })

  it('still names the seller when neither read answers, and says a label may be missing', async () => {
    const down = () => Promise.reject(new Error('down'))
    expect(await sellerNamed(ID, { tests: down, name: down })).toEqual({
      seller: `sandbox business ${ID}, which no check has verified`,
      words: [TEST_SELLERS_UNREAD],
    })
  })
})

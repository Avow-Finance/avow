import { describe, expect, it } from 'vitest'
import { dollars } from './demo.js'
import { gpuReservationTerms } from './gpu-reservation.js'
import { receiptExample } from './receipt-example.js'
import { decodeReceiptToken, encodeReceiptToken, type ReceiptLink } from './receipt-link.js'
import { decodeLinkToken, encodeLinkToken } from './reference-link.js'
import type { CommitmentReference } from './references.js'
import { checkSectionDisclosure, discloseSection, termsHash } from './terms.js'

const SALT = `0x${'44'.repeat(32)}` as const
const START = 1_900_000_000n
const HOUR = 3_600n
/**
 * A GPU reservation of 8 H100s for 24 hours, 192 GPU-hours at $2, so $384, charging up to $192 for
 * a no-show. Its token is pinned below and on the page that reads receipts, so its figures stay as
 * they were when the test sellers charged half the price for a no-show.
 */
const terms = gpuReservationTerms({
  resource: { gpu: 'H100', count: 8, region: 'demo', sku: 'demo-h100x8' },
  currency: 'USD',
  windowStart: START,
  windowDuration: 24n * HOUR,
  pricePerGpuHour: dollars(2),
  freeCancelBy: START - HOUR,
  lateCancellation: dollars(96),
  noShow: dollars(192),
  gracePeriod: 600n,
  chargeDeadline: START + 25n * HOUR,
  contestWindow: 600n,
  releaseDate: START + 25n * HOUR,
  arbiter: '0x00000000000000000000000000000000000a4b17',
  day90SupplierShareBps: 5_000,
})
const reference: CommitmentReference = {
  kind: 'commitment',
  chainId: 42431,
  lock: '0x00000000000000000000000000000000000010c4',
  commitmentId: `0x${'ab'.repeat(32)}`,
  side: 'buyer',
  termsHash: termsHash(terms, SALT),
}
const link: ReceiptLink = {
  reference,
  subject: discloseSection(terms, SALT, 'subject'),
  fundedIn: `0x${'ef'.repeat(32)}`,
}

/**
 * The token for `link`, which the page that reads receipts pins too, so a change to the format
 * shows here first.
 */
const PINNED =
  'eyJmdW5kZWRJbiI6IjB4ZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZiIsInJlZmVyZW5jZSI6eyJjaGFpbklkIjo0MjQzMSwiY29tbWl0bWVudElkIjoiMHhhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiIiwia2luZCI6ImNvbW1pdG1lbnQiLCJsb2NrIjoiMHgwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAxMGM0Iiwic2lkZSI6ImJ1eWVyIiwidGVybXNIYXNoIjoiMHg0MGMyMjcyZTEyMjRjOWFjNzg1YzFkMDJmZWNlZDc4NTgxMTk2YWYzNTU2NWQ2Mzk5YzFlZWI0Y2ViOTk4NDE4In0sInN1YmplY3QiOnsiY29udGVudCI6eyJyZXNvdXJjZSI6eyJjb3VudCI6OCwiZ3B1IjoiSDEwMCIsInJlZ2lvbiI6ImRlbW8iLCJza3UiOiJkZW1vLWgxMDB4OCJ9LCJ3aW5kb3dEdXJhdGlvbiI6Ijg2NDAwIiwid2luZG93U3RhcnQiOiIxOTAwMDAwMDAwIn0sImhlYWRlciI6eyJhbW91bnREZWNpbWFscyI6NiwiY3VycmVuY3kiOiJVU0QiLCJ0ZW1wbGF0ZSI6ImdwdS1yZXNlcnZhdGlvbi8xIiwidmVyc2lvbiI6Mn0sIm90aGVycyI6eyJiYWNraW5nIjoiMHg5NjQwNzk4YTcyMmY5ZGE5ZGFmZmUwOTE0YWRjODg4Mjg4ZDA3YzIzNjE1MjdlZjA4OWEzZTc3MjcxMWRmM2Y2IiwiY29uc2lkZXJhdGlvbiI6IjB4MDIwYWRiNWU3MDhlNTZjZmEzYjk0MTRkNjIzMDdjNTlhYWEyOGZhZjFjMjEwN2IxMWRjMzZjNGU4MDBjOGVkMyIsInJlbWVkaWVzIjoiMHhjMmJjMWE5NGExMjRjYTFiZWVkMzIwMDRkYTRmMGJiZWY4OTc5ZWZlZTJmZmFjNmMwMzIwOGVmN2FhNjU3OGNlIiwicmVzb2x1dGlvbiI6IjB4M2ExN2Y4MmI4M2U1ZjViNjYwYjZkZWUxYTgyOTcyYmUxMjc3Mjk5ZjVlMWRkMWFiODEzMmVmNzdkOTEwNjQwNyJ9LCJzYWx0IjoiMHg3MmY0YjhlZDI1NDM2NjhmNWFmNTkyODMzNzY2ZTZjMjA1NTgxMmViMDNhMzkzNTVlNDRhOTMxYzRiOGQ1OWM0Iiwic2VjdGlvbiI6InN1YmplY3QifX0'

describe('receipt link tokens', () => {
  it('reads back the link a token was made from, with a subject that checks against the terms hash', () => {
    const token = encodeReceiptToken(link)
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
    const read = decodeReceiptToken(token)
    expect(read.ok).toBe(true)
    if (!read.ok || !read.value.subject) throw new Error('no subject')
    expect(read.value.reference).toEqual(reference)
    expect(read.value.fundedIn).toBe(link.fundedIn)
    expect(checkSectionDisclosure(read.value.subject, reference.termsHash)).toBeNull()
  })

  it('keeps the format the receipt page reads', () => {
    expect(encodeReceiptToken(link)).toBe(PINNED)
  })

  it('carries no price, and no salt but the subject section’s own', () => {
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(PINNED.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
    )
    expect(json).not.toContain('consideration":{')
    expect(json).not.toContain(SALT.slice(2))
  })

  it('leaves out what the link has none of, and reads it back as null', () => {
    const bare = encodeReceiptToken({ reference, subject: null, fundedIn: null })
    expect(decodeReceiptToken(bare)).toEqual({
      ok: true,
      value: { reference, subject: null, fundedIn: null },
    })
  })

  it('takes only the subject section, and refuses another one shown in its place', () => {
    const remedies = discloseSection(terms, SALT, 'remedies')
    expect(() => encodeReceiptToken({ ...link, subject: remedies })).toThrow(RangeError)
  })

  it('refuses a token that is no receipt, or one too long to be one', () => {
    expect(decodeReceiptToken('not a token!').ok).toBe(false)
    expect(decodeReceiptToken('a'.repeat(9000)).ok).toBe(false)
    const broken = `${PINNED.slice(0, 50)} ${PINNED.slice(50)}`
    expect(decodeReceiptToken(broken).ok).toBe(true)
  })

  it('carries no thread, no terms salt and no price for a bargained commitment', () => {
    const example = receiptExample({
      at: START - 2n * HOUR,
      chainId: reference.chainId,
      lock: reference.lock,
      fundedIn: link.fundedIn,
      buyerBusinessId: 'sandbox-buyer',
      mandateHash: `0x${'cd'.repeat(32)}`,
      arbiter: '0x00000000000000000000000000000000000a4b17',
    })
    const token = encodeReceiptToken(example.link)
    const json = decodeLinkToken(token, Number.POSITIVE_INFINITY)?.json as Record<string, unknown>
    expect(Object.keys(json).sort()).toEqual(['fundedIn', 'reference', 'subject'])
    const text = JSON.stringify(json)
    // The terms' own salt opens every section, and only the subject's own salt may travel.
    expect(text).not.toContain(example.salt.slice(2))
    expect(text).not.toMatch(/thread|moves|unitPrice|consideration"\s*:\s*\{/)
    // Neither the listed, the opening, nor the agreed unit price shows in any form.
    for (const price of ['2200000', '1760000', '2000000', '384000000']) {
      expect(text).not.toContain(price)
    }
    expect(decodeReceiptToken(token)).toEqual({ ok: true, value: example.link })
  })

  it('refuses a token that carries a thread, or anything else beside the three fields', () => {
    const wire = decodeLinkToken(PINNED, Number.POSITIVE_INFINITY)?.json as Record<string, unknown>
    expect(decodeReceiptToken(encodeLinkToken({ ...wire, thread: { moves: [] } }))).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
    expect(decodeReceiptToken(encodeLinkToken({ ...wire, salt: SALT })).ok).toBe(false)
  })
})

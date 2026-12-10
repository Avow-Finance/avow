import { describe, expect, it } from 'vitest'
import { testnetDemoTerms } from './demo.js'
import { decodeReceiptToken, encodeReceiptToken, type ReceiptLink } from './receipt-link.js'
import type { CommitmentReference } from './references.js'
import { checkSectionDisclosure, discloseSection, termsHash } from './terms.js'

const SALT = `0x${'44'.repeat(32)}` as const
const terms = testnetDemoTerms(1_900_000_000n, '0x00000000000000000000000000000000000a4b17')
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
  'eyJmdW5kZWRJbiI6IjB4ZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZmVmZWZlZiIsInJlZmVyZW5jZSI6eyJjaGFpbklkIjo0MjQzMSwiY29tbWl0bWVudElkIjoiMHhhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiIiwia2luZCI6ImNvbW1pdG1lbnQiLCJsb2NrIjoiMHgwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAxMGM0Iiwic2lkZSI6ImJ1eWVyIiwidGVybXNIYXNoIjoiMHhlNDljYzU4ODk4MmRhNzkzMTE4NTIwYzJhM2ZiODRkMTRjZmQ0M2MyNGVhOWYzYTMwYmIxMDI3ZThkNDQ2NGI4In0sInN1YmplY3QiOnsiY29udGVudCI6eyJyZXNvdXJjZSI6eyJjb3VudCI6OCwiZ3B1IjoiSDEwMCIsInJlZ2lvbiI6ImRlbW8iLCJza3UiOiJkZW1vLWgxMDB4OCJ9LCJ3aW5kb3dEdXJhdGlvbiI6IjE4MDAiLCJ3aW5kb3dTdGFydCI6IjE5MDAwMDAwMDAifSwiaGVhZGVyIjp7ImFtb3VudERlY2ltYWxzIjo2LCJjdXJyZW5jeSI6IlVTRCIsInRlbXBsYXRlIjoiZ3B1LXJlc2VydmF0aW9uLzEiLCJ2ZXJzaW9uIjoyfSwib3RoZXJzIjp7ImJhY2tpbmciOiIweDhiZjU2MzA4OWI2NWMwMWU2ZjEzZDE3YjVjZTYxZTA0MDg5YjNkYTA5YWQ3YjJmZGQzYjJhMmNmMjc0NWEzMjQiLCJjb25zaWRlcmF0aW9uIjoiMHg2NjFkZGY3ZTVkYmI4ZmQ0NmYwZGIwZGM1OWI3MjVkN2YyYWRhZmJmNjBjNWI0MWViYzBjNmIxYjliYzFkZDg1IiwicmVtZWRpZXMiOiIweGVlN2M1NmU2OGY3ZTcxODhlNjJjYTBlYWUxOGQwNWVlYTZhMzg2ZWRmOWZkNzM4ODljMDJmZjZkYzNmNGQ4ZDciLCJyZXNvbHV0aW9uIjoiMHgzYTE3ZjgyYjgzZTVmNWI2NjBiNmRlZTFhODI5NzJiZTEyNzcyOTlmNWUxZGQxYWI4MTMyZWY3N2Q5MTA2NDA3In0sInNhbHQiOiIweDcyZjRiOGVkMjU0MzY2OGY1YWY1OTI4MzM3NjZlNmMyMDU1ODEyZWIwM2EzOTM1NWU0NGE5MzFjNGI4ZDU5YzQiLCJzZWN0aW9uIjoic3ViamVjdCJ9fQ'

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
})

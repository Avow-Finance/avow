import type { Hex } from 'viem'
import { z } from 'zod'
import { bytes32 } from './json-fields.js'
import { decodeLinkToken, encodeLinkToken } from './reference-link.js'
import { type CommitmentReference, commitmentReferenceJson } from './references.js'
import type { SectionDisclosure } from './terms.js'
import { type Parsed, parseSectionDisclosure, toWire } from './wire.js'

/**
 * What a receipt link carries, for a page anyone who has the link can open to read one commitment
 * as a person would. The reference says where the reserve sits and the terms hash. The subject is
 * the one section of the terms that says what was bought and when, shown with that section's own
 * salt so a reader checks it against the terms hash and opens no other section. The funding
 * transaction lets a reader link to it once the lock's own log shows it there. That's all a link
 * carries, for a bargained commitment as for any other. It carries no negotiation thread, since a
 * seller's counter-offers can let a reader work out its lowest price and each of its quotes carries
 * the terms' own salt, which opens every section. It never carries the terms' salt, the price, a
 * mandate's limits or a seller's lowest price, and the bargaining stays with the business in its
 * agent's report.
 */
export interface ReceiptLink {
  reference: CommitmentReference
  /** The terms' subject section, as `discloseSection` shows it, or null when the link shows none. */
  subject: SectionDisclosure | null
  /** The transaction that funded the reserve, or null when the sender didn't see it land. */
  fundedIn: Hex | null
}

/**
 * The longest token `decodeReceiptToken` reads, well above a reference, a subject at its longest
 * and a transaction hash. It lives in the link's fragment, which never reaches a server.
 */
export const RECEIPT_TOKEN_MAX = 8_192

const receiptLinkJson = z.strictObject({
  reference: commitmentReferenceJson,
  subject: z.unknown().optional(),
  fundedIn: bytes32.optional(),
})

/** The subject a receipt shows, or the reason it can't be one. */
function subjectOf(json: unknown): Parsed<SectionDisclosure> {
  const parsed = parseSectionDisclosure(json)
  if (!parsed.ok) return parsed
  return parsed.value.section === 'subject' ? parsed : { ok: false, reason: 'terms.invalid' }
}

/**
 * A receipt link as one URL-safe token, for a link such as `#receipt=<token>`. A field that's null
 * is left out, so a link has one token whatever the letter case of its hex.
 */
export function encodeReceiptToken(link: ReceiptLink): string {
  const reference = commitmentReferenceJson.safeParse(toWire(link.reference))
  if (!reference.success) throw new RangeError("That isn't a commitment reference")
  const subject = link.subject === null ? null : subjectOf(toWire(link.subject))
  if (subject && !subject.ok)
    throw new RangeError("That isn't the terms' subject, shown on its own")
  const funded = link.fundedIn === null ? null : bytes32.safeParse(link.fundedIn)
  if (funded && !funded.success) throw new RangeError("That isn't a transaction's hash")
  return encodeLinkToken({
    reference: reference.data,
    ...(subject ? { subject: subject.value } : {}),
    ...(funded ? { fundedIn: funded.data } : {}),
  })
}

/** Reads the receipt link a token from `encodeReceiptToken` carries. */
export function decodeReceiptToken(token: string): Parsed<ReceiptLink> {
  // A terminal wraps a long link, and copying it can carry the breaks along as spaces, which a
  // browser sends as %20. Neither is ever part of a token, so both go before it's read.
  const decoded = decodeLinkToken(token.replace(/%20|\s/g, ''), RECEIPT_TOKEN_MAX)
  if (!decoded) return { ok: false, reason: 'message.invalid' }
  const outer = receiptLinkJson.safeParse(decoded.json)
  if (!outer.success) return { ok: false, reason: 'message.invalid' }
  // The outer schema is strict, so a token that carries anything more, such as a thread, is refused.
  const { reference, subject, fundedIn } = outer.data
  const shown = subject === undefined ? null : subjectOf(subject)
  if (shown && !shown.ok) return shown
  return {
    ok: true,
    value: { reference, subject: shown ? shown.value : null, fundedIn: fundedIn ?? null },
  }
}

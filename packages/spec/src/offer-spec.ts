import { encodeAbiParameters, type Hex, keccak256 } from 'viem'
import { z } from 'zod'
import { canonicalJson } from './canonical.js'
import { isObject } from './fields.js'
import { isPlainText } from './text.js'

/**
 * A service's spec: a flat map of short keys to short values that says exactly what a supplier
 * sells, such as `{ "gpu": "H100-80GB", "region": "us-east" }`. An offer version may carry one,
 * and a buyer's tender may ask for one, which a bid's offer then carries exactly.
 *
 * A spec is matched whole and by equality. Nothing reads a value as a number or a range, so
 * `"99.9%"` and `"99.90%"` are different values, and the supplier writes each value as it means
 * it to be compared.
 *
 * It encodes one way only. The keys are sorted by their characters and the values are written as
 * JSON strings, which `canonicalJson` does, and a spec that passes `offerSpecProblem` holds only
 * keys from a safe set of characters and values of plain text, so every reader derives the same
 * bytes and the same `offerSpecHash`.
 */
export type OfferSpec = Readonly<Record<string, string>>

/** The most entries one spec holds. */
export const OFFER_SPEC_ENTRIES_MAX = 32

/** The longest a spec's key is. */
export const OFFER_SPEC_KEY_MAX = 64

/** The longest a spec's value is. */
export const OFFER_SPEC_VALUE_MAX = 128

/**
 * A spec's key: a lower-case letter, then lower-case letters, digits, dots, dashes and
 * underscores. It never starts with an underscore, so no key reads as one of an object's own
 * names, such as `__proto__`.
 */
export const OFFER_SPEC_KEY = new RegExp(`^[a-z][a-z0-9._-]{0,${OFFER_SPEC_KEY_MAX - 1}}$`)

/**
 * What's wrong with a spec, in words for the person setting it, or null when nothing is. It's a
 * plain object of 1 to `OFFER_SPEC_ENTRIES_MAX` entries, each an own, enumerable data property
 * named by a string, so nothing a spec holds is left out of its hash or read twice to different
 * values. Each key matches `OFFER_SPEC_KEY`, and each value is plain text on one line of 1 to
 * `OFFER_SPEC_VALUE_MAX` UTF-16 code units, by `isPlainText`, since a card shows a value in quotes
 * beside its key. A value is also in Unicode's composed form (NFC), so text that reads the same
 * has one spelling, whichever way a keyboard composed an accented letter. An empty spec is refused, since an offer that asks nothing carries no spec at all. It never throws.
 */
export function offerSpecProblem(spec: unknown): string | null {
  try {
    if (!isObject(spec) || Array.isArray(spec)) return 'A spec is a set of keys and values.'
    const prototype = Object.getPrototypeOf(spec)
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
      return 'A spec is a set of keys and values.'
    }
    const descriptors = Object.getOwnPropertyDescriptors(spec)
    const keys = Reflect.ownKeys(descriptors)
    if (keys.length === 0) return 'Give a spec at least one key, or leave the spec out.'
    if (keys.length > OFFER_SPEC_ENTRIES_MAX) {
      return `A spec holds at most ${OFFER_SPEC_ENTRIES_MAX} keys.`
    }
    for (const key of keys) {
      // A symbol, a hidden entry or a getter is no key and value a reader of its JSON would see.
      const d = (descriptors as Record<PropertyKey, PropertyDescriptor>)[key]
      if (typeof key !== 'string' || !d?.enumerable || !('value' in d)) {
        return 'A spec is a set of keys and values.'
      }
      if (!OFFER_SPEC_KEY.test(key)) {
        return `A spec's key is 1 to ${OFFER_SPEC_KEY_MAX} lower-case letters, digits, dots, dashes or underscores, starting with a letter.`
      }
      const value: unknown = d.value
      if (!isPlainText(value, OFFER_SPEC_VALUE_MAX) || value.normalize('NFC') !== value) {
        return `A spec's value is 1 to ${OFFER_SPEC_VALUE_MAX} characters on one line, in composed form, with no double quote, no hidden character and no space at either end.`
      }
    }
    return null
  } catch {
    return 'A spec is a set of keys and values.'
  }
}

/** Whether a value is a spec `offerSpecProblem` finds nothing wrong with. */
export const isOfferSpec = (v: unknown): v is OfferSpec => offerSpecProblem(v) === null

/**
 * A spec as JSON: an object of string keys to string values, held to `offerSpecProblem`, and
 * nothing else in it. It reads the object as given, before any copy, so a key such as `__proto__`
 * that a copy would drop is refused rather than lost, and gives a fresh copy sorted by key.
 */
export const offerSpecJson = z
  .custom<OfferSpec>(isOfferSpec, { message: 'Not a spec' })
  // The check reads the raw object, so the reference states the bounds as JSON Schema for it.
  .meta({
    type: 'object',
    propertyNames: { type: 'string', pattern: OFFER_SPEC_KEY.source },
    additionalProperties: { type: 'string', minLength: 1, maxLength: OFFER_SPEC_VALUE_MAX },
    minProperties: 1,
    maxProperties: OFFER_SPEC_ENTRIES_MAX,
  })
  .transform(offerSpecFields)

/**
 * A spec with exactly its own entries, sorted by key, in a fresh plain object. Whatever an offer
 * version or a notice copies of a spec, it copies through here.
 */
export function offerSpecFields(spec: OfferSpec): OfferSpec {
  return Object.fromEntries(Object.entries(spec).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** The canonical JSON of a spec, its keys sorted, which its hash and an offer's id are over. */
export function canonicalOfferSpec(spec: OfferSpec): string {
  const problem = offerSpecProblem(spec)
  if (problem) throw new RangeError(problem)
  return canonicalJson(offerSpecFields(spec))
}

/** The label a spec's hash is taken under, so it can't be read as any other hash. */
const OFFER_SPEC_LABEL = 'avow:offer-spec/1'

/**
 * A spec's hash: keccak256 of the ABI encoding of `avow:offer-spec/1` and the spec's canonical
 * JSON as a string. Two specs hash the same exactly when they hold the same keys with the same
 * values, in whatever order they were written. A tender signs it, and a bid's offer matches a
 * tender's spec when its own spec hashes the same. Throws for a spec `offerSpecProblem` refuses.
 */
export function offerSpecHash(spec: OfferSpec): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'string' }],
      [OFFER_SPEC_LABEL, canonicalOfferSpec(spec)],
    ),
  )
}

/**
 * Whether a spec, or the lack of one, is the one a signed spec hash names: there is a spec, it
 * passes `offerSpecProblem`, and its `offerSpecHash` is the hash. A tender's spec beside it and a
 * bid's offer are each held to the tender's hash by this one rule. It never throws.
 */
export function offerSpecMatches(spec: OfferSpec | null | undefined, hash: Hex): boolean {
  return spec !== null && spec !== undefined && isOfferSpec(spec) && offerSpecHash(spec) === hash
}

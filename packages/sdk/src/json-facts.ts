import { toWire } from '@avow-finance/spec'

/**
 * A value JSON can carry. It leaves out `bigint`, which `JSON.stringify` throws on, and `unknown`,
 * which could hold one, so a fact that JSON can't carry fails to compile.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly JsonValue[]
  | JsonFacts

/** Facts by name, as JSON carries them. */
export type JsonFacts = { readonly [name: string]: JsonValue }

/** A record from the spec as JSON facts, in its wire form, with every bigint a decimal string. */
export function wireFacts(record: readonly object[]): readonly JsonFacts[]
export function wireFacts(record: object): JsonFacts
export function wireFacts(record: object): JsonValue {
  return toWire(record) as JsonValue
}

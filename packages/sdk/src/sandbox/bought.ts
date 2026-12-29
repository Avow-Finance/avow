import {
  type ChainedTerms,
  checkSectionDisclosure,
  discloseSection,
  GPU_RESERVATION,
  type GpuSubject,
  JOB,
  type JobSubject,
  lengthOf,
  quotedText,
  SERVICE,
  type SectionDisclosure,
  type ServiceSubject,
  shownText,
  type Terms,
} from '@avow-finance/spec'
import type { Hex } from 'viem'

/** What one commitment bought, read from its terms' subject. */
export interface BoughtItem {
  /** How much of what, as an answer says it. A name in quotes is the seller's own words. */
  said: string
  /** What it is, such as an item's name. */
  name: string
  quantity: number
  /** When it's due, in unix seconds: its delivery deadline, or when a GPU booking starts. */
  due: bigint
  /** Whether `due` is a deadline to deliver by, or the moment a booking starts. */
  dueIs: 'delivery' | 'start'
}

/**
 * The terms' subject as the folder keeps it with a commitment, or nothing when it can't be shown. A
 * funded commitment is always kept, with or without the words for what it bought.
 */
export function keptSubject(
  terms: Terms | ChainedTerms,
  salt: Hex,
): { subject?: SectionDisclosure } {
  try {
    return { subject: discloseSection(terms as Terms, salt, 'subject') }
  } catch {
    return {}
  }
}

/**
 * What a shown subject says was bought, or null when it doesn't hash to `termsHash`, so words the
 * lock doesn't hold are never read as a commitment's. The subject was parsed when the folder was
 * read, which holds its content to its template.
 */
export function boughtItem(shown: SectionDisclosure, termsHash: Hex): BoughtItem | null {
  if (checkSectionDisclosure(shown, termsHash) !== null) return null
  switch (shown.header.template) {
    case SERVICE: {
      const { item, quantity, delivery } = shown.content as ServiceSubject
      return {
        said: `${quantity} ${quantity === 1 ? 'unit' : 'units'} of ${quotedText(item.name)}`,
        name: item.name,
        quantity,
        due: delivery.by,
        dueIs: 'delivery',
      }
    }
    case GPU_RESERVATION: {
      const { resource, windowStart, windowDuration } = shown.content as GpuSubject
      const length = lengthOf(windowDuration)
      return {
        said: `${resource.count} ${shownText(resource.gpu)} GPU${resource.count === 1 ? '' : 's'}${length ? ` for ${length}` : ''}`,
        name: resource.gpu,
        quantity: resource.count,
        due: windowStart,
        dueIs: 'start',
      }
    }
    case JOB: {
      const { work, deliverBy } = shown.content as JobSubject
      return {
        said: `1 ${quotedText(work.kind)} job`,
        name: work.kind,
        quantity: 1,
        due: deliverBy,
        dueIs: 'delivery',
      }
    }
    default:
      return null
  }
}

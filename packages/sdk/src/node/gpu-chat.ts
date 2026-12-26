import { GPU_RESERVATION, type Terms, termsPrice } from '@avow-finance/spec'
import { cancellationTermsOf } from '../sandbox/cancellation.js'
import { bookedChat } from './booked-chat.js'
import type { BookedHead } from './booked-report.js'

/** A GPU booking in a chat, from the terms the agent committed, in the lines every booking takes. */
export function gpuChat(o: {
  head: BookedHead
  terms: Terms
  now: bigint
  offsetMinutes?: number | undefined
  rest?: readonly string[]
}): string {
  const { terms, ...rest } = o
  if (terms.template !== GPU_RESERVATION) throw new Error('A GPU booking has GPU terms')
  const { resource, windowStart, windowDuration } = terms.subject
  const hours = Number((Number(windowDuration) / 3600).toFixed(2))
  return bookedChat({
    ...rest,
    bought: {
      what: `${resource.count} ${resource.gpu} for ${hours} hour${hours === 1 ? '' : 's'}`,
      price: termsPrice(terms),
      when: (near) => `It starts at ${near(windowStart)}.`,
    },
    cancellation: cancellationTermsOf(terms),
    acceptBy: terms.remedies.acceptBy,
  })
}

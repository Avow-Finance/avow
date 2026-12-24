import { APPROVAL_CARD_MIME, APPROVAL_CARD_URI, approvalCardHtml } from './approval-card.js'
import { BOOKING_CARD_URI, bookingCardHtml } from './booking-card.js'

/** The card the server serves, as `resources/list` and `resources/read` describe it. */
export const APPROVAL_CARD = {
  uri: APPROVAL_CARD_URI,
  name: 'approval-card',
  title: 'Approval request',
  description: "Where this agent's request for authority stands, with its pairing code and link.",
  mimeType: APPROVAL_CARD_MIME,
} as const

/** The card `book` and `confirm_booking` name, for the person to confirm a booking on. */
export const BOOKING_CARD = {
  uri: BOOKING_CARD_URI,
  name: 'booking-card',
  title: 'Booking to confirm',
  description:
    'What your person asked for as the agent understood it, and up to three quotes to confirm one of. A tap signs nothing.',
  mimeType: APPROVAL_CARD_MIME,
} as const

/** A card as the server lists it, with the page it serves. */
export interface ServedCard {
  card: typeof APPROVAL_CARD | typeof BOOKING_CARD
  html: () => string
}

/** Every card, in the order the server lists them. */
export const CARDS: readonly ServedCard[] = [
  { card: APPROVAL_CARD, html: approvalCardHtml },
  { card: BOOKING_CARD, html: bookingCardHtml },
]

/**
 * How long a setup waits for its person, in seconds. It is short, since its link is the one way in
 * and should not sit in a chat for days, and an agent that still needs it asks again.
 */
export const SETUP_LIFETIME = 30n * 60n

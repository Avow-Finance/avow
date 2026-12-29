/**
 * A read that waits. Avow can hold a read until its answer changes, so whoever waits on a seller's
 * quote, an approval or an acceptance hears of it when it happens and polls nothing. The three
 * headers below are outside a request's signature and change no body, so they decide nothing Avow
 * does but when it answers.
 *
 * A caller sends `WAIT_HEADER` with the seconds it will wait and, once it holds an answer,
 * `WAIT_AFTER_HEADER` with that answer's version. Avow answers at once when the answer it would
 * give has another version, and otherwise holds the request until it has, or the seconds pass. An
 * answer Avow could have held carries `VERSION_HEADER`. One without it came from a deployment
 * that holds no reads, or one too busy to hold this one, so the caller reads again after a pause
 * of its own, as every caller did before.
 */

/** On a request: how many seconds the caller will wait for news, a whole number. */
export const WAIT_HEADER = 'avow-wait'

/** On a request: the version of the answer the caller holds, which the read waits to differ from. */
export const WAIT_AFTER_HEADER = 'avow-wait-after'

/** On an answer: its version, which says Avow holds reads of this path. */
export const VERSION_HEADER = 'avow-version'

/** The longest Avow holds a read, in seconds. */
export const WAIT_SECONDS_MAX = 25

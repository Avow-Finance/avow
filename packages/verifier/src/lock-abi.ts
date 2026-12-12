/**
 * The views of the lock that the Tempo reader calls, as the contract declares them. `commitment`
 * returns the lock's stored record for one side of a commitment.
 */
export const LOCK_ABI = [
  {
    type: 'function',
    name: 'account',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'address',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'token',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'address',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'factory',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'address',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'minContestWindow',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'uint64',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'confirmWindow',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'uint64',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'rulingDelay',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'uint64',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'rulingKeyEnd',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'uint64',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'day90',
    inputs: [],
    outputs: [
      {
        name: '',
        type: 'uint64',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'commitment',
    inputs: [
      {
        name: 'commitmentId',
        type: 'bytes32',
      },
      {
        name: 'side',
        type: 'uint8',
      },
    ],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          {
            name: 'state',
            type: 'uint8',
          },
          {
            name: 'hasReport',
            type: 'bool',
          },
          {
            name: 'reportFinal',
            type: 'bool',
          },
          {
            name: 'confirmed',
            type: 'bool',
          },
          {
            name: 'contested',
            type: 'bool',
          },
          {
            name: 'hasRuling',
            type: 'bool',
          },
          {
            name: 'kinds',
            type: 'uint8',
          },
          {
            name: 'reportKind',
            type: 'uint8',
          },
          {
            name: 'reportCount',
            type: 'uint8',
          },
          {
            name: 'pausedBy',
            type: 'uint8',
          },
          {
            name: 'day90ShareBps',
            type: 'uint16',
          },
          {
            name: 'businessEvidence',
            type: 'uint16',
          },
          {
            name: 'supplierEvidence',
            type: 'uint16',
          },
          {
            name: 'freeCancelBy',
            type: 'uint64',
          },
          {
            name: 'acceptBy',
            type: 'uint64',
          },
          {
            name: 'chargeDeadline',
            type: 'uint64',
          },
          {
            name: 'releaseDate',
            type: 'uint64',
          },
          {
            name: 'contestWindow',
            type: 'uint64',
          },
          {
            name: 'reportDeadline',
            type: 'uint64',
          },
          {
            name: 'chargeStart',
            type: 'uint64',
          },
          {
            name: 'pausedAt',
            type: 'uint64',
          },
          {
            name: 'rulingPostedAt',
            type: 'uint64',
          },
          {
            name: 'reportedAt',
            type: 'uint64',
          },
          {
            name: 'amount',
            type: 'uint128',
          },
          {
            name: 'held',
            type: 'uint128',
          },
          {
            name: 'reportAmount',
            type: 'uint128',
          },
          {
            name: 'rulingToSupplier',
            type: 'uint128',
          },
          {
            name: 'supplier',
            type: 'address',
          },
          {
            name: 'supplierSigner',
            type: 'address',
          },
          {
            name: 'payout',
            type: 'address',
          },
          {
            name: 'arbiter',
            type: 'address',
          },
          {
            name: 'rulingByArbiter',
            type: 'bool',
          },
          {
            name: 'fundedBy',
            type: 'address',
          },
          {
            name: 'termsHash',
            type: 'bytes32',
          },
          {
            name: 'mandateHash',
            type: 'bytes32',
          },
          {
            name: 'approvalHash',
            type: 'bytes32',
          },
          {
            name: 'reportEvidence',
            type: 'bytes32',
          },
          {
            name: 'most',
            type: 'uint128[4]',
          },
          {
            name: 'earliest',
            type: 'uint64[4]',
          },
          {
            name: 'firstReportAt',
            type: 'uint64[4]',
          },
        ],
      },
    ],
    stateMutability: 'view',
  },
] as const

/**
 * The lock factory's functions, as the testnet factory declares them, defined once for every
 * package. The Tempo reader calls `isLock` to learn whether the factory created a lock. Anyone can
 * call `createLock` to create an account's lock, at the address `lockAddress` gives before it
 * exists, and an account has one lock.
 */
export const FACTORY_ABI = [
  {
    type: 'function',
    name: 'isLock',
    inputs: [
      {
        name: 'lock',
        type: 'address',
      },
    ],
    outputs: [
      {
        name: '',
        type: 'bool',
      },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'createLock',
    inputs: [
      {
        name: 'account',
        type: 'address',
      },
    ],
    outputs: [
      {
        name: 'lock',
        type: 'address',
      },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'lockAddress',
    inputs: [
      {
        name: 'account',
        type: 'address',
      },
    ],
    outputs: [
      {
        name: '',
        type: 'address',
      },
    ],
    stateMutability: 'view',
  },
] as const

/**
 * The event the factory logs for each lock it creates, as the testnet factory declares it. Its
 * logs from the block the factory was created in name every lock the factory made.
 */
export const FACTORY_EVENTS_ABI = [
  {
    type: 'event',
    name: 'LockCreated',
    inputs: [
      { name: 'account', type: 'address', indexed: true },
      { name: 'lock', type: 'address', indexed: false },
    ],
    anonymous: false,
  },
] as const

/**
 * The lock's events that open and end one side of a commitment, as the testnet lock declares
 * them. `Reserved` opens a side, and `Released`, `Charged` and `Resolved` each end one. Every other
 * step a side takes, such as an acceptance or a report, comes between the two. Each indexes only
 * the commitment id, so a reader can follow one commitment by its topic.
 */
export const LOCK_EVENTS_ABI = [
  {
    type: 'event',
    name: 'Reserved',
    inputs: [
      { name: 'commitmentId', type: 'bytes32', indexed: true },
      { name: 'side', type: 'uint8', indexed: false },
      { name: 'termsHash', type: 'bytes32', indexed: false },
      { name: 'mandateHash', type: 'bytes32', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'supplier', type: 'address', indexed: false },
      { name: 'payout', type: 'address', indexed: false },
      { name: 'fundedBy', type: 'address', indexed: false },
      { name: 'approvalNonce', type: 'uint256', indexed: false },
      { name: 'approvalHash', type: 'bytes32', indexed: false },
    ],
    anonymous: false,
  },
  {
    type: 'event',
    name: 'Released',
    inputs: [
      { name: 'commitmentId', type: 'bytes32', indexed: true },
      { name: 'side', type: 'uint8', indexed: false },
      { name: 'termsHash', type: 'bytes32', indexed: false },
      { name: 'cause', type: 'uint8', indexed: false },
      { name: 'reason', type: 'uint8', indexed: false },
      { name: 'evidenceHash', type: 'bytes32', indexed: false },
      { name: 'returned', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
  {
    type: 'event',
    name: 'Charged',
    inputs: [
      { name: 'commitmentId', type: 'bytes32', indexed: true },
      { name: 'side', type: 'uint8', indexed: false },
      { name: 'termsHash', type: 'bytes32', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'evidenceHash', type: 'bytes32', indexed: false },
    ],
    anonymous: false,
  },
  {
    type: 'event',
    name: 'Resolved',
    inputs: [
      { name: 'commitmentId', type: 'bytes32', indexed: true },
      { name: 'side', type: 'uint8', indexed: false },
      { name: 'termsHash', type: 'bytes32', indexed: false },
      { name: 'byRuling', type: 'bool', indexed: false },
      { name: 'toSupplier', type: 'uint256', indexed: false },
      { name: 'toBusiness', type: 'uint256', indexed: false },
      { name: 'evidenceHash', type: 'bytes32', indexed: false },
    ],
    anonymous: false,
  },
] as const

/**
 * The lock's event for a charge it pauses for a ruling, which the lock's day-90 default settles if
 * nobody rules, as the testnet lock declares it. A contest logs it with the business's reason code
 * and its statement hash as `evidenceHash`. A report Avow didn't answer in time and Avow's own pause
 * log it too, each with its own cause.
 */
export const LOCK_PAUSED_EVENT_ABI = [
  {
    type: 'event',
    name: 'Paused',
    inputs: [
      { name: 'commitmentId', type: 'bytes32', indexed: true },
      { name: 'side', type: 'uint8', indexed: false },
      { name: 'termsHash', type: 'bytes32', indexed: false },
      { name: 'cause', type: 'uint8', indexed: false },
      { name: 'pausedAt', type: 'uint64', indexed: false },
      { name: 'reasonCode', type: 'uint16', indexed: false },
      { name: 'evidenceHash', type: 'bytes32', indexed: false },
      { name: 'returned', type: 'uint256', indexed: false },
    ],
    anonymous: false,
  },
] as const

/**
 * What paused a charge, by the code the lock stores as a commitment's `pausedBy` and logs as the
 * `Paused` event's `cause`. The spec holds the table, beside the lock's other numbers.
 */
export { PAUSE_CAUSES } from '@avow-finance/spec'

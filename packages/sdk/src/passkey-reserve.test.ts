import {
  type Approval,
  EXPIRING_NONCE_KEY,
  MESSAGE_VERSIONS,
  PASSKEY_FUNDING_KEY,
  type Signed,
  wrapKeychainV2,
} from '@avow-finance/spec'
import { KeyAuthorization, SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import { type Address, type Hex, keccak256 } from 'viem'
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { type Call, reserveCalls } from './lock.js'
import { passkeyBookingCheck } from './passkey-reserve.js'
import { ARBITER, CHAIN_ID, D, id, LOCK, NOW, TOKEN } from './test/fixture.js'

const root = privateKeyToAccount(generatePrivateKey())
/** A key on the account that isn't its root, as a connector's or an agent's is. */
const agent = privateKeyToAccount(generatePrivateKey())
const supplier: Address = '0x0000000000000000000000000000000000005a11'
const VALID_BEFORE = Number(NOW) + 25

/** Avow's approval of one reserve, for the account's root key. */
function approved(change: Partial<Approval> = {}): Signed<Approval> {
  return {
    type: 'Approval',
    schemaVersion: MESSAGE_VERSIONS.Approval,
    chainId: CHAIN_ID,
    lock: LOCK,
    message: {
      commitmentId: id('commitment-1'),
      side: 'buyer',
      token: TOKEN.token,
      amount: 76_800_000n,
      supplier,
      supplierSigner: '0x0000000000000000000000000000000000005a12',
      payee: '0x000000000000000000000000000000000000beef',
      freeCancelBy: NOW + 600n,
      acceptBy: NOW + 900n,
      chargeDeadline: NOW + 86_400n,
      releaseDate: NOW + 2n * 86_400n,
      contestWindow: 86_400n,
      charges: [],
      day90SupplierShareBps: 5000,
      arbiter: ARBITER,
      termsHash: id('terms'),
      mandateHash: id('mandate'),
      capPerCommitment: 76_800_000n,
      capOpenReserves: 76_800_000n,
      fundingKey: PASSKEY_FUNDING_KEY,
      nonce: 7n,
      expiry: NOW + 120n,
      ...change,
    },
    // The lock checks Avow's signature. Nothing here reads it but as bytes of the call.
    signature: `0x${'5a'.repeat(65)}`,
  }
}

const reserve = approved()
const funding = reserveCalls(reserve, D)
const [allow, fund] = funding as [Call, Call]

/** A Tempo transaction with these calls, as the page signs one, or as `o` changes it. */
async function signedTx(
  calls: Call[],
  o: {
    key?: PrivateKeyAccount
    asAccessKey?: boolean
    chainId?: number
    nonceKey?: bigint
    validBefore?: number | null
    feePayer?: boolean
    /** Any other field of the transaction. */
    also?: object
  } = {},
): Promise<Hex> {
  const tx = TxEnvelopeTempo.from({
    chainId: o.chainId ?? CHAIN_ID,
    calls,
    nonce: 0n,
    gas: 5_000_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    feeToken: TOKEN.token,
    nonceKey: o.nonceKey ?? EXPIRING_NONCE_KEY,
    ...(o.validBefore === null ? {} : { validBefore: o.validBefore ?? VALID_BEFORE }),
    ...(o.feePayer ? { feePayerSignature: null } : {}),
    ...o.also,
  } as never)
  const key = o.key ?? root
  if (o.asAccessKey) {
    const payload = TxEnvelopeTempo.getSignPayload(tx, { from: root.address })
    const inner = await key.sign({ hash: payload })
    const signature = SignatureEnvelope.deserialize(wrapKeychainV2(root.address, inner))
    return TxEnvelopeTempo.serialize(tx, { signature })
  }
  const signature = await key.sign({ hash: TxEnvelopeTempo.getSignPayload(tx) })
  return TxEnvelopeTempo.serialize(tx, { signature: SignatureEnvelope.deserialize(signature) })
}

describe('a booking the passkey funds', () => {
  const c = { reserve, account: root.address, domain: D, now: NOW }
  const check = async (calls: Call[], o: Parameters<typeof signedTx>[1] = {}) =>
    passkeyBookingCheck({ transaction: await signedTx(calls, o) }, c)

  it("is taken when the account's root key signed exactly the reserve, and says when it lapses", async () => {
    const transaction = await signedTx(funding)
    expect(passkeyBookingCheck({ transaction }, c)).toEqual({
      ok: true,
      transaction: keccak256(transaction),
      validBefore: BigInt(VALID_BEFORE),
    })
  })

  it("refuses an agent's key signing for the account, so a connector's key never funds one", async () => {
    const enveloped = await check(funding, { key: agent, asAccessKey: true })
    expect(enveloped).toMatchObject({ ok: false, detail: expect.stringMatching(/root key/) })
    const bare = await check(funding, { key: agent })
    expect(bare).toMatchObject({ ok: false, detail: expect.stringMatching(/root key/) })
  })

  it('refuses a transaction that could land later: no end, or another nonce lane', async () => {
    expect(await check(funding, { validBefore: null })).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/expiring nonce lane/),
    })
    for (const nonceKey of [0n, 7n, EXPIRING_NONCE_KEY - 1n]) {
      expect((await check(funding, { nonceKey })).ok).toBe(false)
    }
  })

  it('refuses a transaction that does anything beside the reserve', async () => {
    const extra = { to: TOKEN.token, data: '0xa9059cbb' as Hex }
    for (const calls of [[...funding, extra], [extra, ...funding], [fund], [allow]]) {
      expect(await check(calls)).toMatchObject({
        ok: false,
        detail: expect.stringMatching(/exactly the reserve/),
      })
    }
  })

  it('refuses one that also puts a key on the account, or sends money with a call', async () => {
    const added = KeyAuthorization.from({
      address: agent.address,
      type: 'secp256k1',
      chainId: BigInt(CHAIN_ID),
    })
    const keyAuthorization = KeyAuthorization.from(added, {
      signature: SignatureEnvelope.from(
        await root.sign({ hash: KeyAuthorization.getSignPayload(added) }),
      ) as never,
    })
    const paid = funding.map((call) => ({ ...call, value: 1n })) as Call[]
    for (const sent of [await check(funding, { also: { keyAuthorization } }), await check(paid)]) {
      expect(sent).toMatchObject({
        ok: false,
        detail: expect.stringMatching(/exactly the reserve/),
      })
    }
  })

  it('refuses one good for more than a minute, or too short to land', async () => {
    const at = (seconds: number) => check(funding, { validBefore: Number(NOW) + seconds })
    expect((await at(60)).ok).toBe(true)
    for (const seconds of [61, 3_600, 1]) {
      expect(await at(seconds)).toMatchObject({
        ok: false,
        detail: expect.stringMatching(/stops being good/),
      })
    }
  })

  it('refuses a reserve for other terms than the ones Avow approved for the request', async () => {
    const other = reserveCalls(approved({ termsHash: id('other terms') }), D)
    expect((await check(other)).ok).toBe(false)
  })

  it('refuses a transaction with a fee payer, for another chain, or that reads as none', async () => {
    expect((await check(funding, { feePayer: true })).ok).toBe(false)
    expect((await check(funding, { chainId: CHAIN_ID + 1 })).ok).toBe(false)
    expect(passkeyBookingCheck({ transaction: '0x1234' }, c).ok).toBe(false)
  })
})

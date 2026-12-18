/** What `useSharedBusiness` needs of a sandbox store, which every `SandboxStore` has. */
interface BusinessStore {
  write(item: 'business', text: string): Promise<void>
}

export declare const SHARED_BUSINESS: 'AVOW_LIVE_BUSINESS'
export declare const BUYER_BUSINESS: 'AVOW_LIVE_BUYER'
export declare const LIVE_PASSPHRASE: string
export declare const RUN_FIRST: Readonly<Record<string, string>>
export declare const OWN_BUSINESS: Readonly<Record<string, string>>
export declare const ON_BUYER: Readonly<Record<string, string>>
export declare const BY_HAND: Readonly<Record<string, string>>
export declare const LIVE_SUPPLIER: { id: string; url: string }
export declare function makeSharedBusiness(dir: string, name?: string): Promise<void>
export declare function useSharedBusiness(
  store: BusinessStore,
  env?: Record<string, string | undefined>,
  named?: typeof SHARED_BUSINESS | typeof BUYER_BUSINESS,
): Promise<boolean>

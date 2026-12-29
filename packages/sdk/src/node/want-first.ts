import { DEMO_GPU_SUPPLIER } from '@avow-finance/spec'
import { loadRequestItem } from '../sandbox/connect.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'

/**
 * What every answer an agent reads before it holds authority says about a purchase, so a model
 * that starts anywhere, at status, connect or set_up_avow, takes `want` for a stated need. `want`
 * proposes the business and one booking at an agreed price together, behind one link and one
 * passkey, which a setup built by hand can't do. Avow's demo GPU supplier is the one exception,
 * since only `book` reaches it, and Avow's own quickstart prompt books it.
 */
export const WANT_FIRST = `When your person says what they want to buy, call want with their words. It sets up the business and the booking together, with one link and one passkey, so don't call set_up_avow or test_sellers first. The one exception is Avow's demo GPU supplier, ${DEMO_GPU_SUPPLIER}, which only book reaches, so when your person asks for it by name, set up with set_up_avow naming that supplier and then call book.`

/**
 * When to give a new business's name and country, said wherever the model is told a setup can carry
 * them. Whatever's left out is settled on the setup page, so neither is worth stopping a first run for.
 */
export const BUSINESS_IF_SAID =
  "Give the business's name or country only when your person told you it, exactly as they said it. Otherwise leave it out, never ask for it first and never make one up, since your person can choose the name on the setup page, which reads the country from their browser."

/**
 * Where a purchase goes once the agent holds authority. A folder whose mandate, or whose ask,
 * names Avow's demo GPU supplier hears that book reaches it and want reaches the rest.
 */
export const buyWith = (demoGpu: boolean): string =>
  demoGpu
    ? `For Avow's demo GPU supplier (${DEMO_GPU_SUPPLIER}), call book, since want can't reach it. For anything else your person wants to buy, call want with their words.`
    : 'To buy what your person asked for, call want with their words, which finds the seller and books within these limits.'

/** What an agent waiting for its approval does next for a purchase. */
export const onceConnected = (demoGpu: boolean): string =>
  demoGpu
    ? `Once connected, call book for Avow's demo GPU supplier (${DEMO_GPU_SUPPLIER}), and want with your person's words for anything else they want to buy.`
    : "Once connected, call want with your person's words for anything they want to buy."

/** Whether a list of suppliers names Avow's demo GPU supplier. */
export const namesDemoGpu = (suppliers: readonly string[] | null | undefined): boolean =>
  suppliers?.includes(DEMO_GPU_SUPPLIER) ?? false

/**
 * Whether the folder's agent keeps an adapter for Avow's demo GPU supplier, by that supplier's id,
 * which it does only while its newest mandate names it, or, before it holds a mandate,
 * whether its connect ask names that supplier, as Avow's trial does. A file that can't be read
 * names nothing, so the answer falls back to want, which never books anything a mandate doesn't
 * allow.
 */
export async function folderNamesDemoGpu(store: SandboxStore): Promise<boolean> {
  try {
    const item = await loadAgentItem(store)
    if (item) return item.suppliers.some((supplier) => supplier.id === DEMO_GPU_SUPPLIER)
    const asked = await loadRequestItem(store)
    return asked?.trial === true || namesDemoGpu(asked?.proposal?.buyer?.suppliers)
  } catch {
    return false
  }
}

/**
 * What a setup `set_up_avow` proposed adds, since it approves no booking. `want` would have
 * approved one at an agreed price with the same one link.
 */
export const SETUP_BOOKS_NOTHING =
  'This setup approves a budget and no booking. When your person asked to buy something, want would have proposed one booking at an agreed price with this same one link, so call cancel_setup and then want with their words, unless they asked for a budget with no particular purchase.'

import {
  NO_SETUP_CHOICES,
  parseSetupChoices,
  SANDBOX_PATHS,
  type SandboxDeployment,
  type SetupChoices,
} from '@avow-finance/spec'

/** The waits between tries at reading the setup choices, in milliseconds. */
const CHOICES_RETRY_WAITS = [250, 1000]

/**
 * What the deployment says it takes in a setup, or null when it couldn't be read. A deployment that
 * serves no such answer, as one from before budgets does, takes none, which is `NO_SETUP_CHOICES`.
 * A server error, a limit on reads or no answer says nothing of what Avow takes, so it's tried again
 * and then answered as unread, for the caller to say so.
 */
export async function tryReadSetupChoices(
  deployment: Pick<SandboxDeployment, 'apiUrl'>,
  send: typeof fetch,
): Promise<SetupChoices | null> {
  for (let tries = 0; ; tries++) {
    try {
      const response = await send(`${deployment.apiUrl}${SANDBOX_PATHS.setupChoices}`, {
        signal: AbortSignal.timeout(5_000),
      })
      if (response.ok) return parseSetupChoices(await response.json())
      const passing = response.status >= 500 || response.status === 429 || response.status === 408
      if (!passing) return NO_SETUP_CHOICES
    } catch {
      // No answer, or one cut short, which another try may get whole.
    }
    const wait = CHOICES_RETRY_WAITS[tries]
    if (wait === undefined) return null
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

/** Raised when it's unknown whether a deployment takes an agent that only sells. Nothing was sent. */
export class SellingAloneUnread extends Error {
  constructor() {
    super(
      "Avow didn't say whether it connects agents that only sell, so nothing was sent. Try again.",
    )
    this.name = 'SellingAloneUnread'
  }
}

/** Whether a deployment takes an agent that only sells, as its setup choices say. */
export async function takesSellingAlone(
  deployment: Pick<SandboxDeployment, 'apiUrl'>,
  send: typeof fetch,
): Promise<boolean> {
  const choices = await tryReadSetupChoices(deployment, send)
  if (choices === null) throw new SellingAloneUnread()
  return choices.sellerOnly === true
}

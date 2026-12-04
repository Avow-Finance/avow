/** The app's commands, which the walkthrough's steps are held to. */
export const COMMANDS = ['publish', 'mandate', 'serve', 'order'] as const
export type Command = (typeof COMMANDS)[number]

export const HELP = `avow-service-business <command>, run in an agent's folder on Tempo's Moderato testnet

The seller's folder, an agent connected with npx avow-sandbox connect --sell:
  publish    publishes the job offer and writes the file the buyer orders from
  mandate    asks your administrator to sign a seller's mandate with your answers
  serve      books each order's compute, quotes and accepts within the mandate

The buyer's folder, an agent of a second business:
  order <offer file>   orders one job, checks the compute it names, and reserves

Every business here is a test business and every dollar a test dollar.`

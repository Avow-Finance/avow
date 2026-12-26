/**
 * What sends at most one order for a want its folder keeps, however many processes use the folder.
 * The service order and thread paths call it while they hold the store's sending line, so the look,
 * the order they keep and what the folder says of the want change together.
 */
export interface OrderClaim {
  /** Throws a `WantTaken` when the want went out already or was let go, so nothing more is sent. */
  check(): Promise<void>
  /** Says the want went out as `orderId`, once the folder keeps that order and before it's sent. */
  taken(orderId: string): Promise<void>
  /**
   * Says the want waits on a person as `requestId`, at a price its seller holds, before any order.
   * The want stays kept and names the request, so whichever run books it later lets the want go.
   * It does nothing for a want the folder let go meanwhile, since the person has been asked by then.
   */
  asked(requestId: string): Promise<void>
  /** Gives the want back when Avow refused `orderId` outright, so nothing holds it any more. */
  refused(orderId: string): Promise<void>
}

/** Which kind of order a want went out as, a service order or a thread it's bargained for in. */
export type TakenAs = 'order' | 'thread'

/** The want a claim was for went out already, as the order named where the folder knows it. */
export class WantTaken extends Error {
  constructor(readonly order: { orderId: string; as: TakenAs } | null) {
    super(
      order
        ? `This want went out already, as order ${order.orderId}, so nothing more was sent for it.`
        : 'This folder no longer keeps this want, so nothing more was sent for it.',
    )
    this.name = 'WantTaken'
  }
}

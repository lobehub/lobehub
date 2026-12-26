import type { SpendOrigin } from '@lobechat/types';

/** Reject visitor-funded work unless the deployment authorizes that scope. */
export async function assertVisitorBilling(
  _origin: NonNullable<SpendOrigin['visitorShare']>,
  _provider: string,
): Promise<void> {
  throw new Error('Visitor billing is not enabled');
}

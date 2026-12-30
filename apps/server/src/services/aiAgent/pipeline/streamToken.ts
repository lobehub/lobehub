import debug from 'debug';

import { signUserJWT } from '@/libs/trpc/utils/internalJwt';

const log = debug('lobe-server:ai-agent-service');

interface StreamTokenDeps {
  /** Who runs the agent. In a share this is its creator. */
  userId: string;
  withholdGatewayToken: boolean;
}

/**
 * The token a client follows a run with, for either engine. `signUserJWT` mints a full sign-in, so
 * it is always the one of whoever sent the request: a visitor of a share gets their own, on which
 * the gateway registers their runs, and never the one of its creator, which would be access to that
 * account. A run whose token cannot be signed goes on; its client asks for one later.
 */
export const signStreamToken = async (
  { userId, withholdGatewayToken }: StreamTokenDeps,
  visitorUserId?: string,
): Promise<string | undefined> => {
  if (withholdGatewayToken) return;
  try {
    return await signUserJWT(visitorUserId ?? userId);
  } catch {
    log('failed to sign a gateway JWT, gateway auth will be unavailable');
  }
};

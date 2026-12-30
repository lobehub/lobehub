import debug from 'debug';

import { signUserJWT } from '@/libs/trpc/utils/internalJwt';

const log = debug('lobe-server:ai-agent-service');

interface StreamTokenDeps {
  /** Who the run belongs to. */
  userId: string;
  withholdGatewayToken: boolean;
}

/**
 * The token a client follows a run of the Go engine with, for whoever sent the request. A run whose
 * token cannot be signed goes on; its client asks for one later.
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

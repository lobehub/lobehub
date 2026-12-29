import { oidcServiceTarget } from '@/libs/oidc-provider/service';
import { waitForVerificationKeys } from '@/libs/oidc-provider/tokenKeys';

import { probeOidcService } from './forward';

const RETRY_MS = 5000;

/**
 * Resolves once this server can check tokens and pass sign-ins on to the OIDC service, or does not
 * use one. These are two clients, and with a wrong setting the second alone can fail: the server
 * would look healthy while nobody can sign in. Tries until it succeeds, and is only asked at the
 * start, so a service that goes away later takes no server with it.
 */
export const waitForOidcService = async () => {
  await waitForVerificationKeys();
  const service = oidcServiceTarget();
  if (!service) return;
  for (;;) {
    try {
      return await probeOidcService(service);
    } catch (error) {
      console.error('[OIDC] cannot pass requests on to the OIDC service, trying again:', error);
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
};

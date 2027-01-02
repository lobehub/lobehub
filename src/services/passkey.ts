import { PasskeyService as PasskeyRpc } from '@lobechat/proto/api/passkey';

import { createGoApiClient } from '@/libs/trpc/goApi/client';

export interface AccountPasskey {
  /** ID of the credential */
  id: string;
  /** Empty when it has none. */
  name: string;
  /** The domain it is bound to. Empty for an old one, when that was not kept. */
  rpId: string;
}

const call = createGoApiClient(PasskeyRpc);

/**
 * The passkeys the account signs in with, for an app. Better Auth lists them only to a session of
 * the website, which an app does not have. Only the API service in Go has this.
 */
class PasskeyService {
  /** The oldest first. */
  list = async (): Promise<AccountPasskey[]> => {
    const { passkeys } = await call((client, options) => client.listPasskeys({}, options));
    return passkeys.map(({ id, name, rpId }) => ({ id, name, rpId }));
  };
}

export const passkeyService = new PasskeyService();

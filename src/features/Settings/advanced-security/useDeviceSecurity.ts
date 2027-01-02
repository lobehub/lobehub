import type { DeviceKeyStatus, DeviceSecurityFailure } from '@lobechat/electron-client-ipc';
import { useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';

import { deviceKeyService } from '@/services/deviceKey';
import { deviceSecurityService } from '@/services/electron/deviceSecurity';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

const STATUS_KEY = 'desktop-device-security';
const REGISTRATION_KEY = 'desktop-device-security-registration';

/** What went wrong: on the computer, or with the account, whose two halves leave other states. */
export type ActionFailure = DeviceSecurityFailure | 'register' | 'unregister';

class ActionError extends Error {
  constructor(
    readonly failure: ActionFailure,
    cause?: unknown,
  ) {
    super(failure, { cause });
  }
}

const publicKeyOf = (status?: DeviceKeyStatus) =>
  status && status.state !== 'not-enrolled' ? status.publicKey : undefined;

/**
 * Prove to the account's server that this computer has the key, and have it registered there.
 * Returns the key that was registered: the other app may have replaced the one the page shows.
 */
const register = async () => {
  try {
    const challenge = await deviceKeyService.createChallenge();
    const answer = await deviceSecurityService.prove(challenge);
    if (answer.failure) throw new ActionError(answer.failure);
    await deviceKeyService.register({ ...answer.proof, challenge });
    return answer.proof.publicKey;
  } catch (error) {
    throw error instanceof ActionError ? error : new ActionError('register', error);
  }
};

/**
 * This computer's device key, and whether the account has its public half.
 *
 * The key and the code come from the desktop main process and never from the server: people use the
 * code to check what a server tells them. Joining makes the key first and registers it then, and
 * removing goes the other way round, so that what fails in between shows and can be repeated.
 */
export const useDeviceSecurity = () => {
  // Refetched on focus: joining or removing in Lobot changes it too.
  const local = useSWR(STATUS_KEY, deviceSecurityService.getStatus, {
    shouldRetryOnError: false,
  });
  const userId = useUserStore(userProfileSelectors.userId);
  const publicKey = publicKeyOf(local.data);
  // Another account on this computer shares the key, and has to register it too.
  const account = useSWR(
    publicKey && userId ? [REGISTRATION_KEY, userId, publicKey] : null,
    ([, , key]) => deviceKeyService.isRegistered(key),
    { shouldRetryOnError: false },
  );
  const { mutate } = useSWRConfig();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ActionFailure>();

  // Also drops an answer that is on its way and older than what was just done.
  const setRegistered = (key: string, registered: boolean) =>
    mutate([REGISTRATION_KEY, userId, key], registered, { revalidate: false });

  const registerKey = async (shown: string) => {
    const key = await register();
    await setRegistered(key, true);
    if (key !== shown) await local.mutate();
  };

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setFailure(undefined);
    try {
      await action();
    } catch (error) {
      console.error('[DeviceSecurity]', error);
      setFailure(error instanceof ActionError ? error.failure : 'failed');
    } finally {
      setPending(false);
    }
  };

  const change = async (action: () => ReturnType<typeof deviceSecurityService.enroll>) => {
    const result = await action();
    await local.mutate(result.status, { revalidate: false });
    if (result.failure) throw new ActionError(result.failure);
    return result.status;
  };

  return {
    checking: local.isValidating,
    enroll: () =>
      run(async () => {
        const status = await change(deviceSecurityService.enroll);
        // The page shows why the key cannot be used.
        if (status.state === 'enrolled') await registerKey(status.publicKey);
      }),
    error: local.error,
    failure,
    pending,
    refresh: () => {
      setFailure(undefined);
      return local.mutate();
    },
    register: () =>
      run(async () => {
        if (publicKey) await registerKey(publicKey);
      }),
    /** Undefined while it is not known. */
    registered: account.data,
    registration: {
      checking: account.isValidating,
      error: account.error,
      refresh: () => account.mutate(),
    },
    remove: () =>
      run(async () => {
        if (publicKey) {
          try {
            await deviceKeyService.remove(publicKey);
          } catch (error) {
            throw new ActionError('unregister', error);
          }
          await setRegistered(publicKey, false);
        }
        await change(() => deviceSecurityService.remove(publicKey));
      }),
    status: local.data,
  };
};

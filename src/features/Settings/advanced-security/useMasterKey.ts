import type { DeviceSecurityFailure } from '@lobechat/electron-client-ipc';
import { useState } from 'react';
import useSWR from 'swr';

import { deviceKeyService, type RegisteredDevice } from '@/services/deviceKey';
import { deviceSecurityService } from '@/services/electron/deviceSecurity';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { useMasterKeyShares } from './useMasterKeyShares';

/** What went wrong: on the computer, or with the account (`save`). */
export type MasterKeyFailure = DeviceSecurityFailure | 'save';

export type MasterKeyState =
  /** This computer has a share that it cannot open. */
  | 'broken'
  | 'loading'
  | 'load-failed'
  /** The account has no master key. */
  | 'none'
  | 'ready'
  /** There is a master key, on other devices or only kept for recovery, but not on this computer. */
  | 'waiting';

/**
 * The account's master key, as far as this computer is concerned. The key is made and opened in the
 * desktop main process; here and on the server there is only what is encrypted for one device.
 */
export const useMasterKey = (publicKey?: string) => {
  const userId = useUserStore(userProfileSelectors.userId);
  const account = useMasterKeyShares();
  const shares = account.data?.shares;
  const own = shares?.find((share) => share.publicKey === publicKey);
  const check = useSWR(
    userId && own ? ['desktop-master-key-check', userId, own.sealed] : null,
    () => deviceSecurityService.checkMasterKey(userId!, own!),
    { shouldRetryOnError: false },
  );
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<MasterKeyFailure>();

  const stateOf = (): MasterKeyState => {
    if (!account.data) return account.error ? 'load-failed' : 'loading';
    if (!account.data.masterKeyId) return 'none';
    if (!own) return 'waiting';
    if (check.error || check.data?.failure) return 'broken';
    return check.data ? 'ready' : 'loading';
  };

  /** Make a share on this computer, then hand it to the account. */
  const run = async (
    make: () => ReturnType<typeof deviceSecurityService.createMasterKey>,
    save: typeof deviceKeyService.createMasterKey,
  ) => {
    setPending(true);
    setFailure(undefined);
    try {
      const made = await make();
      if (made.failure) return setFailure(made.failure);
      try {
        await save(made.share);
      } catch (error) {
        console.error('[MasterKey]', error);
        setFailure('save');
      }
      // Also after a failure, which can mean that another device changed the master key.
      await account.mutate();
    } catch (error) {
      console.error('[MasterKey]', error);
      setFailure('failed');
    } finally {
      setPending(false);
    }
  };

  return {
    checkFailure: check.data?.failure,
    checking: account.isValidating || check.isValidating,
    create: () =>
      run(() => deviceSecurityService.createMasterKey(userId!), deviceKeyService.createMasterKey),
    failure,
    /** Whether any device can give this computer the master key. */
    onDevices: !!shares?.length,
    /** This computer's share. */
    own,
    pending,
    /** Whether the master key can be had back without a device. */
    recoverable: !!account.data?.recoveryMethods.length,
    refresh: async () => {
      await Promise.all([account.mutate(), check.mutate()]);
    },
    /** Replace the master key of the whole account with a new one. */
    reset: () =>
      run(
        // The new one is made before the old one goes.
        () => deviceSecurityService.createMasterKey(userId!),
        async (share) => {
          const masterKeyId = account.data?.masterKeyId;
          if (masterKeyId) await deviceKeyService.removeMasterKey(masterKeyId);
          await deviceKeyService.createMasterKey(share);
        },
      ),
    /** The key of the device that gave this computer the master key; this computer if it made it. */
    sealedBy: own?.sealedBy,
    /** Give the master key to a device whose security code the person compared. */
    share: ({ encryptionKey, encryptionKeySignature, publicKey: key }: RegisteredDevice) =>
      run(
        () =>
          deviceSecurityService.shareMasterKey(userId!, own!, {
            encryptionKey,
            encryptionKeySignature,
            publicKey: key,
          }),
        deviceKeyService.shareMasterKey,
      ),
    /** Whether no other device has the master key. Without `recoverable`, removing this one deletes it. */
    solelyHere: !!own && shares?.length === 1,
    state: stateOf(),
  };
};

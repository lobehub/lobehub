import { parseRecoveryCode, RECOVERY_CODE_ID } from '@lobechat/device-key';
import type {
  MasterKeyShare,
  PasskeyRequestInfo,
  RecoverMasterKeyParams,
} from '@lobechat/electron-client-ipc';

import { deviceKeyService, type PasskeyPurpose, type RecoveryMethod } from '@/services/deviceKey';
import { deviceSecurityService } from '@/services/electron/deviceSecurity';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import type { MasterKeyFailure } from './useMasterKey';
import { useMasterKeyShares } from './useMasterKeyShares';

/** `mismatch`: the account has nothing that this recovery code or passkey opens. */
export type RecoveryFailure = MasterKeyFailure | 'mismatch';

export interface NewRecoveryCode {
  code: string;
  /** The code works from then on, and the one before does not. */
  enable: () => Promise<RecoveryFailure | undefined>;
}

/**
 * The ways to get the master key back when the devices that have it are gone, and using one on this
 * computer. What is secret about them is made and used in the desktop main process.
 *
 * Nothing here throws: it returns what went wrong.
 */
export const useMasterKeyRecovery = (own?: MasterKeyShare) => {
  const userId = useUserStore(userProfileSelectors.userId)!;
  const account = useMasterKeyShares();

  /** `make` works on this computer, `save` with the account. */
  const attempt = async (run: () => Promise<RecoveryFailure | undefined>) => {
    try {
      return await run();
    } catch (error) {
      console.error('[MasterKeyRecovery]', error);
      return 'failed' as const;
    }
  };
  const save = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      console.error('[MasterKeyRecovery]', error);
      return 'save' as const;
    } finally {
      await account.mutate();
    }
  };

  const recover = async (
    kind: RecoveryMethod['kind'],
    id: string,
    auth: string,
    secret: RecoverMasterKeyParams['secret'],
  ): Promise<RecoveryFailure | undefined> => {
    let recovery;
    try {
      recovery = await deviceKeyService.openRecovery(kind, id, auth);
    } catch (error) {
      console.error('[MasterKeyRecovery]', error);
      return 'save';
    }
    if (!recovery) return 'mismatch';
    const made = await deviceSecurityService.recoverMasterKey({ recovery, secret, userId });
    if (made.failure) return made.failure;
    return save(() => deviceKeyService.shareMasterKey(made.share));
  };

  return {
    addPasskey: (requestId: string, answer: string) =>
      attempt(async () => {
        const made = await deviceSecurityService.addPasskeyRecovery({
          answer,
          own: own!,
          requestId,
          userId,
        });
        if (made.failure) return made.failure;
        return save(() => deviceKeyService.addRecovery(made.recovery, made.name));
      }),
    /** Ask for a passkey in the browser. Nothing when that could not be started. */
    askForPasskey: async (purpose: PasskeyPurpose): Promise<PasskeyRequestInfo | undefined> => {
      try {
        const request = await deviceSecurityService.requestPasskey();
        const { encryptionKey, id, name } = request;
        await deviceKeyService.createPasskeyRequest({ encryptionKey, id, name, purpose });
        return request;
      } catch (error) {
        console.error('[MasterKeyRecovery]', error);
        return undefined;
      }
    },
    /** Make a recovery code. It does nothing until it is enabled. */
    createCode: async (): Promise<NewRecoveryCode | { failure: RecoveryFailure }> => {
      let made: Awaited<ReturnType<typeof deviceSecurityService.createRecoveryCode>> | undefined;
      const failure = await attempt(async () => {
        made = await deviceSecurityService.createRecoveryCode({ own: own!, userId });
        return made.failure;
      });
      if (!made || made.failure) return { failure: failure ?? 'failed' };
      const { code, recovery } = made;
      return { code, enable: () => save(() => deviceKeyService.addRecovery(recovery)) };
    },
    methods: account.data?.recoveryMethods,
    recoverWithCode: (code: string) =>
      attempt(async () => {
        const halves = parseRecoveryCode(code);
        if (!halves) return 'mismatch';
        return recover('code', RECOVERY_CODE_ID, halves.auth, { code });
      }),
    recoverWithPasskey: (requestId: string, answer: string) =>
      attempt(async () => {
        const read = await deviceSecurityService.readPasskeyAuth({ answer, requestId });
        if (read.failure) return read.failure;
        return recover('passkey', read.credentialId, read.auth, { answer, requestId });
      }),
    remove: ({ id, kind }: RecoveryMethod) => save(() => deviceKeyService.removeRecovery(kind, id)),
  };
};

import { parseRecoveryCode, RECOVERY_CODE_ID } from '@lobechat/device-key';
import type {
  MasterKeyShare,
  PasskeyRequestInfo,
  RecoverMasterKeyParams,
} from '@lobechat/electron-client-ipc';

import { deviceKeyService, type PasskeyPurpose, type RecoveryMethod } from '@/services/deviceKey';
import { deviceSecurityService } from '@/services/electron/deviceSecurity';
import { passkeyService } from '@/services/passkey';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import type { MasterKeyFailure } from './useMasterKey';
import { useMasterKeyShares } from './useMasterKeyShares';

/** `mismatch`: the account has nothing that this recovery code or passkey opens. */
export type RecoveryFailure = MasterKeyFailure | 'mismatch';

/**
 * `ended`: the person dismissed the prompt, or has none of the passkeys here. `unsupported`: the
 * passkey cannot derive a secret. `unavailable`: this app cannot ask for it, a browser may.
 */
export type PasskeyHereResult =
  | { failure?: RecoveryFailure; state: 'answered' }
  | { state: 'ended' | 'unavailable' | 'unsupported' };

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
  const passkeyDomain = useServerConfigStore((s) => s.serverConfig.passkeyDomain);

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

  const addPasskey = (requestId: string, answer: string) =>
    attempt(async () => {
      const made = await deviceSecurityService.addPasskeyRecovery({
        answer,
        own: own!,
        requestId,
        userId,
      });
      if (made.failure) return made.failure;
      return save(() => deviceKeyService.addRecovery(made.recovery, made.name));
    });
  const recoverWithPasskey = (requestId: string, answer: string) =>
    attempt(async () => {
      const read = await deviceSecurityService.readPasskeyAuth({ answer, requestId });
      if (read.failure) return read.failure;
      return recover('passkey', read.credentialId, read.auth, { answer, requestId });
    });

  /** The passkeys of the account that can be used for this, as the page in the browser picks them. */
  const usablePasskeys = async (purpose: PasskeyPurpose) => {
    const passkeys = await passkeyService.list();
    const added = new Set(
      account.data?.recoveryMethods.filter(({ kind }) => kind === 'passkey').map(({ id }) => id),
    );
    return passkeys
      .filter(({ id, rpId }) => rpId === passkeyDomain && added.has(id) === (purpose !== 'add'))
      .map(({ id, name }) => ({ id, name }));
  };

  return {
    addPasskey,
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
    recoverWithPasskey,
    remove: ({ id, kind }: RecoveryMethod) => save(() => deviceKeyService.removeRecovery(kind, id)),
    /** Ask for a passkey in this app, and use it. */
    usePasskeyHere: async (purpose: PasskeyPurpose): Promise<PasskeyHereResult> => {
      try {
        // An older server does not say which domain its passkeys have.
        if (!passkeyDomain) return { state: 'unavailable' };
        const passkeys = await usablePasskeys(purpose);
        // The page says what is missing, and where passkeys are added.
        if (passkeys.length === 0) return { state: 'unavailable' };
        const result = await deviceSecurityService.usePasskey({ passkeys, rpId: passkeyDomain });
        if (result.state !== 'answered') return { state: result.state };
        const use = purpose === 'add' ? addPasskey : recoverWithPasskey;
        return { failure: await use(result.requestId, result.answer), state: 'answered' };
      } catch (error) {
        console.error('[MasterKeyRecovery]', error);
        return { state: 'unavailable' };
      }
    },
  };
};

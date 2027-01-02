import { homedir, hostname } from 'node:os';
import path from 'node:path';

import {
  createRecoveryCode,
  type DeviceEncryptionKey,
  type DeviceKeyStatus,
  fromBase64Url,
  type MasterKeyShare,
  parseRecoveryCode,
  RECOVERY_CODE_ID,
  REGISTER_CONTEXT,
} from '@lobechat/device-key';
import {
  deriveFromNativePasskey,
  DeviceKeyError,
  DeviceKeyStore,
  isPasskeyDomainOf,
  MasterKeyVault,
  PasskeyRequests,
  RecoveryMismatchError,
} from '@lobechat/device-key/node';
import { sealPasskeyAnswer } from '@lobechat/device-key/passkey';
import type {
  AddPasskeyRecoveryParams,
  CreateRecoveryCodeParams,
  DeviceSecurityFailure,
  DeviceSecurityProofResult,
  DeviceSecurityResult,
  MasterKeyCheckResult,
  MasterKeyShareResult,
  PasskeyAnswerParams,
  PasskeyAuthResult,
  PasskeyRecoveryResult,
  PasskeyRequestInfo,
  RecoverMasterKeyParams,
  RecoverMasterKeyResult,
  RecoveryCodeResult,
  UsePasskeyParams,
  UsePasskeyResult,
} from '@lobechat/electron-client-ipc';
import { native } from '@lobechat/electron-device-key';

import { isDev } from '@/const/env';
import RemoteServerConfigCtr from '@/controllers/RemoteServerConfigCtr';
import { createLogger } from '@/utils/logger';

import GatewayConnectionService from './gatewayConnectionSrv';
import { ServiceModule } from './index';

const logger = createLogger('services:DeviceSecuritySrv');

const failureOf = (error: unknown): DeviceSecurityFailure => {
  if (!(error instanceof DeviceKeyError)) return 'failed';
  if (error.code === 'LOCKED') return 'locked';
  if (error.code === 'NOT_ENTITLED' || error.code === 'UNSUPPORTED') return 'app-unsupported';
  return 'failed';
};

/**
 * This computer's device key, for advanced security. LobeHub and Lobot share the key and
 * this directory, so joining or removing in one shows in the other.
 *
 * The page registers the public key with the account, and only asks here for the signature. No
 * connection or command is checked against the key yet. It is unrelated to the identity of one-time
 * secrets (`deviceSecretSrv`).
 */
export default class DeviceSecuritySrv extends ServiceModule {
  private readonly store = new DeviceKeyStore({
    directory: path.join(
      homedir(),
      '.lobehub',
      // A development build must not touch the key of the installed apps.
      isDev ? 'device-security-dev' : 'device-security',
    ),
    native,
  });

  private readonly vault = new MasterKeyVault(this.store);

  private readonly passkeyRequests = new PasskeyRequests();

  getStatus(): Promise<DeviceKeyStatus> {
    return this.store.status();
  }

  enroll(): Promise<DeviceSecurityResult> {
    return this.attempt('Joining', async () => {
      await this.store.enroll();
    });
  }

  /**
   * Show the account's server that this computer has the key, and tell it what others encrypt to for
   * this computer. Signs for nothing else.
   */
  async prove(challenge: string): Promise<DeviceSecurityProofResult> {
    try {
      const status = await this.store.status();
      if (status.state !== 'enrolled') return { failure: 'failed' };
      const { degradedReason, level, publicKey } = status;
      const encryptionKey = await this.store.encryptionKey();
      const signed = await this.store.signAs(REGISTER_CONTEXT, fromBase64Url(challenge));
      // The other app removed and added this computer meanwhile.
      if (encryptionKey.publicKey !== publicKey || signed.publicKey !== publicKey)
        return { failure: 'failed' };
      return {
        proof: {
          ...encryptionKey,
          degradedReason,
          deviceId: await this.app.getService(GatewayConnectionService).resolveCurrentDeviceId(),
          level,
          name: hostname(),
          platform: process.platform,
          signature: signed.signature,
        },
      };
    } catch (error) {
      logger.error('Signing with the device key failed:', error);
      return { failure: failureOf(error) };
    }
  }

  /** Remove the key the page showed; one that the other app has made since then stays. */
  remove(publicKey: string | undefined): Promise<DeviceSecurityResult> {
    return this.attempt('Removing', async () => {
      const { keyDeleted } = await this.store.remove(publicKey);
      if (!keyDeleted) logger.warn('The system could not delete the removed device key');
    });
  }

  /** Make the account's master key. Returns it encrypted for this computer. */
  createMasterKey(userId: string): Promise<MasterKeyShareResult> {
    return this.attemptShare('Creating', () => this.vault.create(userId));
  }

  /** Encrypt the master key for a device whose security code the person compared. */
  shareMasterKey(
    userId: string,
    own: MasterKeyShare,
    device: DeviceEncryptionKey & { publicKey: string },
  ): Promise<MasterKeyShareResult> {
    return this.attemptShare('Sharing', () => this.vault.share(userId, own, device));
  }

  /** Whether this computer can open its share. Nothing uses the master key yet. */
  async checkMasterKey(userId: string, share: MasterKeyShare): Promise<MasterKeyCheckResult> {
    try {
      (await this.vault.open(userId, share)).fill(0);
      return {};
    } catch (error) {
      logger.error('Opening the master key failed:', error);
      return { failure: failureOf(error) };
    }
  }

  /**
   * Make a recovery code and encrypt the master key with it. The code goes to the page for the person
   * to keep, and nowhere else.
   */
  createRecoveryCode({ own, userId }: CreateRecoveryCodeParams): Promise<RecoveryCodeResult> {
    return this.attemptRecovery('Making a recovery code', async () => {
      const code = createRecoveryCode();
      const recovery = await this.vault.keepForRecovery(
        userId,
        own,
        { id: RECOVERY_CODE_ID, kind: 'code' },
        parseRecoveryCode(code)!,
      );
      return { code, recovery };
    });
  }

  /** Ask for a passkey in the browser. It replaces the request before. */
  requestPasskey(): PasskeyRequestInfo {
    return { ...this.passkeyRequests.create(), name: hostname() };
  }

  /**
   * Ask the system for a passkey, in this app. What it derives stays in this process: the answer is
   * encrypted for the request like that of the page in the browser, and used the same way.
   */
  async usePasskey({ passkeys, rpId }: UsePasskeyParams): Promise<UsePasskeyResult> {
    try {
      const server = await this.app.getController(RemoteServerConfigCtr).getRemoteServerUrl();
      if (!isPasskeyDomainOf(server ?? '', rpId)) {
        logger.warn('The server may not ask for passkeys of its domain in this app');
        return { state: 'unavailable' };
      }
      const result = await deriveFromNativePasskey(native, {
        credentialIds: passkeys.map(({ id }) => id),
        rpId,
        window: this.app.browserManager.getMainWindow().browserWindow.getNativeWindowHandle(),
      });
      if (result.state !== 'derived') {
        if (result.state === 'unavailable' && result.error)
          logger.warn('Could not ask for a passkey in this app:', result.error);
        return { state: result.state };
      }
      const { credentialId, derived } = result;
      const name = passkeys.find(({ id }) => id === credentialId)?.name ?? '';
      const { encryptionKey, id } = this.passkeyRequests.create();
      const answer = await sealPasskeyAnswer(encryptionKey, { credentialId, derived, name });
      derived.fill(0);
      return { answer, requestId: id, state: 'answered' };
    } catch (error) {
      logger.error('Using a passkey in this app failed:', error);
      return { state: 'unavailable' };
    }
  }

  /** Encrypt the master key with what the passkey derived. */
  addPasskeyRecovery({
    answer,
    own,
    requestId,
    userId,
  }: AddPasskeyRecoveryParams): Promise<PasskeyRecoveryResult> {
    return this.attemptRecovery('Keeping the master key for a passkey', async () => {
      const { credentialId, name, ...secret } = await this.passkeyRequests.read(requestId, answer);
      const recovery = await this.vault.keepForRecovery(
        userId,
        own,
        { id: credentialId, kind: 'passkey' },
        secret,
      );
      this.passkeyRequests.clear();
      return { name, recovery };
    });
  }

  /** What the server asks for before it returns what was kept for the passkey. */
  readPasskeyAuth({ answer, requestId }: PasskeyAnswerParams): Promise<PasskeyAuthResult> {
    return this.attemptRecovery('Reading the answer of a passkey', async () => {
      const { auth, credentialId } = await this.passkeyRequests.read(requestId, answer);
      return { auth, credentialId };
    });
  }

  /** Get the master key back. Returns it encrypted for this computer. */
  async recoverMasterKey({
    recovery,
    secret,
    userId,
  }: RecoverMasterKeyParams): Promise<RecoverMasterKeyResult> {
    try {
      const half =
        'code' in secret
          ? parseRecoveryCode(secret.code)
          : await this.passkeyRequests.read(secret.requestId, secret.answer);
      if (!half) return { failure: 'mismatch' };
      const share = await this.vault.recover(userId, recovery, half);
      this.passkeyRequests.clear();
      return { share };
    } catch (error) {
      logger.error('Recovering the master key failed:', error);
      return { failure: error instanceof RecoveryMismatchError ? 'mismatch' : failureOf(error) };
    }
  }

  /** Put a key that stopped working in the log early; Settings checks again when it opens. */
  async checkAtStartup() {
    try {
      const backend = await this.store.backend();
      // A keyring can ask for its password, which must not pop up because the app started.
      if (!backend || backend === 'keyring') return;
      const status = await this.store.status();
      if (status.state === 'unavailable')
        logger.error(`The device key cannot be used: ${status.problem}`);
    } catch (error) {
      logger.error('Could not check the device key:', error);
    }
  }

  private async attemptShare(
    action: string,
    run: () => Promise<MasterKeyShare>,
  ): Promise<MasterKeyShareResult> {
    try {
      return { share: await run() };
    } catch (error) {
      logger.error(`${action} the master key failed:`, error);
      return { failure: failureOf(error) };
    }
  }

  private async attemptRecovery<T>(
    action: string,
    run: () => Promise<T>,
  ): Promise<T | { failure: DeviceSecurityFailure }> {
    try {
      return await run();
    } catch (error) {
      logger.error(`${action} failed:`, error);
      return { failure: failureOf(error) };
    }
  }

  private async attempt(action: string, run: () => Promise<void>): Promise<DeviceSecurityResult> {
    let failure: DeviceSecurityFailure | undefined;
    try {
      await run();
    } catch (error) {
      logger.error(`${action} advanced security failed:`, error);
      failure = failureOf(error);
    }
    return { failure, status: await this.store.status() };
  }
}

import { homedir, hostname } from 'node:os';
import path from 'node:path';

import { type DeviceKeyStatus, fromBase64Url, REGISTER_CONTEXT } from '@lobechat/device-key';
import { DeviceKeyError, DeviceKeyStore } from '@lobechat/device-key/node';
import type {
  DeviceSecurityFailure,
  DeviceSecurityProofResult,
  DeviceSecurityResult,
} from '@lobechat/electron-client-ipc';
import { native } from '@lobechat/electron-device-key';

import { isDev } from '@/const/env';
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

  getStatus(): Promise<DeviceKeyStatus> {
    return this.store.status();
  }

  enroll(): Promise<DeviceSecurityResult> {
    return this.attempt('Joining', async () => {
      await this.store.enroll();
    });
  }

  /** Show the account's server that this computer has the key. Signs for nothing else. */
  async prove(challenge: string): Promise<DeviceSecurityProofResult> {
    try {
      const status = await this.store.status();
      if (status.state !== 'enrolled') return { failure: 'failed' };
      const { degradedReason, level, publicKey } = status;
      const signature = await this.store.sign(REGISTER_CONTEXT, fromBase64Url(challenge));
      return {
        proof: {
          degradedReason,
          deviceId: await this.app.getService(GatewayConnectionService).resolveCurrentDeviceId(),
          level,
          name: hostname(),
          platform: process.platform,
          publicKey,
          signature,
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

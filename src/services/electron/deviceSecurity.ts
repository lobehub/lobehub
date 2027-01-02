import type {
  DeviceKeyStatus,
  DeviceSecurityProofResult,
  DeviceSecurityResult,
} from '@lobechat/electron-client-ipc';

import { ensureElectronIpc } from '@/utils/electron/ipc';

/** This computer's device key; only the desktop app has one. */
class DeviceSecurityService {
  getStatus = async (): Promise<DeviceKeyStatus> => {
    return ensureElectronIpc().deviceSecurity.getStatus();
  };

  enroll = async (): Promise<DeviceSecurityResult> => {
    return ensureElectronIpc().deviceSecurity.enroll();
  };

  /** Sign the challenge of the account's server with this computer's key. */
  prove = async (challenge: string): Promise<DeviceSecurityProofResult> => {
    return ensureElectronIpc().deviceSecurity.prove(challenge);
  };

  /** `publicKey` is the key to remove, none when its record is damaged. */
  remove = async (publicKey: string | undefined): Promise<DeviceSecurityResult> => {
    return ensureElectronIpc().deviceSecurity.remove(publicKey);
  };
}

export const deviceSecurityService = new DeviceSecurityService();

import type {
  AddPasskeyRecoveryParams,
  CreateRecoveryCodeParams,
  DeviceEncryptionKey,
  DeviceKeyStatus,
  DeviceSecurityProofResult,
  DeviceSecurityResult,
  MasterKeyCheckResult,
  MasterKeyShare,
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

  /** Make the account's master key. Only its encrypted form for this computer comes back. */
  createMasterKey = async (userId: string): Promise<MasterKeyShareResult> => {
    return ensureElectronIpc().deviceSecurity.createMasterKey(userId);
  };

  /** Encrypt the master key for another device. `own` is this computer's share. */
  shareMasterKey = async (
    userId: string,
    own: MasterKeyShare,
    device: DeviceEncryptionKey & { publicKey: string },
  ): Promise<MasterKeyShareResult> => {
    return ensureElectronIpc().deviceSecurity.shareMasterKey({ device, own, userId });
  };

  /** Whether this computer can open its share of the master key. */
  checkMasterKey = async (userId: string, share: MasterKeyShare): Promise<MasterKeyCheckResult> => {
    return ensureElectronIpc().deviceSecurity.checkMasterKey({ share, userId });
  };

  /** Make a recovery code. It works once the account has what comes with it. */
  createRecoveryCode = async (params: CreateRecoveryCodeParams): Promise<RecoveryCodeResult> => {
    return ensureElectronIpc().deviceSecurity.createRecoveryCode(params);
  };

  /** Prepare to ask for a passkey in the browser. The request before cannot be answered any more. */
  requestPasskey = async (): Promise<PasskeyRequestInfo> => {
    return ensureElectronIpc().deviceSecurity.requestPasskey();
  };

  /** Ask the system for a passkey in this app. The request before cannot be answered any more. */
  usePasskey = async (params: UsePasskeyParams): Promise<UsePasskeyResult> => {
    return ensureElectronIpc().deviceSecurity.usePasskey(params);
  };

  addPasskeyRecovery = async (params: AddPasskeyRecoveryParams): Promise<PasskeyRecoveryResult> => {
    return ensureElectronIpc().deviceSecurity.addPasskeyRecovery(params);
  };

  readPasskeyAuth = async (params: PasskeyAnswerParams): Promise<PasskeyAuthResult> => {
    return ensureElectronIpc().deviceSecurity.readPasskeyAuth(params);
  };

  /** Make this computer's share from what the account kept for a way to recover the master key. */
  recoverMasterKey = async (params: RecoverMasterKeyParams): Promise<RecoverMasterKeyResult> => {
    return ensureElectronIpc().deviceSecurity.recoverMasterKey(params);
  };
}

export const deviceSecurityService = new DeviceSecurityService();

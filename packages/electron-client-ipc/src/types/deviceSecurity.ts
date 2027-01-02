import type {
  DeviceEncryptionKey,
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyStatus,
  MasterKeyShare,
} from '@lobechat/device-key';

export type {
  DeviceEncryptionKey,
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyProblem,
  DeviceKeyStatus,
  MasterKeyShare,
} from '@lobechat/device-key';

/** Why joining or removing did not happen; nothing changed on the device. */
export type DeviceSecurityFailure =
  /** This build cannot reach the key store: update the app, or use the other one. */
  | 'app-unsupported'
  | 'failed'
  /** The system's key store is locked, or the person dismissed the prompt to unlock it. */
  | 'locked';

/** What Settings → Trusted devices shows after an action. */
export interface DeviceSecurityResult {
  failure?: DeviceSecurityFailure;
  status: DeviceKeyStatus;
}

/** What this computer says to register its key with the account, signed with the key. */
export interface DeviceSecurityProof extends DeviceEncryptionKey {
  degradedReason?: DeviceKeyDegradedReason;
  /** The one this computer has in the person's own list of devices. */
  deviceId?: string;
  level: DeviceKeyLevel;
  /** The computer's name, for the person's list of devices. */
  name: string;
  platform: string;
  publicKey: string;
  signature: string;
}

export type DeviceSecurityProofResult =
  { failure: DeviceSecurityFailure } | { failure?: undefined; proof: DeviceSecurityProof };

/** The master key itself never leaves the main process, only what is encrypted for one device. */
export type MasterKeyShareResult =
  { failure: DeviceSecurityFailure } | { failure?: undefined; share: MasterKeyShare };

/** Without a failure, this computer can open its share of the master key. */
export interface MasterKeyCheckResult {
  failure?: DeviceSecurityFailure;
}

// Calls to the main process carry one argument; any after it are dropped.
export interface CheckMasterKeyParams {
  share: MasterKeyShare;
  userId: string;
}

export interface ShareMasterKeyParams {
  device: DeviceEncryptionKey & { publicKey: string };
  /** This computer's share, which holds the master key to pass on. */
  own: MasterKeyShare;
  userId: string;
}

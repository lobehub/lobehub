import type {
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyStatus,
} from '@lobechat/device-key';

export type {
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyProblem,
  DeviceKeyStatus,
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
export interface DeviceSecurityProof {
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

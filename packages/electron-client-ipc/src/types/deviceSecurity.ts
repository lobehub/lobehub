import type {
  DeviceEncryptionKey,
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyStatus,
  MasterKeyRecovery,
  MasterKeyShare,
  SealedRecovery,
} from '@lobechat/device-key';

export type {
  DeviceEncryptionKey,
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyProblem,
  DeviceKeyStatus,
  MasterKeyRecovery,
  MasterKeyShare,
  RecoveryKind,
  SealedRecovery,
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

/** The master key as it is kept for a passkey, with the name the account has for that. */
export type PasskeyRecoveryResult =
  | { failure: DeviceSecurityFailure }
  | { failure?: undefined; name: string; recovery: MasterKeyRecovery };

/** `code` is only for the person: it is in no log and no file. */
export type RecoveryCodeResult =
  | { failure: DeviceSecurityFailure }
  | { code: string; failure?: undefined; recovery: MasterKeyRecovery };

/** What a page in the browser needs to know to answer with a passkey. */
export interface PasskeyRequestInfo {
  /** The page shows the same one. */
  confirmCode: string;
  encryptionKey: string;
  id: string;
  /** The computer's name. */
  name: string;
}

/** Ask the system for a passkey, without the browser. */
export interface UsePasskeyParams {
  /** Those of the account that may answer. */
  passkeys: { id: string; name: string }[];
  /** The domain they belong to. */
  rpId: string;
}

/**
 * `answered` is like the answer of the page in the browser. `ended`: the person dismissed the prompt,
 * or has none of the passkeys here. `unsupported`: the passkey cannot derive a secret. `unavailable`:
 * it takes the browser on this computer.
 */
export type UsePasskeyResult =
  | ({ state: 'answered' } & PasskeyAnswerParams)
  | { state: 'ended' | 'unavailable' | 'unsupported' };

/** The half of what a passkey derives that is for the server. */
export type PasskeyAuthResult =
  { failure: DeviceSecurityFailure } | { auth: string; credentialId: string; failure?: undefined };

/** `mismatch`: the recovery code or the passkey is not the one the master key was kept for. */
export type RecoverMasterKeyResult =
  { failure: DeviceSecurityFailure | 'mismatch' } | { failure?: undefined; share: MasterKeyShare };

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

export interface CreateRecoveryCodeParams {
  own: MasterKeyShare;
  userId: string;
}

export interface PasskeyAnswerParams {
  answer: string;
  requestId: string;
}

export interface AddPasskeyRecoveryParams extends PasskeyAnswerParams {
  own: MasterKeyShare;
  userId: string;
}

export interface RecoverMasterKeyParams {
  recovery: SealedRecovery;
  secret: PasskeyAnswerParams | { code: string };
  userId: string;
}

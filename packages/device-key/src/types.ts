/**
 * Where a device key lives.
 * - `secure-enclave`, `tpm`: made inside the chip and never leaves it.
 * - `secure-enclave-ml-dsa`: the same, with the post-quantum ML-DSA-65. macOS 26 and later.
 * - `keychain` (macOS), `cng` (Windows), `keyring` (Linux): a software key the OS keeps.
 * - `file`: a software key as plain text in a file only this OS user can read.
 */
export type DeviceKeyBackend =
  'cng' | 'file' | 'keychain' | 'keyring' | 'secure-enclave' | 'secure-enclave-ml-dsa' | 'tpm';

/**
 * Where a key to decrypt with lives. Named as above; `secure-enclave-ml-kem` is the post-quantum
 * ML-KEM-768 in the Secure Enclave of macOS 26 and later.
 */
export type AgreementBackend =
  Exclude<DeviceKeyBackend, 'secure-enclave-ml-dsa'> | 'secure-enclave-ml-kem';

/**
 * The security level, which the apps show as:
 * - `hardware`, high: made in the Secure Enclave or the TPM.
 * - `system`, standard: kept by the keychain, the Windows key store or the keyring.
 * - `file`, not secure: plain text in a file.
 */
export type DeviceKeyLevel = 'file' | 'hardware' | 'system';

/** Why a device did not get a hardware key. */
export type DeviceKeyDegradedReason =
  /** This build is not signed for the shared keychain group, e.g. a development build. */
  | 'app-not-signed'
  /** No usable Secure Enclave or TPM: absent, turned off, or it failed the trial signature. */
  | 'hardware-unavailable'
  /** Linux has no hardware key in this version. */
  | 'linux'
  /** Linux without a usable keyring. */
  | 'no-keyring';

/** Why an enrolled device cannot use its key now. Never answered by making another key. */
export type DeviceKeyProblem =
  /** This build cannot reach the store the key is in; the other app or a newer build can. */
  | 'app-unsupported'
  /** The store failed or is locked; it may work later. */
  | 'key-error'
  /** The key is gone, e.g. the TPM was cleared or the system was reinstalled. */
  | 'key-missing'
  /** The enrolment record cannot be read. */
  | 'record-invalid';

export type DeviceKeyStatus =
  | { state: 'not-enrolled' }
  | {
      degradedReason?: DeviceKeyDegradedReason;
      enrolledAt: number;
      level: DeviceKeyLevel;
      publicKey: string;
      securityCode: string;
      state: 'enrolled';
    }
  | {
      problem: DeviceKeyProblem;
      /** Like the code, missing when the record cannot be read. */
      publicKey?: string;
      securityCode?: string;
      state: 'unavailable';
    };

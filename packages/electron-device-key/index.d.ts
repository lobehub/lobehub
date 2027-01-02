type Backend =
  'cng' | 'file' | 'keychain' | 'keyring' | 'secure-enclave' | 'secure-enclave-ml-dsa' | 'tpm';

/**
 * Rejections carry a `code`: NOT_FOUND, NOT_ENTITLED, LOCKED, UNSUPPORTED or FAILED.
 * Every call runs on a worker thread, since a chip can take a second and a keyring may ask the
 * person to unlock it.
 */
interface NativeBinding {
  /**
   * macOS, Windows. Returns the uncompressed public point (65 bytes), or the ML-DSA-65 public key
   * (1952 bytes).
   */
  createKey: (backend: Backend, keyId: string) => Promise<Uint8Array>;
  deleteKey: (backend: Backend, keyId: string) => Promise<void>;
  /** Linux. */
  deleteSecret: (keyId: string) => Promise<void>;
  /** Linux. */
  readSecret: (keyId: string) => Promise<string>;
  /** Signs a 32-byte digest: DER on macOS, r‖s on Windows, 3309 bytes with ML-DSA-65. */
  signDigest: (backend: Backend, keyId: string, digest: Uint8Array) => Promise<Uint8Array>;
  /** Linux. */
  writeSecret: (keyId: string, secret: string) => Promise<void>;
}

/** Null where the addon is not built or not supported. */
export declare const native: NativeBinding | null;

type Backend =
  'cng' | 'file' | 'keychain' | 'keyring' | 'secure-enclave' | 'secure-enclave-ml-dsa' | 'tpm';
type AgreementBackend = Exclude<Backend, 'secure-enclave-ml-dsa'> | 'secure-enclave-ml-kem';

interface PasskeyQuery {
  /** JSON as in WebAuthn. */
  clientData: Uint8Array;
  credentialIds: Uint8Array[];
  prfInput: Uint8Array;
  /** The domain the passkeys belong to. */
  rpId: string;
  /** What `getNativeWindowHandle` of the window returns. */
  window: Uint8Array;
}

/**
 * Rejections carry a `code`: NOT_FOUND, NOT_ENTITLED, LOCKED, UNSUPPORTED or FAILED.
 * Every call runs on a worker thread, since a chip can take a second and a keyring may ask the
 * person to unlock it.
 */
interface NativeBinding {
  /**
   * macOS, Windows. Decrypts: takes an uncompressed point and returns the SHA-256 of the shared
   * secret, or takes an ML-KEM-768 ciphertext (1088 bytes) and returns the secret in it.
   */
  agree: (backend: AgreementBackend, keyId: string, peer: Uint8Array) => Promise<Uint8Array>;
  /** macOS, Windows. Returns the point, or the ML-KEM-768 public key (1184 bytes). */
  createAgreementKey: (backend: AgreementBackend, keyId: string) => Promise<Uint8Array>;
  /**
   * macOS, Windows. Returns the uncompressed public point (65 bytes), or the ML-DSA-65 public key
   * (1952 bytes).
   */
  createKey: (backend: Backend, keyId: string) => Promise<Uint8Array>;
  deleteKey: (backend: AgreementBackend | Backend, keyId: string) => Promise<void>;
  /** Linux. */
  deleteSecret: (keyId: string) => Promise<void>;
  /**
   * macOS 15, Windows. Has a passkey derive 32 bytes, and returns them followed by its ID. Also
   * rejects with ENDED or NO_PRF. An addon of an older app does not have it.
   */
  deriveFromPasskey?: (query: PasskeyQuery) => Promise<Uint8Array>;
  /** Linux. */
  readSecret: (keyId: string) => Promise<string>;
  /** Signs a 32-byte digest: DER on macOS, r‖s on Windows, 3309 bytes with ML-DSA-65. */
  signDigest: (backend: Backend, keyId: string, digest: Uint8Array) => Promise<Uint8Array>;
  /** Linux. */
  writeSecret: (keyId: string, secret: string) => Promise<void>;
}

/** Null where the addon is not built or not supported. */
export declare const native: NativeBinding | null;

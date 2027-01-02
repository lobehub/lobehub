import type { RecordBackend } from './unattendedViewers';

/** Electron's safeStorage, as far as credentials need it. */
export interface SecretCodec {
  decrypt: (encrypted: Buffer) => string;
  encrypt: (plain: string) => Buffer;
  isAvailable: () => boolean;
}

/**
 * Marks a credential saved since credentials were bound to the viewer's identity key. One saved
 * before has no mark: its publisher no longer accepts it, so it is forgotten when read.
 */
const BOUND = '2:';

/**
 * Viewer side of unattended access: the credential each publisher Mac issued to this device, kept
 * encrypted with the OS keychain. Without secure storage nothing is kept, and the Mac asks again
 * every time rather than a credential sitting on disk in the clear.
 */
export class ViewerCredentials {
  constructor(
    private readonly backend: RecordBackend<string>,
    private readonly codec: SecretCodec,
  ) {}

  /** Returns false when it could not be stored securely. */
  save(publisherDeviceId: string, credential: string): boolean {
    if (!this.codec.isAvailable()) return false;
    this.backend.write({
      ...this.backend.read(),
      [publisherDeviceId]: BOUND + this.codec.encrypt(credential).toString('base64'),
    });
    return true;
  }

  get(publisherDeviceId: string): string | undefined {
    const stored = this.backend.read();
    if (!Object.hasOwn(stored, publisherDeviceId) || !this.codec.isAvailable()) return undefined;
    const value = stored[publisherDeviceId];
    if (!value.startsWith(BOUND)) {
      this.forget(publisherDeviceId);
      return undefined;
    }
    try {
      return this.codec.decrypt(Buffer.from(value.slice(BOUND.length), 'base64'));
    } catch {
      // Keychain reset or another user's data: unusable, so drop it and let the Mac ask.
      this.forget(publisherDeviceId);
      return undefined;
    }
  }

  /** Every Mac's credential that can still be read. */
  all(): Record<string, string> {
    const all: Record<string, string> = {};
    for (const publisherDeviceId of Object.keys(this.backend.read())) {
      const credential = this.get(publisherDeviceId);
      if (credential) all[publisherDeviceId] = credential;
    }
    return all;
  }

  forget(publisherDeviceId: string) {
    const stored = this.backend.read();
    if (!Object.hasOwn(stored, publisherDeviceId)) return;
    const { [publisherDeviceId]: _forgotten, ...rest } = stored;
    this.backend.write(rest);
  }
}

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface UnattendedViewer {
  grantedAt: number;
  /** SHA-256 of the credential, hex; the credential itself lives only on the viewer. */
  hash: string;
  name: string;
  /**
   * The identity key the viewer signed its session with when it was allowed; the credential works
   * only in a session signed with it. Records from before this was kept have none and are dropped.
   */
  publicKey: string;
}

export interface RecordBackend<T> {
  read: () => Record<string, T>;
  write: (value: Record<string, T>) => void;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

const isBound = (viewer: UnattendedViewer | undefined): viewer is UnattendedViewer =>
  typeof viewer?.publicKey === 'string' && viewer.publicKey.length > 0;

/**
 * Publisher side of unattended access: the viewer devices allowed to stream this Mac's desktop
 * without asking. A device id alone proves nothing (a client reports its own id to the gateway),
 * so each allowed viewer holds a random credential it must present, in a session signed with the
 * identity key it was allowed with; only the credential's hash and that key are kept here.
 */
export class UnattendedViewers {
  constructor(private readonly backend: RecordBackend<UnattendedViewer>) {}

  /** Allows `deviceId`, signing with `publicKey`, from now on; returns the credential to hand it. */
  issue(deviceId: string, name: string, publicKey: string, now = Date.now()): string {
    const credential = randomBytes(32).toString('base64url');
    this.backend.write({
      ...this.records(),
      [deviceId]: { grantedAt: now, hash: sha256(credential).toString('hex'), name, publicKey },
    });
    return credential;
  }

  /** Whether `credential` is the one issued to `deviceId`, in a session it signed with `publicKey`. */
  verify(deviceId: string, credential: string | undefined, publicKey: string | undefined): boolean {
    if (!credential || !publicKey) return false;
    const viewers = this.records();
    if (!Object.hasOwn(viewers, deviceId)) return false;
    const viewer = viewers[deviceId];
    if (viewer.publicKey !== publicKey) return false;
    const expected = Buffer.from(viewer.hash, 'hex');
    const presented = sha256(credential);
    return expected.length === presented.length && timingSafeEqual(expected, presented);
  }

  /** The allowed viewers bound to a key; a record from before keys were kept no longer counts. */
  records(): Record<string, UnattendedViewer> {
    return Object.fromEntries(
      Object.entries(this.backend.read()).filter(([, viewer]) => isBound(viewer)),
    );
  }

  /** Removes the records issued before credentials were bound to a key: everyone is asked again. */
  pruneLegacy() {
    const all = this.backend.read();
    const kept = this.records();
    if (Object.keys(kept).length !== Object.keys(all).length) this.backend.write(kept);
  }

  list(): Array<{ deviceId: string; grantedAt: number; name: string }> {
    return Object.entries(this.records())
      .map(([deviceId, { grantedAt, name }]) => ({ deviceId, grantedAt, name }))
      .sort((a, b) => b.grantedAt - a.grantedAt);
  }

  revoke(deviceId: string): boolean {
    const viewers = this.backend.read();
    if (!Object.hasOwn(viewers, deviceId)) return false;
    const { [deviceId]: _revoked, ...rest } = viewers;
    this.backend.write(rest);
    return true;
  }
}

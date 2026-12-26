import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface UnattendedViewer {
  grantedAt: number;
  /** SHA-256 of the credential, hex; the credential itself lives only on the viewer. */
  hash: string;
  name: string;
}

export interface RecordBackend<T> {
  read: () => Record<string, T>;
  write: (value: Record<string, T>) => void;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/**
 * Publisher side of unattended access: the viewer devices allowed to stream this Mac's desktop
 * without asking. A device id alone proves nothing (a client reports its own id to the gateway),
 * so each allowed viewer holds a random credential it must present; only its hash is kept here.
 */
export class UnattendedViewers {
  constructor(private readonly backend: RecordBackend<UnattendedViewer>) {}

  /** Allows `deviceId` from now on; returns the credential to hand to that viewer. */
  issue(deviceId: string, name: string, now = Date.now()): string {
    const credential = randomBytes(32).toString('base64url');
    this.backend.write({
      ...this.backend.read(),
      [deviceId]: { grantedAt: now, hash: sha256(credential).toString('hex'), name },
    });
    return credential;
  }

  verify(deviceId: string, credential: string | undefined): boolean {
    if (!credential) return false;
    const viewers = this.backend.read();
    if (!Object.hasOwn(viewers, deviceId)) return false;
    const expected = Buffer.from(viewers[deviceId].hash, 'hex');
    const presented = sha256(credential);
    return expected.length === presented.length && timingSafeEqual(expected, presented);
  }

  list(): Array<{ deviceId: string; grantedAt: number; name: string }> {
    return Object.entries(this.backend.read())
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

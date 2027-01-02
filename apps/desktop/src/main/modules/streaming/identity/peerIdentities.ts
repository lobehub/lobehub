import type { RecordBackend } from '../consent/unattendedViewers';

/** What this device knows of another device's streaming identity. */
export interface PeerIdentityRecord {
  pinnedAt: number;
  /** Raw Ed25519 public key, base64url. */
  publicKey: string;
  /** Publisher side: Simulators may be streamed to this viewer without asking. */
  simulatorAllowed?: boolean;
  /** `tofu`: remembered the first time it signed; `code`: both screens showed the same digits. */
  verified: 'code' | 'tofu';
}

export type PeerIdentityCheck =
  | { status: 'new' }
  | { status: 'unsigned' }
  | { record: PeerIdentityRecord; status: 'changed' | 'downgrade' | 'match' };

/**
 * The keys of the devices this one streamed with, by device id, pinned the first time each signed.
 * Both roles share it: the Mac that was viewed by a device and the Mac that viewed it keep one
 * record per other device.
 */
export class PeerIdentities {
  constructor(private readonly backend: RecordBackend<PeerIdentityRecord>) {}

  get(deviceId: string): PeerIdentityRecord | undefined {
    const records = this.backend.read();
    return Object.hasOwn(records, deviceId) ? records[deviceId] : undefined;
  }

  /**
   * How the key `deviceId` signed with this time (undefined: it did not sign) compares with the
   * one pinned for it. A device that signed before and stops is a `downgrade`, never an old
   * client: stripping the identity from a payload must not pass for one.
   */
  check(deviceId: string, publicKey: string | undefined): PeerIdentityCheck {
    const record = this.get(deviceId);
    if (!record) return publicKey ? { status: 'new' } : { status: 'unsigned' };
    if (!publicKey) return { record, status: 'downgrade' };
    return { record, status: record.publicKey === publicKey ? 'match' : 'changed' };
  }

  /** Remembers `publicKey` for `deviceId`, replacing whatever was there. */
  pin(
    deviceId: string,
    publicKey: string,
    now = Date.now(),
    verified: PeerIdentityRecord['verified'] = 'tofu',
  ): PeerIdentityRecord {
    const record: PeerIdentityRecord = { pinnedAt: now, publicKey, verified };
    this.backend.write({ ...this.backend.read(), [deviceId]: record });
    return record;
  }

  /** Both screens showed the same digits for the pinned key. */
  upgrade(deviceId: string, publicKey: string): boolean {
    return this.update(deviceId, publicKey, { verified: 'code' });
  }

  allowSimulators(deviceId: string, publicKey: string): boolean {
    return this.update(deviceId, publicKey, { simulatorAllowed: true });
  }

  forget(deviceId: string): boolean {
    const records = this.backend.read();
    if (!Object.hasOwn(records, deviceId)) return false;
    const { [deviceId]: _forgotten, ...rest } = records;
    this.backend.write(rest);
    return true;
  }

  /** Every pinned key by device id, as the native helpers are handed them. */
  records(): Record<string, PeerIdentityRecord> {
    return this.backend.read();
  }

  list(): Array<PeerIdentityRecord & { deviceId: string }> {
    return Object.entries(this.backend.read()).map(([deviceId, record]) => ({
      deviceId,
      ...record,
    }));
  }

  private update(deviceId: string, publicKey: string, change: Partial<PeerIdentityRecord>) {
    const record = this.get(deviceId);
    if (record?.publicKey !== publicKey) return false;
    this.backend.write({ ...this.backend.read(), [deviceId]: { ...record, ...change } });
    return true;
  }
}

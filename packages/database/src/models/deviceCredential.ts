import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { and, desc, eq, isNull } from 'drizzle-orm';

import type { DeviceCredentialItem } from '../schemas';
import { deviceCredentials } from '../schemas';
import type { LobeChatDatabase } from '../type';

const SECRET_PREFIX = 'lhdev_';

const hashSecret = (plainSecret: string): string =>
  createHash('sha256').update(plainSecret).digest('hex');

const constantTimeHexEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

export interface IssueDeviceCredentialParams {
  createdBy?: string | null;
  deviceUuid: string;
  expiresAt?: Date | null;
  label?: string | null;
}

export interface IssuedDeviceCredential {
  credential: DeviceCredentialItem;
  /** Returned once at issuance; only its SHA-256 hash is persisted. */
  plainSecret: string;
}

/**
 * Issues, verifies, and revokes long-lived device credentials for unattended
 * headless servers (both user-owned and workspace-owned).
 */
export class DeviceCredentialModel {
  constructor(private readonly db: LobeChatDatabase) {}

  issue = async (params: IssueDeviceCredentialParams): Promise<IssuedDeviceCredential> => {
    const plainSecret = `${SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
    const secretHash = hashSecret(plainSecret);

    const [credential] = await this.db
      .insert(deviceCredentials)
      .values({
        createdBy: params.createdBy ?? null,
        deviceUuid: params.deviceUuid,
        expiresAt: params.expiresAt ?? null,
        label: params.label ?? null,
        secretHash,
      })
      .returning();

    return { credential, plainSecret };
  };

  /**
   * Verify `{ deviceUuid, plainSecret }` against active, non-expired
   * credentials using constant-time digest comparison and stamp `lastUsedAt`.
   */
  verify = async (
    deviceUuid: string,
    plainSecret: string,
    now = new Date(),
  ): Promise<DeviceCredentialItem | null> => {
    if (!plainSecret) return null;

    const candidates = await this.db
      .select()
      .from(deviceCredentials)
      .where(
        and(eq(deviceCredentials.deviceUuid, deviceUuid), isNull(deviceCredentials.revokedAt)),
      );

    const candidateHash = hashSecret(plainSecret);
    const matched = candidates.find(
      (row) =>
        constantTimeHexEqual(row.secretHash, candidateHash) &&
        (!row.expiresAt || row.expiresAt.getTime() > now.getTime()),
    );
    if (!matched) return null;

    const [updated] = await this.db
      .update(deviceCredentials)
      .set({ lastUsedAt: now })
      .where(eq(deviceCredentials.id, matched.id))
      .returning();

    return updated ?? matched;
  };

  revoke = async (
    credentialId: string,
    revokedBy: string | null,
  ): Promise<DeviceCredentialItem | undefined> => {
    const [row] = await this.db
      .update(deviceCredentials)
      .set({ revokedAt: new Date(), revokedBy })
      .where(and(eq(deviceCredentials.id, credentialId), isNull(deviceCredentials.revokedAt)))
      .returning();

    return row;
  };

  revokeAllForDevice = async (deviceUuid: string, revokedBy: string | null): Promise<number> => {
    const rows = await this.db
      .update(deviceCredentials)
      .set({ revokedAt: new Date(), revokedBy })
      .where(and(eq(deviceCredentials.deviceUuid, deviceUuid), isNull(deviceCredentials.revokedAt)))
      .returning({ id: deviceCredentials.id });

    return rows.length;
  };

  listForDevice = async (deviceUuid: string): Promise<DeviceCredentialItem[]> =>
    this.db
      .select()
      .from(deviceCredentials)
      .where(and(eq(deviceCredentials.deviceUuid, deviceUuid), isNull(deviceCredentials.revokedAt)))
      .orderBy(desc(deviceCredentials.createdAt));
}

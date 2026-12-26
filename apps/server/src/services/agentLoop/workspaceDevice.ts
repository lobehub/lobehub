import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { deviceExecGrants, devices, workspaceMembers } from '@/database/schemas';
import {
  canEditWorkspaceDevice,
  canOperateWorkspaceDevice,
} from '@/server/routers/lambda/deviceWorkspaceGuard';

import { sha256 } from './host/seal';
import type { Scope } from './scope';

type WorkspaceDeviceGrant = { deviceOwnerId: string; deviceGrantRevision: string };
const role = z.enum(['admin', 'owner', 'member', 'viewer']);

/** Public enrollment never delegates a private account or its credentials.
 * Resolve both memberships and what allows the actor to run commands there:
 * managing the device, or `accepts` one of the grants that are in force. A
 * grant for one command counts as in force after it was used, for the
 * terminal that used it: only who holds its revision or id gets here. */
async function currentGrant(
  db: LobeChatDatabase,
  actor: Scope,
  deviceId: string,
  accepts: (grant: { id?: string; revision: string }) => boolean,
): Promise<WorkspaceDeviceGrant | undefined> {
  const { workspaceId, userId } = actor;
  if (!workspaceId) return;
  const owner = alias(workspaceMembers, 'device_owner');
  const [registration] = await db
    .select({
      id: devices.id,
      userId: devices.userId,
      visibility: devices.visibility,
      updatedAt: sql<string>`extract(epoch from ${devices.updatedAt})::text`,
      actorJoined: workspaceMembers.joinedAt,
      ownerJoined: owner.joinedAt,
      actorRole: workspaceMembers.role,
    })
    .from(devices)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .innerJoin(
      owner,
      and(
        eq(owner.workspaceId, workspaceId),
        eq(owner.userId, devices.userId),
        isNull(owner.deletedAt),
      ),
    )
    .where(
      and(
        eq(devices.workspaceId, workspaceId),
        eq(devices.deviceId, deviceId),
        eq(devices.visibility, 'public'),
      ),
    )
    .for('share');
  if (!registration || registration.userId === userId) return;
  const parsed = role.safeParse(registration.actorRole);
  if (!parsed.success || !canOperateWorkspaceDevice(parsed.data, userId, registration)) return;
  const admin = canEditWorkspaceDevice(parsed.data, userId, registration.userId, registration);
  const revisionOf = (grantId?: string) =>
    sha256(JSON.stringify([workspaceId, userId, deviceId, registration, grantId]));
  const deviceOwnerId = registration.userId;
  if (admin) {
    const revision = revisionOf();
    return accepts({ revision }) ? { deviceOwnerId, deviceGrantRevision: revision } : undefined;
  }

  const inForce = await db
    .select({ id: deviceExecGrants.id })
    .from(deviceExecGrants)
    .where(
      and(
        eq(deviceExecGrants.workspaceId, workspaceId),
        eq(deviceExecGrants.action, 'exec'),
        eq(deviceExecGrants.deviceId, deviceId),
        eq(deviceExecGrants.granteeId, userId),
        eq(deviceExecGrants.status, 'approved'),
        isNull(deviceExecGrants.revokedAt),
        or(isNull(deviceExecGrants.expiresAt), gt(deviceExecGrants.expiresAt, new Date())),
      ),
    );
  for (const { id } of inForce) {
    const revision = revisionOf(id);
    if (accepts({ id, revision })) return { deviceOwnerId, deviceGrantRevision: revision };
  }
}

/** The access that `assertDeviceExecAllowed` just gave: `grantId` is the grant it named, absent for
 * a manager of the device. */
export const workspaceDeviceGrant = (
  db: LobeChatDatabase,
  actor: Scope,
  deviceId: string,
  grantId: string | undefined,
) => currentGrant(db, actor, deviceId, ({ id }) => id === grantId);

/** The access a terminal was opened with, while it lasts. Which run or Channel the grant was for is
 * not asked again: that was decided when it was opened. */
export const deviceGrantOfRevision = (
  db: LobeChatDatabase,
  actor: Scope,
  deviceId: string,
  revision: string,
) => currentGrant(db, actor, deviceId, (grant) => grant.revision === revision);

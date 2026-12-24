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
 * Resolve both memberships and the same device-exec permission as the
 * command endpoint. */
export async function workspaceDeviceGrant(
  db: LobeChatDatabase,
  actor: Scope,
  deviceId: string,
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
  let grantId: string | undefined;
  if (!admin) {
    const grants = await db
      .select({ id: deviceExecGrants.id })
      .from(deviceExecGrants)
      .where(
        and(
          eq(deviceExecGrants.workspaceId, workspaceId),
          eq(deviceExecGrants.deviceId, deviceId),
          eq(deviceExecGrants.granteeId, userId),
          isNull(deviceExecGrants.revokedAt),
          or(
            isNull(deviceExecGrants.expiresAt),
            gt(deviceExecGrants.expiresAt, sql`clock_timestamp()`),
          ),
        ),
      )
      .limit(2)
      .for('share');
    if (grants.length !== 1) return;
    grantId = grants[0].id;
  }
  return {
    deviceOwnerId: registration.userId,
    deviceGrantRevision: sha256(
      JSON.stringify([workspaceId, userId, deviceId, registration, grantId]),
    ),
  };
}

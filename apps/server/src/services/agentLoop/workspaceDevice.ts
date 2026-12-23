import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { deviceExecGrants, devices, workspaceMembers } from '@/database/schemas';
import type { Proposal } from '@/server/modules/AgentLoop/proto/action_pb';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import {
  canEditWorkspaceDevice,
  canOperateWorkspaceDevice,
} from '@/server/routers/lambda/deviceWorkspaceGuard';

import { revoked, sha256 } from './state';

export const workspaceDeviceFeature = 'workspace-device.v1';
export type WorkspaceDeviceGrant = { deviceOwnerId: string; deviceGrantRevision: string };
type Actor = { userId: string; workspaceId?: string | null };
const role = z.enum(['admin', 'owner', 'member', 'viewer']);

/** Public enrollment never delegates a private account or its credentials.
 * Resolve both memberships and the same device-exec permission as the
 * command endpoint. Claim holds these locks until the dispatch is durable. */
export async function workspaceDeviceGrant(
  db: LobeChatDatabase,
  actor: Actor,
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

export function grantableDeviceTool(
  definition: Pick<ToolDefinition, 'namespace' | 'executor' | 'scopes'>,
) {
  return (
    definition.executor === 'device' &&
    definition.namespace === 'lobe-local-system' &&
    definition.scopes[0] === 'builtin' &&
    definition.scopes[1] === 'builtin' &&
    definition.scopes.length === 2
  );
}

export function isDeviceFileWrite(
  tool: Pick<ToolDefinition, 'namespace' | 'executor' | 'scopes' | 'apiName'>,
) {
  return grantableDeviceTool(tool) && ['writeFile', 'editFile', 'moveFiles'].includes(tool.apiName);
}

/** Share only a specifically selected machine. Never inherit a user's MCP,
 * browser, desktop agent or remote-device controller on that machine. */
export function bindWorkspaceDevice(
  definition: ToolDefinition,
  grant: WorkspaceDeviceGrant | undefined,
) {
  if (!grant) return true;
  if (!grantableDeviceTool(definition)) return false;
  Object.assign(definition, grant);
  return true;
}

export async function holdsWorkspaceDeviceGrant(
  db: LobeChatDatabase,
  actor: Actor,
  definition: ToolDefinition,
  proposal: Proposal,
) {
  if (
    !grantableDeviceTool(definition) ||
    !proposal.deviceOwnerId ||
    proposal.deviceOwnerId !== definition.deviceOwnerId ||
    proposal.target !== definition.target
  )
    return false;
  const current = await workspaceDeviceGrant(db, actor, proposal.target);
  return (
    current?.deviceOwnerId === proposal.deviceOwnerId &&
    current.deviceGrantRevision === definition.deviceGrantRevision
  );
}

export async function assertWorkspaceDeviceGrant(
  ...args: Parameters<typeof holdsWorkspaceDeviceGrant>
) {
  if (!(await holdsWorkspaceDeviceGrant(...args))) revoked();
}

/** Async completion is delivered by the original machine principal. A
 * later revocation stops new work, but cannot redirect an existing result. */
export function receiptSubject(actor: Actor, proposal: Proposal | undefined) {
  if (!proposal?.deviceOwnerId) return actor.userId;
  if (!actor.workspaceId || proposal.deviceOwnerId === actor.userId) revoked();
  return proposal.deviceOwnerId;
}

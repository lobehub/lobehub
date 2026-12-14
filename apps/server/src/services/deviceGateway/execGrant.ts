import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { WorkspaceAuditLogModel } from '@/database/models/workspaceAuditLog';
import type { LobeChatDatabase } from '@/database/type';
import { signDeviceExecToken } from '@/libs/trpc/utils/internalJwt';

/**
 * User-side grant enforcement is a separate switch: turning it on before the
 * existing members are backfilled would 403 every current `lh device exec`.
 */
export const isUserExecGrantEnforced = () => process.env.DEVICE_EXEC_GRANT_ENFORCE_USERS === '1';

export class ExecGrantRequiredError extends Error {
  constructor(deviceId: string) {
    super(`Agent has no active exec grant for device "${deviceId}".`);
    this.name = 'ExecGrantRequiredError';
  }
}

/**
 * Mint the 60s exec token for an agent run. `assertOperable` is the existing
 * device operate check (`assertDeviceOperable` / `canOperateWorkspaceDevice`)
 * — passed in, never re-implemented here, so grants only narrow it.
 * Throws {@link ExecGrantRequiredError} without an active, unexpired grant.
 */
export const issueAgentDeviceExecToken = async (params: {
  agentId: string;
  assertOperable: () => Promise<void>;
  db: LobeChatDatabase;
  deviceId: string;
  userId: string;
  workspaceId: string;
}) => {
  await params.assertOperable();

  const grants = new DeviceExecGrantModel(params.db, params.workspaceId);
  const grant = await grants.findActive({
    deviceId: params.deviceId,
    subjectId: params.agentId,
    subjectType: 'agent',
  });
  if (!grant) throw new ExecGrantRequiredError(params.deviceId);

  const signed = await signDeviceExecToken({
    deviceId: params.deviceId,
    grantId: grant.id,
    userId: params.userId,
    workspaceId: params.workspaceId,
  });
  await grants.touch(grant.id);

  // Audit the issuance (never the command): `jti` + `grantId` join the gateway's exec-open record.
  await new WorkspaceAuditLogModel(params.db).create({
    action: 'device.exec_token_issued',
    metadata: {
      agentId: params.agentId,
      deviceId: params.deviceId,
      grantId: grant.id,
      jti: signed.jti,
    },
    resourceId: grant.id,
    resourceType: 'device_exec_grant',
    userId: params.userId,
    workspaceId: params.workspaceId,
  });
  return { ...signed, grantId: grant.id };
};

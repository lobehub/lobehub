import type { LobeChatDatabase } from '@lobechat/database';
import { isManagedCloudDevice, readChannelRun } from '@lobechat/types';
import pMap from 'p-map';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { getServerDB } from '@/database/core/web-server';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { redisService } from '@/server/services/redis';
import type { ManagedCredentialRunInput } from '@/server/services/redis/managedCredentialCommand';

import { lookupManagedCredential, resolveManagedCredentialEnv } from './market';
import { attachedCredentialKeys } from './policy';

/**
 * The credentials an external agent's run may have in its environment: those its requester
 * attached or allowed for it, and only when they typed every request it answers. Read again at
 * redemption, so text that joined the run in between ends it.
 */
const runCredentialKeys = async (db: LobeChatDatabase, input: ManagedCredentialRunInput) => {
  const { deviceId, operationId, runWorkspaceId, userId, workspaceId } = input;
  // A device of another workspace is never this run's.
  if (workspaceId && workspaceId !== runWorkspaceId) return [];
  const operation = await new AgentOperationModel(db, userId, runWorkspaceId).findOwnOperationById(
    operationId,
  );
  const keys = attachedCredentialKeys(operation?.metadata);
  if (
    keys.length === 0 ||
    operation?.status !== 'running' ||
    operation.parentOperationId ||
    operation.userId !== userId ||
    operation.workspaceId !== (runWorkspaceId ?? null) ||
    !readChannelRun(operation.metadata)?.requesterAuthored ||
    !(await managedDeviceProvider.isAvailable())
  )
    return [];

  const devices = new DeviceModel(db, userId, workspaceId);
  const [device, member] = await Promise.all([
    workspaceId
      ? devices.findWorkspaceDeviceById(deviceId)
      : devices.findPersonalByDeviceId(deviceId),
    runWorkspaceId ? new WorkspaceMemberModel(db, userId).getMember(runWorkspaceId, userId) : true,
  ]);
  return member &&
    device &&
    isManagedCloudDevice(device) &&
    device.workspaceId === (workspaceId ?? null)
    ? keys
    : [];
};

/**
 * A ticket the managed device redeems for the run's credentials, or undefined when it has none.
 * Nothing is decrypted here, and a failure only leaves the run without them.
 */
export const issueRunCredentialTicket = async (
  db: LobeChatDatabase,
  input: ManagedCredentialRunInput,
): Promise<string | undefined> => {
  try {
    const keys = await runCredentialKeys(db, input);
    if (keys.length === 0) return;
    return (await redisService.managedCredentialRun.issue(input)) ?? undefined;
  } catch {
    // The run goes on without the credentials and says they are missing.
  }
};

/** Only called after the device endpoint has verified the managed-device bearer token. */
export const redeemRunCredentials = async (
  ticket: string,
  principal: ManagedDevicePrincipal,
): Promise<Record<string, string> | null> => {
  try {
    const grant = await redisService.managedCredentialRun.consume(ticket, principal);
    if (!grant) return null;
    const { expiresAt, ...input } = grant;
    const keys = await runCredentialKeys(await getServerDB(), input);
    const { runWorkspaceId, userId } = input;
    const resolved = await pMap(
      keys,
      async (key) => {
        // One credential that is gone or unreadable does not take the others with it.
        try {
          const scope = { includePrivate: true };
          const found = await lookupManagedCredential(userId, runWorkspaceId, key, scope);
          if (!found) return null;
          return await resolveManagedCredentialEnv({
            ...scope,
            credentialId: found.id,
            key,
            userId,
            workspaceId: runWorkspaceId,
          });
        } catch {
          return null;
        }
      },
      { concurrency: 5 },
    );
    if (Date.now() >= Math.min(expiresAt, principal.expiresAt)) return null;
    const env = Object.assign({}, ...resolved) as Record<string, string>;
    return Object.keys(env).length > 0 ? env : null;
  } catch {
    // Upstream failures can include plaintext. Never log them or put them in a response.
    return null;
  }
};

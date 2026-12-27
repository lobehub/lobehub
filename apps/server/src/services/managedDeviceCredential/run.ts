import type { LobeChatDatabase } from '@lobechat/database';
import { isManagedCloudDevice } from '@lobechat/types';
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
import { isOwnCredential } from './ownership';
import { attachedCredentialKeys, isRequesterAuthoredRun } from './policy';
import { credentialSource } from './source';

/**
 * Whose computer the run is on:
 * - `managed`: a managed cloud computer of the run's space, which proves itself with its own token
 * - `own`: a computer the run's requester connected themselves, proved by their login
 *
 * Any other computer (one another member connected) gets nothing.
 */
type RunComputer = 'managed' | 'own';

interface RunCredentials {
  computer?: RunComputer;
  keys: string[];
  metadata?: Record<string, unknown> | null;
}

/**
 * The credentials an external agent's run may have in its environment: those its requester
 * attached or allowed for it, and only when they typed every request it answers. Read again at
 * redemption, so text that joined the run in between ends it.
 */
const runCredentials = async (
  db: LobeChatDatabase,
  input: ManagedCredentialRunInput,
): Promise<RunCredentials> => {
  const { deviceId, operationId, runWorkspaceId, userId, workspaceId } = input;
  // A device of another workspace is never this run's.
  const none = { keys: [] };
  if (workspaceId && workspaceId !== runWorkspaceId) return none;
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
    !isRequesterAuthoredRun(operation.metadata)
  )
    return none;

  const devices = new DeviceModel(db, userId, workspaceId);
  const [device, member] = await Promise.all([
    workspaceId
      ? devices.findWorkspaceDeviceById(deviceId)
      : devices.findPersonalByDeviceId(deviceId),
    runWorkspaceId ? new WorkspaceMemberModel(db, userId).getMember(runWorkspaceId, userId) : true,
  ]);
  if (!member || !device || device.workspaceId !== (workspaceId ?? null)) return none;

  if (isManagedCloudDevice(device))
    return (await managedDeviceProvider.isAvailable())
      ? { computer: 'managed', keys, metadata: operation.metadata }
      : none;
  // `userId` of a workspace device is the member who connected it.
  return device.userId === userId ? { computer: 'own', keys, metadata: operation.metadata } : none;
};

/**
 * A ticket the run's computer redeems for its credentials, or undefined when it has none.
 * Nothing is decrypted here, and a failure only leaves the run without them.
 */
export const issueRunCredentialTicket = async (
  db: LobeChatDatabase,
  input: ManagedCredentialRunInput,
): Promise<string | undefined> => {
  try {
    const { computer } = await runCredentials(db, input);
    if (!computer) return;
    const tickets =
      computer === 'own' ? redisService.ownCredentialRun : redisService.managedCredentialRun;
    return (await tickets.issue(input)) ?? undefined;
  } catch {
    // The run goes on without the credentials and says they are missing.
  }
};

/** The variables of the run a redeemed ticket named, read from the vaults now. */
const resolveRunEnv = async (
  { expiresAt, ...input }: ManagedCredentialRunInput & { expiresAt: number },
  expected: RunComputer,
): Promise<Record<string, string> | null> => {
  const { computer, keys, metadata } = await runCredentials(await getServerDB(), input);
  if (computer !== expected) return null;
  const { operationId, runWorkspaceId, userId } = input;
  const resolved = await pMap(
    keys,
    async (key) => {
      // One credential that is gone or unreadable does not take the others with it.
      try {
        const source = await credentialSource(metadata, {
          key,
          operationId,
          record: true,
          userId,
          workspaceId: runWorkspaceId,
        });
        // What another member granted stays on cloud computers.
        if (!source || (computer === 'own' && source.userId !== userId)) return null;
        // The vault's own scope: private credentials only when it opts into them.
        const scope = source.includePrivate ? { includePrivate: true as const } : {};
        const found = await lookupManagedCredential(source.userId, runWorkspaceId, key, scope);
        // A vault pinned to one credential resolves to that credential and no other.
        if (!found || (source.credentialId !== undefined && found.id !== source.credentialId))
          return null;
        if (
          computer === 'own' &&
          !(await isOwnCredential({ credentialId: found.id, userId, workspaceId: runWorkspaceId }))
        )
          return null;
        return await resolveManagedCredentialEnv({
          ...scope,
          credentialId: found.id,
          key,
          userId: source.userId,
          workspaceId: runWorkspaceId,
        });
      } catch {
        return null;
      }
    },
    { concurrency: 5 },
  );
  if (Date.now() >= expiresAt) return null;
  const env = Object.assign({}, ...resolved) as Record<string, string>;
  return Object.keys(env).length > 0 ? env : null;
};

/** Only called after the device endpoint has verified the managed-device bearer token. */
export const redeemRunCredentials = async (
  ticket: string,
  principal: ManagedDevicePrincipal,
): Promise<Record<string, string> | null> => {
  try {
    const grant = await redisService.managedCredentialRun.consume(ticket, principal);
    if (!grant) return null;
    const expiresAt = Math.min(grant.expiresAt, principal.expiresAt);
    return await resolveRunEnv({ ...grant, expiresAt }, 'managed');
  } catch {
    // Upstream failures can include plaintext. Never log them or put them in a response.
    return null;
  }
};

/** Only called with a user id proved by that person's own login, never by a run's token. */
export const redeemOwnRunCredentials = async (
  ticket: string,
  userId: string,
): Promise<Record<string, string> | null> => {
  try {
    const grant = await redisService.ownCredentialRun.consume(ticket, { userId });
    return grant && (await resolveRunEnv(grant, 'own'));
  } catch {
    // As above: never log it or put it in a response.
    return null;
  }
};

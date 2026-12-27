import type { LobeChatDatabase } from '@lobechat/database';
import { isManagedCloudDevice } from '@lobechat/types';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { getServerDB } from '@/database/core/web-server';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { deviceGateway } from '@/server/services/deviceGateway';
import { redisService } from '@/server/services/redis';
import type { ManagedCredentialCommandInput } from '@/server/services/redis/managedCredentialCommand';

import { findApprovedCredential } from './approval';
import { resolveManagedCredentialEnv } from './market';
import { credentialSource } from './source';

/**
 * Why a run cannot use a managed credential on the selected computer:
 * - `service`: managed cloud computers are unavailable
 * - `device`: the computer is not a managed cloud computer in the run's space
 * - `run`: the run has ended, or belongs to another user, conversation or space
 */
export type ManagedCredentialUnavailableReason = 'device' | 'run' | 'service';

export type ManagedCredentialOperationResult =
  | { operation: NonNullable<Awaited<ReturnType<AgentOperationModel['findOwnOperationById']>>> }
  | { reason: ManagedCredentialUnavailableReason };

export const resolveManagedCredentialOperation = async (
  db: LobeChatDatabase,
  {
    deviceId,
    operationId,
    topicId,
    userId,
    workspaceId,
  }: Pick<
    ManagedCredentialCommandInput,
    'deviceId' | 'operationId' | 'topicId' | 'userId' | 'workspaceId'
  >,
): Promise<ManagedCredentialOperationResult> => {
  if (!(await managedDeviceProvider.isAvailable())) return { reason: 'service' };
  const devices = new DeviceModel(db, userId, workspaceId);
  const [operation, member, device] = await Promise.all([
    // Visitor runs use the creator's userId but must not use the creator's credentials.
    new AgentOperationModel(db, userId, workspaceId).findOwnOperationById(operationId),
    workspaceId ? new WorkspaceMemberModel(db, userId).getMember(workspaceId, userId) : true,
    // Never fall back to a personal device with the same id in a workspace run.
    workspaceId
      ? devices.findWorkspaceDeviceById(deviceId)
      : devices.findPersonalByDeviceId(deviceId),
  ]);
  if (
    !member ||
    !operation ||
    operation.status !== 'running' ||
    operation.userId !== userId ||
    operation.workspaceId !== (workspaceId ?? null) ||
    operation.topicId !== topicId
  )
    return { reason: 'run' };
  if (!device || !isManagedCloudDevice(device) || device.workspaceId !== (workspaceId ?? null))
    return { reason: 'device' };
  return { operation };
};

export const findManagedCredentialOperation = async (
  db: LobeChatDatabase,
  input: Parameters<typeof resolveManagedCredentialOperation>[1],
) => {
  const result = await resolveManagedCredentialOperation(db, input);
  return 'operation' in result ? result.operation : undefined;
};

/** The run may use the credential, but its computer is not connected. Carries no detail of its own. */
export class ManagedComputerOfflineError extends Error {
  override name = 'ManagedComputerOfflineError';
}

/** The run's operation while it may still use this credential on that device. */
const authorizedOperation = async (input: ManagedCredentialCommandInput) => {
  const operation = await findManagedCredentialOperation(await getServerDB(), input);
  if (
    !operation ||
    findApprovedCredential(operation.metadata, input)?.credentialId !== input.credentialId
  )
    return;
  const { deviceId, userId, workspaceId } = input;
  const connected = await deviceGateway.readDeviceList(userId, workspaceId);
  // An unreadable list says nothing about the computer, so it must not be reported as offline.
  if (!connected) return;
  if (!connected.some((device) => device.deviceId === deviceId && device.online))
    throw new ManagedComputerOfflineError('Managed credential command unavailable');
  return operation;
};

/** Only called by the trusted tool executor. Issuance does not decrypt the credential. */
export const issueManagedCredentialCommand = async (
  input: ManagedCredentialCommandInput,
): Promise<string> => {
  try {
    if (await authorizedOperation(input)) {
      const ticket = await redisService.managedCredentialCommand.issue(input);
      if (ticket) return ticket;
    }
  } catch (error) {
    if (error instanceof ManagedComputerOfflineError) throw error;
    // Redis/DB errors can include command arguments. Do not propagate their cause.
  }
  throw new Error('Managed credential command unavailable');
};

/** Only called after the device endpoint has verified the managed-device bearer token. */
export const redeemManagedCredentialCommand = async (
  ticket: string,
  principal: ManagedDevicePrincipal,
) => {
  try {
    const grant = await redisService.managedCredentialCommand.consume(ticket, principal);
    const operation = grant && (await authorizedOperation(grant));
    if (!grant || !operation) return null;
    const deadline = Math.min(grant.expiresAt, principal.expiresAt);
    if (Date.now() >= deadline) return null;
    const {
      command,
      credentialId,
      cwd,
      key,
      operationId,
      sandbox,
      sandboxNetwork,
      userId,
      workspaceId,
    } = grant;
    // Asked again for every command, so a vault that stopped resolving mid-run stops here.
    const source = await credentialSource(operation.metadata, {
      key,
      operationId,
      record: false,
      userId,
      workspaceId,
    });
    if (!source || (source.credentialId !== undefined && source.credentialId !== credentialId))
      return null;
    const env = await resolveManagedCredentialEnv({
      ...(source.includePrivate && { includePrivate: true }),
      credentialId,
      key,
      userId: source.userId,
      workspaceId,
    });
    if (!env || !Object.keys(env).length || Date.now() >= deadline) return null;
    return { command, cwd, env, sandbox, sandboxNetwork };
  } catch {
    // Upstream failures can include plaintext. Never log them or put them in a response.
    return null;
  }
};

import type { LobeChatDatabase } from '@lobechat/database';
import type { VaultFileWireEntry } from '@lobechat/device-control/vault-files';
import { isManagedCloudDevice } from '@lobechat/types';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { getServerDB } from '@/database/core/web-server';
import { DeviceModel } from '@/database/models/device';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { deviceGateway } from '@/server/services/deviceGateway';
import { redisService } from '@/server/services/redis';
import type { ManagedCredentialCommandInput } from '@/server/services/redis/managedCredentialCommand';

import { findApprovedCredential } from './approval';
import { resolveManagedCredentialEnv, resolveOwnFileCredential } from './market';
import { findCredentialRun } from './operation';
import { isOwnCredential } from './ownership';
import { credentialSource } from './source';

/**
 * Whose computer executes the credential command:
 * - `managed`: a managed cloud computer of the run's space, proved by its own JWT
 * - `own`: a remote computer the requester connected themselves, proved by their OIDC login
 */
export type CredentialCommandComputer = 'managed' | 'own';

/**
 * Why a run cannot use a saved credential on the selected computer:
 * - `service`: managed cloud computers are unavailable
 * - `scope`: the computer belongs to a different space than this conversation
 * - `device`: the computer is neither a managed cloud computer in this space nor one connected by the requester
 * - `run`: the run has ended, or belongs to another user, conversation or space
 */
export type ManagedCredentialUnavailableReason = 'device' | 'run' | 'scope' | 'service';

export type ManagedCredentialOperationResult =
  | {
      computer: CredentialCommandComputer;
      deviceWorkspaceId?: string;
      operation: NonNullable<Awaited<ReturnType<typeof findCredentialRun>>>;
    }
  | { reason: ManagedCredentialUnavailableReason };

export interface RedeemedCredentialCommand {
  command: string;
  cwd?: string;
  env: Record<string, string>;
  files?: VaultFileWireEntry[];
  operationId?: string;
  sandbox: boolean;
  sandboxNetwork: boolean;
}

export const resolveManagedCredentialOperation = async (
  db: LobeChatDatabase,
  {
    deviceId,
    deviceScope,
    operationId,
    topicId,
    userId,
    workspaceId,
  }: Pick<
    ManagedCredentialCommandInput,
    'deviceId' | 'deviceScope' | 'operationId' | 'topicId' | 'userId' | 'workspaceId'
  >,
): Promise<ManagedCredentialOperationResult> => {
  if (deviceScope === 'workspace' && !workspaceId) return { reason: 'scope' };

  const lookupDeviceWorkspaceId = deviceScope === 'personal' ? undefined : workspaceId;
  const devices = new DeviceModel(db, userId, lookupDeviceWorkspaceId);
  const [operation, member, device] = await Promise.all([
    // Visitor runs use the creator's userId but must not use the creator's credentials.
    findCredentialRun(db, userId, workspaceId, operationId),
    workspaceId ? new WorkspaceMemberModel(db, userId).getMember(workspaceId, userId) : true,
    // Look up in the exact device pool scope; never fall back across personal/workspace pools.
    lookupDeviceWorkspaceId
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
  if (!device || device.workspaceId !== (lookupDeviceWorkspaceId ?? null)) {
    if (deviceScope === 'personal' && workspaceId) return { reason: 'scope' };
    return { reason: 'device' };
  }
  if (isManagedCloudDevice(device)) {
    if (deviceScope === 'personal' && workspaceId) return { reason: 'scope' };
    if (!(await managedDeviceProvider.isAvailable())) return { reason: 'service' };
    return { computer: 'managed', deviceWorkspaceId: lookupDeviceWorkspaceId, operation };
  }
  // Self-connected remote devices are eligible only when enrolled by the requester themselves.
  if (device.userId !== userId) return { reason: 'device' };
  return { computer: 'own', deviceWorkspaceId: lookupDeviceWorkspaceId, operation };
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
  const found = await resolveManagedCredentialOperation(await getServerDB(), input);
  if (
    'reason' in found ||
    findApprovedCredential(found.operation.metadata, input)?.credentialId !== input.credentialId
  )
    return;
  const { deviceId, userId } = input;
  const connected = await deviceGateway.readDeviceList(userId, found.deviceWorkspaceId);
  // An unreadable list says nothing about the computer, so it must not be reported as offline.
  if (!connected) return;
  if (!connected.some((device) => device.deviceId === deviceId && device.online))
    throw new ManagedComputerOfflineError('Managed credential command unavailable');
  return found;
};

/** Only called by the trusted tool executor. Issuance does not decrypt the credential. */
export const issueDeviceCredentialCommand = async (
  input: ManagedCredentialCommandInput,
): Promise<{
  computer: CredentialCommandComputer;
  deviceWorkspaceId?: string;
  ticket: string;
}> => {
  try {
    const auth = await authorizedOperation(input);
    if (auth) {
      const tickets =
        auth.computer === 'own'
          ? redisService.ownCredentialCommand
          : redisService.managedCredentialCommand;
      const ticket = await tickets.issue(input);
      if (ticket) {
        return {
          computer: auth.computer,
          deviceWorkspaceId: auth.deviceWorkspaceId,
          ticket,
        };
      }
    }
  } catch (error) {
    if (error instanceof ManagedComputerOfflineError) throw error;
    // Redis/DB errors can include command arguments. Do not propagate their cause.
  }
  throw new Error('Managed credential command unavailable');
};

/** Backwards-compatible wrapper returning only the issued ticket. */
export const issueManagedCredentialCommand = async (
  input: ManagedCredentialCommandInput,
): Promise<string> => (await issueDeviceCredentialCommand(input)).ticket;

/** Only called after the device endpoint has verified the managed-device bearer token. */
export const redeemManagedCredentialCommand = async (
  ticket: string,
  principal: ManagedDevicePrincipal,
): Promise<RedeemedCredentialCommand | null> => {
  try {
    const grant = await redisService.managedCredentialCommand.consume(ticket, principal);
    const auth = grant && (await authorizedOperation(grant));
    if (!grant || !auth || auth.computer !== 'managed') return null;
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
    const source = await credentialSource(auth.operation.metadata, {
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

/**
 * Only called with a user id proved by that person's own OIDC login (never an API key,
 * run token or managed-device token). Delivers only the requester's own credentials
 * (`isOwnCredential`) to a remote device they connected themselves.
 */
export const redeemOwnCredentialCommand = async (
  ticket: string,
  userId: string,
): Promise<RedeemedCredentialCommand | null> => {
  try {
    const grant = await redisService.ownCredentialCommand.consume(ticket, { userId });
    const auth = grant && (await authorizedOperation(grant));
    if (!grant || !auth || auth.computer !== 'own') return null;
    if (Date.now() >= grant.expiresAt) return null;
    const {
      command,
      credentialId,
      cwd,
      key,
      operationId,
      sandbox,
      sandboxNetwork,
      topicId,
      workspaceId,
    } = grant;

    const source = await credentialSource(auth.operation.metadata, {
      key,
      operationId,
      record: false,
      userId,
      workspaceId,
    });
    // What another member granted stays on cloud computers.
    if (!source || source.userId !== userId) return null;
    if (source.credentialId !== undefined && source.credentialId !== credentialId) return null;
    if (!(await isOwnCredential({ credentialId, userId, workspaceId }))) return null;

    const env = await resolveManagedCredentialEnv({
      ...(source.includePrivate && { includePrivate: true }),
      credentialId,
      key,
      userId: source.userId,
      workspaceId,
    });
    if (env && Object.keys(env).length) {
      if (Date.now() >= grant.expiresAt) return null;
      return { command, cwd, env, operationId, sandbox, sandboxNetwork };
    }

    const file = await resolveOwnFileCredential({
      credentialId,
      key,
      topicId,
      userId: source.userId,
      workspaceId,
    });
    if (!file || Date.now() >= grant.expiresAt) return null;
    return { command, cwd, env: {}, files: [file], operationId, sandbox, sandboxNetwork };
  } catch {
    // Upstream failures can include plaintext. Never log them or put them in a response.
    return null;
  }
};

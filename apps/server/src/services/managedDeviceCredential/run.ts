import type { LobeChatDatabase } from '@lobechat/database';
import { agents } from '@lobechat/database/schemas';
import { sanitizeDeviceAgentEnv } from '@lobechat/heterogeneous-agents';
import { isManagedCloudDevice } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';
import pMap from 'p-map';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { getServerDB } from '@/database/core/web-server';
import { DeviceModel } from '@/database/models/device';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { notTrashed } from '@/database/utils/softDelete';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { redisService } from '@/server/services/redis';
import type {
  HandExecEnvTicketInput,
  ManagedCredentialRunInput,
} from '@/server/services/redis/managedCredentialCommand';

import { lookupManagedCredential, resolveManagedCredentialEnv } from './market';
import { findCredentialRun } from './operation';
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

export interface HandExecEnv {
  agentEnv?: Record<string, string>;
  credentials?: Record<string, string>;
}

const resolveRunComputer = async (
  db: LobeChatDatabase,
  input: Pick<ManagedCredentialRunInput, 'deviceId' | 'runWorkspaceId' | 'userId' | 'workspaceId'>,
): Promise<RunComputer | undefined> => {
  const { deviceId, runWorkspaceId, userId, workspaceId } = input;
  if (workspaceId && workspaceId !== runWorkspaceId) return undefined;

  const devices = new DeviceModel(db, userId, workspaceId);
  const [device, member] = await Promise.all([
    workspaceId
      ? devices.findWorkspaceDeviceById(deviceId)
      : devices.findPersonalByDeviceId(deviceId),
    runWorkspaceId ? new WorkspaceMemberModel(db, userId).getMember(runWorkspaceId, userId) : true,
  ]);
  if (!member || !device || device.workspaceId !== (workspaceId ?? null)) return undefined;

  if (isManagedCloudDevice(device))
    return (await managedDeviceProvider.isAvailable()) ? 'managed' : undefined;
  // `userId` of a workspace device is the member who connected it.
  return device.userId === userId ? 'own' : undefined;
};

/**
 * The credentials an external agent's run may have in its environment: those its requester
 * attached or allowed for it, and only when they typed every request it answers. Read again at
 * redemption, so text that joined the run in between ends it.
 */
const runCredentials = async (
  db: LobeChatDatabase,
  input: ManagedCredentialRunInput,
): Promise<RunCredentials> => {
  const { operationId, runWorkspaceId, userId, workspaceId } = input;
  // A device of another workspace is never this run's.
  const none = { keys: [] };
  if (workspaceId && workspaceId !== runWorkspaceId) return none;
  const operation = await findCredentialRun(db, userId, runWorkspaceId, operationId);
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

  const computer = await resolveRunComputer(db, input);
  return computer ? { computer, keys, metadata: operation.metadata } : none;
};

const matchesHandTarget = (
  metadata: Record<string, unknown> | null | undefined,
  deviceId: string,
  workspaceId: string | undefined,
): boolean => {
  const hand = metadata?.heteroHand as
    { deviceId?: unknown; deviceWorkspaceId?: unknown; mode?: unknown } | undefined;
  if (!hand || typeof hand !== 'object') return false;
  const handWorkspaceId =
    typeof hand.deviceWorkspaceId === 'string' && hand.deviceWorkspaceId
      ? hand.deviceWorkspaceId
      : undefined;
  return (
    hand.mode === 'local-system' &&
    hand.deviceId === deviceId &&
    handWorkspaceId === (workspaceId ?? undefined)
  );
};

interface HandExecRunContext {
  agentId?: string | null;
  computer?: RunComputer;
  keys: string[];
  metadata?: Record<string, unknown> | null;
}

const handExecContext = async (
  db: LobeChatDatabase,
  input: HandExecEnvTicketInput,
): Promise<HandExecRunContext> => {
  const { deviceId, operationId, runWorkspaceId, userId, workspaceId } = input;
  const none: HandExecRunContext = { keys: [] };
  if (workspaceId && workspaceId !== runWorkspaceId) return none;

  const operation = await findCredentialRun(db, userId, runWorkspaceId, operationId);
  if (
    !operation ||
    operation.status !== 'running' ||
    operation.parentOperationId ||
    operation.userId !== userId ||
    operation.workspaceId !== (runWorkspaceId ?? null) ||
    !matchesHandTarget(operation.metadata, deviceId, workspaceId)
  )
    return none;

  const computer = await resolveRunComputer(db, input);
  if (!computer) return none;

  const keys = isRequesterAuthoredRun(operation.metadata)
    ? attachedCredentialKeys(operation.metadata)
    : [];
  return {
    agentId: operation.agentId,
    computer,
    keys,
    metadata: operation.metadata,
  };
};

const resolveVaultCredentials = async (params: {
  computer: RunComputer;
  keys: string[];
  metadata: Record<string, unknown> | null | undefined;
  operationId: string;
  runWorkspaceId?: string;
  userId: string;
}): Promise<Record<string, string> | undefined> => {
  const { computer, keys, metadata, operationId, runWorkspaceId, userId } = params;
  if (keys.length === 0) return undefined;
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
  const env = Object.assign({}, ...resolved) as Record<string, string>;
  return Object.keys(env).length > 0 ? env : undefined;
};

const resolveAgentEnvForHand = async (
  db: LobeChatDatabase,
  params: {
    agentId: string | null | undefined;
    agentType: string;
    runWorkspaceId?: string;
    userId: string;
  },
): Promise<Record<string, string> | undefined> => {
  const { agentId, agentType, runWorkspaceId, userId } = params;
  if (!agentId) return undefined;
  const scopeFilter = runWorkspaceId
    ? eq(agents.workspaceId, runWorkspaceId)
    : and(eq(agents.userId, userId), isNull(agents.workspaceId));
  const [row] = await db
    .select({ agencyConfig: agents.agencyConfig })
    .from(agents)
    .where(and(eq(agents.id, agentId), scopeFilter, notTrashed(agents.isDeleted)))
    .limit(1);
  const provider = row?.agencyConfig?.heterogeneousProvider;
  if (!provider || provider.type !== agentType) return undefined;
  return sanitizeDeviceAgentEnv(provider.env);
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

/**
 * A ticket a Brain-Hand Hand device redeems for the run's sanitized `agentEnv` and allowed Vault
 * credentials. Returns undefined when neither is present or when the Hand is not eligible.
 * Nothing is decrypted here and no env values enter Redis.
 */
export const issueHandExecEnvTicket = async (
  db: LobeChatDatabase,
  input: HandExecEnvTicketInput & { hasAgentEnv?: boolean },
): Promise<string | undefined> => {
  try {
    const { hasAgentEnv, ...grant } = input;
    const { computer, keys } = await handExecContext(db, grant);
    if (!computer || (!hasAgentEnv && keys.length === 0)) return;
    const tickets =
      computer === 'own' ? redisService.ownHandExecEnv : redisService.managedHandExecEnv;
    return (await tickets.issue(grant)) ?? undefined;
  } catch {
    // The run goes on without Hand env injection rather than failing dispatch.
  }
};

/** The variables of the run a redeemed ticket named, read from the vaults now. */
const resolveRunEnv = async (
  { expiresAt, ...input }: ManagedCredentialRunInput & { expiresAt: number },
  expected: RunComputer,
): Promise<Record<string, string> | null> => {
  const { computer, keys, metadata } = await runCredentials(await getServerDB(), input);
  if (computer !== expected) return null;
  const env = await resolveVaultCredentials({
    computer,
    keys,
    metadata,
    operationId: input.operationId,
    runWorkspaceId: input.runWorkspaceId,
    userId: input.userId,
  });
  if (Date.now() >= expiresAt) return null;
  return env ?? null;
};

/** The agent env and allowed Vault credentials for one live Brain-Hand Hand target. */
const resolveHandExecEnv = async (
  { expiresAt, ...input }: HandExecEnvTicketInput & { expiresAt: number },
  expected: RunComputer,
): Promise<HandExecEnv | null> => {
  const db = await getServerDB();
  const { agentId, computer, keys, metadata } = await handExecContext(db, input);
  if (computer !== expected) return null;

  const [agentEnv, credentials] = await Promise.all([
    resolveAgentEnvForHand(db, {
      agentId,
      agentType: input.agentType,
      runWorkspaceId: input.runWorkspaceId,
      userId: input.userId,
    }),
    resolveVaultCredentials({
      computer,
      keys,
      metadata,
      operationId: input.operationId,
      runWorkspaceId: input.runWorkspaceId,
      userId: input.userId,
    }),
  ]);
  if (Date.now() >= expiresAt) return null;
  if (!agentEnv && !credentials) return null;
  return {
    ...(agentEnv ? { agentEnv } : {}),
    ...(credentials ? { credentials } : {}),
  };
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

/** Only called after the managed-device endpoint has verified the Hand's managed-device JWT. */
export const redeemHandExecEnv = async (
  ticket: string,
  principal: ManagedDevicePrincipal,
): Promise<HandExecEnv | null> => {
  try {
    const grant = await redisService.managedHandExecEnv.read(ticket, principal);
    if (!grant) return null;
    const expiresAt = Math.min(grant.expiresAt, principal.expiresAt);
    return await resolveHandExecEnv({ ...grant, expiresAt }, 'managed');
  } catch {
    // Upstream failures can include plaintext. Never log them or put them in a response.
    return null;
  }
};

/** Only called with a user id proved by that person's own login, never by a run's token. */
export const redeemOwnHandExecEnv = async (
  ticket: string,
  userId: string,
): Promise<HandExecEnv | null> => {
  try {
    const grant = await redisService.ownHandExecEnv.read(ticket, { userId });
    return grant && (await resolveHandExecEnv(grant, 'own'));
  } catch {
    // As above: never log it or put it in a response.
    return null;
  }
};

import { isHiddenBrainDevice } from '@lobechat/types';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentModel } from '@/database/models/agent';
import type {
  AgentAccountBindingModel,
  AgentDeviceAccountBindingModel,
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
  SafeAccount,
} from '@/database/models/agentQuota';
import type { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import { QuotaBindingRole } from '@/database/types/agentQuota';
import { canOperateWorkspaceDevice } from '@/server/routers/lambda/deviceWorkspaceGuard';

/** Optional device / agent context that authorizes read-only quota usage & history. */
export interface QuotaReadScope {
  agentId?: string;
  /** Gateway device id (`devices.device_id`), e.g. `agencyConfig.boundDeviceId`. */
  deviceId?: string;
  workspaceRole?: WorkspaceRole;
}

/** Minimal read-only account handle returned to callers without account-management access. */
export interface ReadableQuotaAccount {
  displayName: string | null;
  externalAccountId: string | null;
  id: string;
  planTier: string | null;
  provider: string;
  rateLimitTier: string | null;
  updatedAt: Date | null;
}

export interface QuotaReadAccessDeps {
  accounts: AgentProviderAccountModel;
  bindings: AgentAccountBindingModel;
  db: LobeChatDatabase;
  deviceBindings: AgentDeviceAccountBindingModel;
  devices: DeviceModel;
  logins: AgentProviderAccountLoginModel;
  userId: string;
  workspaceId?: string;
}

const toReadableAccount = (account: SafeAccount): ReadableQuotaAccount => ({
  displayName: account.displayName ?? null,
  externalAccountId: account.externalAccountId ?? null,
  id: account.id,
  planTier: account.planTier ?? null,
  provider: account.provider,
  rateLimitTier: account.rateLimitTier ?? null,
  updatedAt: account.updatedAt ?? null,
});

/**
 * Resolve `devices.id` for a workspace device the caller is allowed to operate
 * (mirrors `assertDeviceOperable`: visible, not a hidden Brain node, and the
 * caller holds a non-viewer role on a public device or manages it).
 */
const resolveOperableWorkspaceDeviceRowId = async (
  deps: QuotaReadAccessDeps,
  gatewayDeviceId: string,
  workspaceRole: WorkspaceRole | undefined,
): Promise<string | undefined> => {
  const row = await deps.devices.findWorkspaceDeviceById(gatewayDeviceId);
  if (!row || isHiddenBrainDevice(row)) return undefined;
  if (!canOperateWorkspaceDevice(workspaceRole, deps.userId, row)) return undefined;
  return row.id;
};

/**
 * Account ids in the current workspace whose read-only quota usage & history
 * this caller may view through an operable device or accessible agent, even
 * when the underlying subscription account is `private`.
 *
 * Never grants account-management writes (binding, switching, editing, deleting)
 * or exposes private accounts in `listAccounts`.
 */
const resolveAuthorizedAccountIds = async (
  deps: QuotaReadAccessDeps,
  scope: QuotaReadScope,
): Promise<Set<string>> => {
  const authorized = new Set<string>();
  if (!deps.workspaceId || (!scope.deviceId && !scope.agentId)) return authorized;

  const requestedDeviceRowId = scope.deviceId
    ? await resolveOperableWorkspaceDeviceRowId(deps, scope.deviceId, scope.workspaceRole)
    : undefined;

  if (requestedDeviceRowId) {
    const logins = await deps.logins.listByDevice(requestedDeviceRowId);
    for (const login of logins) authorized.add(login.accountId);
  }

  if (scope.agentId) {
    const agentModel = new AgentModel(deps.db, deps.userId, deps.workspaceId);
    const agentVisible = await agentModel.existsById(scope.agentId);
    if (agentVisible) {
      const bindings = await deps.bindings.listByAgent(scope.agentId);
      for (const binding of bindings) {
        if (binding.enabled && binding.role !== QuotaBindingRole.disabled) {
          authorized.add(binding.accountId);
        }
      }

      if (requestedDeviceRowId) {
        const deviceChoice = await deps.deviceBindings.find(scope.agentId, requestedDeviceRowId);
        if (deviceChoice) authorized.add(deviceChoice.accountId);
      }

      const agencyConfig = await agentModel.getAgentAgencyConfig(scope.agentId);
      const boundDeviceId = agencyConfig?.boundDeviceId;
      if (boundDeviceId && boundDeviceId !== scope.deviceId) {
        const boundDeviceRowId = await resolveOperableWorkspaceDeviceRowId(
          deps,
          boundDeviceId,
          scope.workspaceRole,
        );
        if (boundDeviceRowId) {
          const [boundLogins, boundChoice] = await Promise.all([
            deps.logins.listByDevice(boundDeviceRowId),
            deps.deviceBindings.find(scope.agentId, boundDeviceRowId),
          ]);
          for (const login of boundLogins) authorized.add(login.accountId);
          if (boundChoice) authorized.add(boundChoice.accountId);
        }
      }
    }
  }

  return authorized;
};

/**
 * Whether this caller may read non-sensitive quota data (latest readings,
 * windows, snapshot series, usage turns) for `accountId` — either directly
 * through account visibility or via read-only device/agent access.
 */
export const canReadQuotaAccount = async (
  deps: QuotaReadAccessDeps,
  accountId: string,
  scope?: QuotaReadScope,
): Promise<boolean> => {
  if (await deps.accounts.findById(accountId)) return true;
  if (!deps.workspaceId || (!scope?.deviceId && !scope?.agentId)) return false;

  const authorized = await resolveAuthorizedAccountIds(deps, scope);
  if (!authorized.has(accountId)) return false;
  return !!(await deps.accounts.findInScopeById(accountId));
};

/**
 * Resolve a read-only quota account handle for a provider (and optional
 * `externalAccountId`) that the caller may read directly or via an operable
 * device / accessible agent. Returns `null` when none is authorized.
 */
export const resolveReadableQuotaAccount = async (
  deps: QuotaReadAccessDeps,
  params: QuotaReadScope & {
    externalAccountId?: string;
    provider: string;
  },
): Promise<ReadableQuotaAccount | null> => {
  if (params.externalAccountId) {
    const visible = await deps.accounts.findByExternalId(params.provider, params.externalAccountId);
    if (visible) return toReadableAccount(visible);
    if (!deps.workspaceId || (!params.deviceId && !params.agentId)) return null;

    const inScope = await deps.accounts.findInScopeByExternalId(
      params.provider,
      params.externalAccountId,
    );
    if (!inScope) return null;

    const authorized = await resolveAuthorizedAccountIds(deps, params);
    return authorized.has(inScope.id) ? toReadableAccount(inScope) : null;
  }

  const authorized = await resolveAuthorizedAccountIds(deps, params);
  if (authorized.size > 0) {
    const candidate = (await deps.accounts.listInScopeByIds([...authorized])).find(
      (account) => account.provider === params.provider,
    );
    if (candidate) return toReadableAccount(candidate);
  }

  // Never fall back to another machine's account when a specific device was named.
  if (params.deviceId) return null;

  const fallback = (await deps.accounts.list()).find(
    (account) => account.provider === params.provider,
  );
  return fallback ? toReadableAccount(fallback) : null;
};

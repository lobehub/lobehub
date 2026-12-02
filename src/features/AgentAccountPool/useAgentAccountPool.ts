'use client';

import {
  claudeCodeAgentEnvPicksLogin,
  codexAgentEnvPicksLogin,
  isAccountPoolRouted,
} from '@lobechat/heterogeneous-agents/quota';
import type { AgentSubscriptionMode, LobeAgentAgencyConfig } from '@lobechat/types';
import { resolveSubscriptionMode } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';
import { useUserStore } from '@/store/user';

import { poolsForAgentType } from './agentPools';

type SubscriptionPatch = Pick<LobeAgentAgencyConfig, 'accountPoolId' | 'subscriptionMode'>;

/**
 * An agent's subscription setup: which way it runs (the bound device's login or
 * an account pool), the pools of its type and the bound one, and ways to change
 * them. The agent's managers set the shared default; a workspace member's pick
 * is stored as their own override and never touches anyone else's runs.
 */
export const useAgentAccountPool = (agentId: string) => {
  const { t } = useTranslation('common');
  const [useFetchQuotaPools, refreshQuotaPools] = useAgentQuotaStore((s) => [
    s.useFetchQuotaPools,
    s.refreshQuotaPools,
  ]);
  const sync = useFetchQuotaPools();
  const allPools = useAgentQuotaStore(agentQuotaSelectors.pools);
  // The caller's effective config: the shared row with their own override on top.
  const { agencyConfig, canSelectExecutionTarget, isPreferenceLoading } = useEffectiveAgencyConfig(
    agentId,
    { topicId: null },
  );
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const updateWorkspaceUserPreference = useUserStore((s) => s.updateWorkspaceUserPreference);
  // The SWR value is keyed by the active workspace; the store bucket is not, and can still hold the previous one.
  const { data: fetchedPreference } = useUserStore((s) => s.useFetchWorkspaceUserPreference)();
  const agentWorkspaceId = useAgentStore((s) => s.agentMap[agentId]?.workspaceId);
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const [saving, setSaving] = useState(false);

  const providerType = agencyConfig?.heterogeneousProvider?.type;
  const { pools, provider } = poolsForAgentType(allPools, providerType);
  const mode = resolveSubscriptionMode(agencyConfig);
  const poolId = agencyConfig?.accountPoolId ?? undefined;
  const bound = poolId ? allPools?.find((pool) => pool.id === poolId) : undefined;
  const providerEnv = agencyConfig?.heterogeneousProvider?.env;
  // The agent's own env already names its login, which a pool cannot override.
  const envPicksLogin =
    providerType === 'claude-code'
      ? claudeCodeAgentEnvPicksLogin(providerEnv)
      : providerType === 'codex'
        ? codexAgentEnvPicksLogin(providerEnv)
        : false;

  const write = async (patch: SubscriptionPatch): Promise<boolean> => {
    // Until the workspace preference hydrates, a personal override may exist unseen.
    if (isPreferenceLoading) return false;
    setSaving(true);
    try {
      const preference =
        fetchedPreference === undefined
          ? useUserStore.getState().workspaceUserPreference
          : (fetchedPreference ?? {});
      const own = preference.agentDeviceOverrides?.[agentId];
      if (canManageAgent || !agentWorkspaceId) {
        const previous = agentByIdSelectors.getAgencyConfigById(agentId)(useAgentStore.getState());
        // `rethrow`: a failed shared save has already rolled back and toasted, and must
        // not go on to delete the manager's own valid override.
        await updateAgentConfigById(agentId, { agencyConfig: patch }, { rethrow: true });
        // A manager's own earlier pick would keep shadowing the default they just set.
        if (agentWorkspaceId && own && ('subscriptionMode' in own || 'accountPoolId' in own)) {
          const { accountPoolId: _pool, subscriptionMode: _mode, ...rest } = own;
          try {
            await updateWorkspaceUserPreference({
              agentDeviceOverrides: { ...preference.agentDeviceOverrides, [agentId]: rest },
            });
          } catch (error) {
            // Others must not keep the new default while this manager stays on the old pick.
            await updateAgentConfigById(
              agentId,
              {
                agencyConfig: {
                  accountPoolId: previous?.accountPoolId ?? null,
                  subscriptionMode: previous?.subscriptionMode ?? resolveSubscriptionMode(previous),
                },
              },
              { rethrow: true },
            ).catch(() => {});
            throw error;
          }
        }
      } else {
        await updateWorkspaceUserPreference({
          agentDeviceOverrides: {
            ...preference.agentDeviceOverrides,
            [agentId]: { ...preference.agentDeviceOverrides?.[agentId], ...patch },
          },
        });
      }
      // The pools list names the agents bound to each pool.
      await refreshQuotaPools().catch(() => {});
      return true;
    } catch {
      toast.error(t('saveAgentConfigFail'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Switch the run mode; the pool binding stays, so switching back needs no re-pick. */
  const setMode = (next: AgentSubscriptionMode) =>
    next === mode ? Promise.resolve(true) : write({ subscriptionMode: next });

  /** Bind (or, with `null`, clear) the pool. Picking a pool also selects pool mode. */
  const bind = (next: string | null) =>
    write(next ? { accountPoolId: next, subscriptionMode: 'pool' } : { accountPoolId: null });

  return {
    bind,
    /** The bound pool, when the list holds it (it may have been deleted). */
    bound,
    /** Whether the caller may switch: the agent's managers, or a member while the shared config allows a personal pick. */
    canManage: !isPreferenceLoading && (canManageAgent || canSelectExecutionTarget),
    /** A member picking for themselves: their choice is personal. */
    /** Switching to the device leaves a route to run on: a bound device or a non-device target. */
    hasDeviceRoute: agencyConfig?.executionTarget !== 'device' || !!agencyConfig?.boundDeviceId,
    isPersonalPick: !canManageAgent && !!agentWorkspaceId,
    /** The agent's env picks its own login: the pool option is unavailable. */
    envPicksLogin,
    loadError: sync.error,
    mode,
    poolId,
    /** Bound to a pool in pool mode, but the agent's env picks its own login: runs skip the pool. */
    poolSkipped: mode === 'pool' && !!poolId && !isAccountPoolRouted(agencyConfig),
    pools,
    provider,
    saving,
    setMode,
  };
};

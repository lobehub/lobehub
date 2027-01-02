'use client';

import type { ClaudeCodeQuotaSnapshot } from '@lobechat/electron-client-ipc';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import HeteroQuotaDeviceFooter from '@/business/client/heteroQuota/HeteroQuotaDeviceFooter';
import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { useSingleton } from '@/hooks/useSingleton';
import { useIsDeviceRpcEnabled } from '@/store/device';

import { useSelectedHeteroModel } from '../../HeteroModel/useEffectiveHeteroProvider';
import {
  CLAUDE_QUOTA_REFRESH_MS,
  type ClaudeCodePanelSnapshot,
  createClaudeCodeQuotaReader,
} from './claudeCodeQuotaReader';
import { QuotaAccountActions, QuotaAccountIdentityHeader } from './QuotaAccountHeader';
import type { QuotaWindowItem } from './QuotaMenu';
import QuotaMenu, { createQuotaSourceKey } from './QuotaMenu';
import { isScopedQuotaModel } from './quotaViewModel';

const createErrorSnapshot = (error: unknown): ClaudeCodeQuotaSnapshot => ({
  error: error instanceof Error ? error.message : String(error),
  provider: 'claude-code',
  scopedWeekly: null,
  session: null,
  status: 'error',
  updatedAt: Date.now(),
  weekly: null,
});

const isRateLimitError = (quota: ClaudeCodeQuotaSnapshot) => quota.error?.includes('429') ?? false;

const shouldStopPolling = (quota: ClaudeCodePanelSnapshot | null) =>
  (quota?.status === 'unavailable' && quota.reason === 'unsupported-client') ||
  quota?.refreshUnavailableReason === 'unsupported-client';

interface ClaudeCodeQuotaMenuProps {
  /** Bound execution device to sample instead of the local desktop login. */
  deviceId?: string;
  env?: Record<string, string>;
}

const ClaudeCodeQuotaMenu = memo<ClaudeCodeQuotaMenuProps>(({ deviceId, env }) => {
  const { t } = useTranslation('chat');
  const agentId = useAgentId();
  const rpcEnabled = useIsDeviceRpcEnabled(deviceId);
  const selectedModel = useSelectedHeteroModel();
  const sourceKey = createQuotaSourceKey('claude-code', agentId, deviceId ?? 'local', env);
  // A persisted account becomes eligible for a device only after this mounted
  // menu has observed that device return the same external account identity.
  // This avoids painting another machine's pinned/first account on a device
  // switch while still preserving last-known-good data after later failures.
  const trustedDeviceAccounts = useSingleton(() => new Map<string, string>());

  const fetchQuota = useMemo(
    () =>
      createClaudeCodeQuotaReader({
        agentId,
        deviceId,
        env,
        rpcEnabled,
        trustedDeviceAccounts,
      }),
    [agentId, deviceId, env, rpcEnabled, trustedDeviceAccounts],
  );

  const getWindows = useCallback(
    (quota: ClaudeCodeQuotaSnapshot): QuotaWindowItem[] => [
      {
        compactGroup: 'global',
        compactLabel: t('heteroAgent.quota.session'),
        key: 'session',
        label: t('heteroAgent.quota.session'),
        window: quota.session,
      },
      {
        compactGroup: 'global',
        compactLabel: t('heteroAgent.quota.weekly'),
        key: 'weekly',
        label: t('heteroAgent.quota.weekly'),
        window: quota.weekly,
      },
      ...(quota.scopedWeekly
        ? [
            {
              compactGroup: 'scopedWeekly',
              compactLabel: quota.scopedWeekly.modelName,
              // A model's own weekly limit only bounds runs on that model.
              hideInCompact: !isScopedQuotaModel(selectedModel, quota.scopedWeekly.modelName),
              key: 'scopedWeekly',
              label: t('heteroAgent.claudeQuota.scopedWeekly', {
                model: quota.scopedWeekly.modelName,
              }),
              window: quota.scopedWeekly.window,
            },
          ]
        : []),
    ],
    [selectedModel, t],
  );

  const getReasonText = useCallback(
    (reason: ClaudeCodeQuotaSnapshot['reason']) => {
      switch (reason) {
        case 'credentials-expired': {
          return t('heteroAgent.claudeQuota.unavailableExpired');
        }
        case 'credentials-not-found': {
          return t('heteroAgent.claudeQuota.unavailableNotFound');
        }
        case 'external-auth': {
          return t('heteroAgent.claudeQuota.unavailableExternalAuth');
        }
        case 'request-blocked': {
          return t('heteroAgent.claudeQuota.unavailableRequestBlocked');
        }
        default: {
          return undefined;
        }
      }
    },
    [t],
  );

  const getUnavailableText = useCallback(
    (quota: ClaudeCodeQuotaSnapshot) => getReasonText(quota.reason),
    [getReasonText],
  );

  const getStaleNotice = useCallback(
    (quota: ClaudeCodePanelSnapshot) =>
      quota.refreshUnavailableReason ? getReasonText(quota.refreshUnavailableReason) : undefined,
    [getReasonText],
  );

  const getErrorText = useCallback(
    (quota: ClaudeCodeQuotaSnapshot) => {
      if (isRateLimitError(quota)) return t('heteroAgent.claudeQuota.errorRateLimited');
      // Never surface the raw fetch error (e.g. "fetch failed") — this branch only
      // shows when there is no persisted data to fall back to.
      return t('heteroAgent.claudeQuota.errorGeneric');
    },
    [t],
  );

  const getRefreshErrorText = useCallback(
    (quota: ClaudeCodeQuotaSnapshot) => {
      if (isRateLimitError(quota)) return t('heteroAgent.claudeQuota.refreshRateLimited');
    },
    [t],
  );

  return (
    <QuotaMenu
      // The account manager is where accounts are added and switched, and an
      // account with no readings yet is exactly when it is needed.
      alwaysRenderFooter
      alwaysRenderHeader
      autoRefreshMs={CLAUDE_QUOTA_REFRESH_MS}
      createErrorSnapshot={createErrorSnapshot}
      fetchQuota={fetchQuota}
      getErrorText={getErrorText}
      getRefreshErrorText={getRefreshErrorText}
      getStaleNotice={getStaleNotice}
      getUnavailableText={getUnavailableText}
      getWindows={getWindows}
      paused={!rpcEnabled}
      renderIdentity={(quota, meta) => <QuotaAccountIdentityHeader meta={meta} snapshot={quota} />}
      shouldStopPolling={shouldStopPolling}
      sourceKey={sourceKey}
      title={t('heteroAgent.claudeQuota.title')}
      tooltip={t('heteroAgent.claudeQuota.tooltip')}
      headerAction={
        agentId && deviceId ? (
          <HeteroQuotaDeviceFooter
            agentId={agentId}
            deviceId={deviceId}
            providerType="claude-code"
          />
        ) : undefined
      }
      renderHeaderActions={(quota) => (
        <QuotaAccountActions deviceId={deviceId} provider="claude-code" snapshot={quota} />
      )}
    />
  );
});

ClaudeCodeQuotaMenu.displayName = 'ClaudeCodeQuotaMenu';

export default ClaudeCodeQuotaMenu;

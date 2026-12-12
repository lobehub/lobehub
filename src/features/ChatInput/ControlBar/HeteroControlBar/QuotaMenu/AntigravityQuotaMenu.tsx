'use client';

import type {
  AntigravityQuotaBucket,
  AntigravityQuotaParams,
  AntigravityQuotaSnapshot,
} from '@lobechat/heterogeneous-agents/quota';
import { Flexbox, Text } from '@lobehub/ui';
import type { TFunction } from 'i18next';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { antigravityQuotaService } from '@/services/antigravityQuota';

import { antigravityGroupLabel, toAntigravityWindow } from './antigravityQuotaView';
import type { QuotaBodyHelpers, QuotaWindowItem } from './QuotaMenu';
import QuotaMenu, { createQuotaSourceKey } from './QuotaMenu';

const hasBuckets = (quota: AntigravityQuotaSnapshot) =>
  quota.groups.some((group) => group.buckets.length > 0);
const createErrorSnapshot = (): AntigravityQuotaSnapshot => ({
  error: 'Antigravity quota is unavailable',
  errorCode: 'command_failed',
  groups: [],
  provider: 'antigravity',
  status: 'error',
  updatedAt: Date.now(),
});

const bucketLabel = (t: TFunction<'chat'>, bucket: AntigravityQuotaBucket) =>
  bucket.window === 'weekly'
    ? t('heteroAgent.quota.weekly')
    : bucket.window === '5h'
      ? t('heteroAgent.antigravityQuota.fiveHour')
      : bucket.name;

/** Buckets without a remaining fraction have no bar; say why in the same row position. */
const bucketFallbackText = (t: TFunction<'chat'>, bucket: AntigravityQuotaBucket) =>
  bucket.disabled
    ? t('heteroAgent.antigravityQuota.disabled')
    : bucket.remainingAmount !== null
      ? t('heteroAgent.antigravityQuota.remainingAmount', { amount: bucket.remainingAmount })
      : t('heteroAgent.antigravityQuota.unknown');

/** Native groups as headings, each bucket as the shared window row used by Claude Code and Codex. */
const AntigravityQuotaGroups = ({
  quota,
  now,
  renderWindow,
}: {
  quota: AntigravityQuotaSnapshot;
} & Pick<QuotaBodyHelpers<AntigravityQuotaSnapshot>, 'now' | 'renderWindow'>) => {
  const { t } = useTranslation('chat');
  return (
    <Flexbox gap={12}>
      {quota.groups.map((group) => (
        <Flexbox gap={6} key={group.name}>
          <Text strong style={{ fontSize: 12 }}>
            {group.name}
          </Text>
          {group.buckets.map((bucket) => {
            const label = bucketLabel(t, bucket);
            const window = toAntigravityWindow(bucket, now);
            if (window) return renderWindow({ key: bucket.id, label, window });
            return (
              <Flexbox horizontal gap={8} justify="space-between" key={bucket.id}>
                <Text style={{ fontSize: 12 }} type="secondary">
                  {label}
                </Text>
                <Text style={{ fontSize: 12 }} type="secondary">
                  {bucketFallbackText(t, bucket)}
                </Text>
              </Flexbox>
            );
          })}
        </Flexbox>
      ))}
    </Flexbox>
  );
};

/** Reuse quota-panel request ordering, scope isolation, persistence and refresh feedback. */
export const AntigravityQuotaMenu = ({
  command,
  deviceId,
  env,
}: AntigravityQuotaParams & { deviceId?: string }) => {
  const { t } = useTranslation('chat');
  const agentId = useAgentId();
  const sourceKey = createQuotaSourceKey('antigravity', agentId, deviceId, command, env);
  const fetchQuota = useMemo(
    () => (options?: { force?: boolean }) =>
      antigravityQuotaService.getQuota({ command, deviceId, env, force: options?.force }),
    [command, deviceId, env],
  );
  // Every bucket with a fraction is a window, so the trigger shows the tightest one per group
  // (`Gemini 69% · Claude/GPT 100%`) without opening the panel.
  const getWindows = useCallback(
    (quota: AntigravityQuotaSnapshot): QuotaWindowItem[] => {
      const now = Date.now();
      return quota.groups.flatMap((group) =>
        group.buckets.map((bucket) => ({
          compactGroup: group.name,
          compactLabel: antigravityGroupLabel(group),
          key: `${group.name}:${bucket.id}`,
          label: bucketLabel(t, bucket),
          window: toAntigravityWindow(bucket, now),
        })),
      );
    },
    [t],
  );
  const errorText = (quota: AntigravityQuotaSnapshot) => {
    switch (quota.errorCode) {
      case 'auth_required': {
        return t('heteroAgent.antigravityQuota.authRequired');
      }
      case 'cli_not_found': {
        return t('heteroAgent.antigravityQuota.cliNotFound');
      }
      case 'unsupported_client': {
        return t('heteroAgent.antigravityQuota.unsupported');
      }
      case 'timeout': {
        return t('heteroAgent.antigravityQuota.timeout');
      }
      default: {
        return t('heteroAgent.antigravityQuota.error');
      }
    }
  };
  return (
    <QuotaMenu
      autoRefreshMs={120_000}
      contentWidth={320}
      createErrorSnapshot={createErrorSnapshot}
      fetchQuota={fetchQuota}
      getErrorText={errorText}
      getRefreshErrorText={errorText}
      getUnavailableText={errorText}
      getWindows={getWindows}
      hasExtraData={hasBuckets}
      sourceKey={sourceKey}
      title={t('heteroAgent.antigravityQuota.title')}
      tooltip={t('heteroAgent.antigravityQuota.tooltip')}
      renderBody={(quota, { now, renderWindow }) => (
        <AntigravityQuotaGroups now={now} quota={quota} renderWindow={renderWindow} />
      )}
    />
  );
};

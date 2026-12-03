'use client';

import { type ExternalAgentType, HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { resolveExternalAgentId } from '@lobechat/types';
import {
  ActionIcon,
  Button as BaseButton,
  Button,
  createModal,
  createStaticStyles,
  cssVar,
  Flexbox,
  Icon,
  Select,
  Tag,
  Text,
  Tooltip,
  useModalContext,
} from '@lobehub/ui';
import { t as i18nT } from 'i18next';
import { BotIcon, CheckCircle2, MonitorSmartphone, RefreshCw, XCircle } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { checkExternalAgentAvailability } from '@/features/AgentDriver/externalAgentAvailability';
import {
  getBoundDevicePresence,
  getDeviceSelectState,
} from '@/features/HeterogeneousAgent/ExecutionEnvironment/boundDevicePresence';
import { useAgentStore } from '@/store/agent';
import { isDevicePresenceUnknown, useDeviceList } from '@/store/device';
import { densityVars } from '@/styles/densityVars';

const styles = createStaticStyles(({ css }) => ({
  card: css`
    padding-block: ${densityVars.cardPadding} 4px;
    padding-inline: ${densityVars.cardPadding};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};
  `,
  cardHeader: css`
    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;
    justify-content: space-between;

    padding-block-end: ${densityVars.contentGap};
  `,
  title: css`
    font-size: ${densityVars.fontSize};
    font-weight: 500;
  `,
  detailList: css`
    border-block-start: 1px solid ${cssVar.colorBorderSecondary};
  `,
  detailRow: css`
    display: flex;
    gap: ${densityVars.sectionGap};
    align-items: center;

    min-height: 44px;
    padding-block: 6px;

    & + & {
      border-block-start: 1px solid ${cssVar.colorBorderSecondary};
    }
  `,
  detailLabel: css`
    flex-shrink: 0;
    width: 96px;
    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
  `,
  detailContent: css`
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;

    min-width: 0;
  `,
  deviceItem: css`
    display: flex;
    gap: 6px;
    align-items: center;
  `,
}));

interface ChangeDeviceContentProps {
  currentDeviceId?: string;
  externalAgentId?: string;
  isWorkspaceAgent: boolean;
  onConfirm: (deviceId: string) => Promise<void> | void;
  platform: ExternalAgentType;
}

const ChangeDeviceContent = memo<ChangeDeviceContentProps>(
  ({ currentDeviceId, externalAgentId, isWorkspaceAgent, onConfirm, platform }) => {
    const { t } = useTranslation('setting');
    const { close, setCanDismissByClickOutside } = useModalContext();

    const [selectedDeviceId, setSelectedDeviceId] = useState<string | undefined>(currentDeviceId);
    const [capabilityResult, setCapabilityResult] = useState<
      { available: boolean; reason?: string; version?: string } | undefined
    >(undefined);
    const [checkingCapability, setCheckingCapability] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
      setCanDismissByClickOutside(!saving);
    }, [saving, setCanDismissByClickOutside]);

    // The shared device replica (see useDeviceList), partitioned by workspace.
    const {
      data: devices,
      error: deviceListError,
      isConfirmed,
      isLoading: loadingDevices,
      isValidating: validatingDevices,
      mutate: refreshDevices,
    } = useDeviceList();
    // Only online devices are offered, and neither a stored row's presence nor
    // a stored copy's missing rows are known until the server confirms the list
    // — keep the picker loading until then.
    const selectState = getDeviceSelectState({
      error: deviceListError,
      hasUnknownPresence: (devices ?? []).some(isDevicePresenceUnknown),
      isConfirmed,
      isLoading: loadingDevices,
      isValidating: validatingDevices,
    });

    const onlineDevices = (devices ?? []).filter(
      (d) =>
        d.online && (!isWorkspaceAgent || (d.scope === 'workspace' && d.visibility === 'public')),
    );

    const checkCapability = useCallback(
      async (deviceId: string) => {
        setCheckingCapability(true);
        setCapabilityResult(undefined);
        try {
          setCapabilityResult(
            await checkExternalAgentAvailability({ deviceId, externalAgentId, type: platform }),
          );
        } catch {
          setCapabilityResult({ available: false, reason: 'Check failed' });
        } finally {
          setCheckingCapability(false);
        }
      },
      [externalAgentId, platform],
    );

    const handleDeviceSelect = useCallback(
      (dId: string) => {
        setSelectedDeviceId(dId);
        void checkCapability(dId);
      },
      [checkCapability],
    );

    const handleSave = async () => {
      if (!selectedDeviceId) return;
      setSaving(true);
      try {
        await onConfirm(selectedDeviceId);
        close();
      } finally {
        setSaving(false);
      }
    };

    const capabilityOk = capabilityResult?.available === true;
    const capabilityBad = capabilityResult?.available === false;

    return (
      <Flexbox gap={16}>
        <Flexbox gap={12} paddingBlock={'12px 4px'}>
          <Select
            loading={selectState === 'loading'}
            placeholder={t('externalAgentConfig.selectDevice')}
            style={{ width: '100%' }}
            value={selectedDeviceId}
            options={onlineDevices.map((d) => ({
              label: (
                <div className={styles.deviceItem}>
                  <Icon icon={BotIcon} size={14} />
                  <span>{d.hostname}</span>
                  <Tag color="success" style={{ marginInlineEnd: 0 }}>
                    {t('externalAgentConfig.device.online')}
                  </Tag>
                </div>
              ),
              value: d.deviceId,
            }))}
            onChange={handleDeviceSelect}
          />
          {selectState === 'error' && (
            <AsyncError
              error={deviceListError}
              variant={'inline'}
              onRetry={() => void refreshDevices()}
            />
          )}
          {checkingCapability && (
            <Tag style={{ marginInlineEnd: 0 }}>
              {t('externalAgentConfig.availability.checking')}
            </Tag>
          )}
          {capabilityOk && (
            <Flexbox horizontal align="center" gap={4}>
              <Icon color="var(--lobe-color-success)" icon={CheckCircle2} size={14} />
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                {capabilityResult?.version ?? t('externalAgentConfig.availability.available')}
              </Tag>
            </Flexbox>
          )}
          {capabilityBad && (
            <Flexbox horizontal align="center" gap={4}>
              <Icon color="var(--lobe-color-error)" icon={XCircle} size={14} />
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {t('externalAgentConfig.availability.notInstalled')}
              </Tag>
            </Flexbox>
          )}
        </Flexbox>
        <Flexbox horizontal gap={8} justify={'flex-end'}>
          <BaseButton disabled={saving} onClick={close}>
            {t('cancel', { ns: 'common' })}
          </BaseButton>
          <BaseButton
            disabled={!selectedDeviceId || checkingCapability || capabilityBad}
            loading={saving}
            variant={'primary'}
            onClick={handleSave}
          >
            {t('externalAgentConfig.changeDevice')}
          </BaseButton>
        </Flexbox>
      </Flexbox>
    );
  },
);

ChangeDeviceContent.displayName = 'ChangeDeviceContent';

interface OpenChangeDeviceModalOptions {
  currentDeviceId?: string;
  externalAgentId?: string;
  isWorkspaceAgent: boolean;
  onConfirm: (deviceId: string) => Promise<void> | void;
  platform: ExternalAgentType;
}

const openChangeDeviceModal = (options: OpenChangeDeviceModalOptions) =>
  createModal({
    content: (
      <ChangeDeviceContent
        currentDeviceId={options.currentDeviceId}
        externalAgentId={options.externalAgentId}
        isWorkspaceAgent={options.isWorkspaceAgent}
        platform={options.platform}
        onConfirm={options.onConfirm}
      />
    ),
    footer: null,
    maskClosable: true,
    title: i18nT('externalAgentConfig.changeDevice', { ns: 'setting' }),
    width: 400,
  });

interface ExternalAgentConfigCardProps {
  onBoundDeviceChange?: (deviceId: string) => Promise<void> | void;
  provider: HeterogeneousProviderConfig;
}

const ExternalAgentConfigCard = memo<ExternalAgentConfigCardProps>(
  ({ provider, onBoundDeviceChange }) => {
    const { t } = useTranslation('setting');

    const agentId = useAgentStore((s) => s.activeAgentId);
    const boundDeviceId = useAgentStore((s) =>
      agentId ? s.agentMap[agentId]?.agencyConfig?.boundDeviceId : undefined,
    );
    // Workspace-scoped agents are reachable by every workspace member, but a
    // personal device is only reachable by its owner. Hide personal devices
    // from the picker so workspace agents can only bind workspace devices.
    const agentWorkspaceId = useAgentStore((s) =>
      agentId ? s.agentMap[agentId]?.workspaceId : undefined,
    );
    const isWorkspaceAgent = Boolean(agentWorkspaceId);

    const [capabilityResult, setCapabilityResult] = useState<
      { available: boolean; reason?: string; version?: string } | undefined
    >(undefined);
    const [checkingCapability, setCheckingCapability] = useState(false);

    const platformName = HETEROGENEOUS_TYPE_LABELS[provider.type] ?? provider.type;
    const externalAgentId = resolveExternalAgentId(provider);

    // The shared device replica — see the comment on the sibling call above.
    const { data: devices, isConfirmed } = useDeviceList();

    const boundDevice = devices?.find((d) => d.deviceId === boundDeviceId);
    const boundPresence = getBoundDevicePresence(boundDeviceId, boundDevice, isConfirmed);
    const boundPresenceUnknown = boundPresence === 'checking';

    const checkCapability = useCallback(
      async (deviceId: string) => {
        setCheckingCapability(true);
        setCapabilityResult(undefined);
        try {
          setCapabilityResult(
            await checkExternalAgentAvailability({
              deviceId,
              externalAgentId,
              type: provider.type as ExternalAgentType,
            }),
          );
        } catch {
          setCapabilityResult({ available: false, reason: 'Check failed' });
        } finally {
          setCheckingCapability(false);
        }
      },
      [externalAgentId, provider.type],
    );

    useEffect(() => {
      if (boundDeviceId && boundDevice?.online) {
        void checkCapability(boundDeviceId);
      }
    }, [boundDeviceId, boundDevice?.online, checkCapability]);

    const handleOpenChangeDevice = useCallback(() => {
      openChangeDeviceModal({
        currentDeviceId: boundDeviceId,
        externalAgentId,
        isWorkspaceAgent,
        onConfirm: async (deviceId) => {
          await onBoundDeviceChange?.(deviceId);
        },
        platform: provider.type as ExternalAgentType,
      });
    }, [boundDeviceId, externalAgentId, isWorkspaceAgent, onBoundDeviceChange, provider.type]);

    const renderAvailability = () => {
      if (!boundDeviceId) {
        return (
          <Tag style={{ marginInlineEnd: 0 }}>{t('externalAgentConfig.availability.noDevice')}</Tag>
        );
      }
      if (boundPresenceUnknown) {
        return (
          <Tag style={{ marginInlineEnd: 0 }}>{t('externalAgentConfig.availability.checking')}</Tag>
        );
      }
      if (!boundDevice?.online) {
        return (
          <Tag color="warning" style={{ marginInlineEnd: 0 }}>
            {t('externalAgentConfig.device.offline')}
          </Tag>
        );
      }
      if (checkingCapability) {
        return (
          <Tag style={{ marginInlineEnd: 0 }}>{t('externalAgentConfig.availability.checking')}</Tag>
        );
      }
      if (!capabilityResult) return null;
      if (capabilityResult.available) {
        return (
          <Flexbox horizontal align="center" gap={4}>
            <Icon color="var(--lobe-color-success)" icon={CheckCircle2} size={14} />
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              {capabilityResult.version ?? t('externalAgentConfig.availability.available')}
            </Tag>
          </Flexbox>
        );
      }
      return (
        <Flexbox horizontal align="center" gap={4}>
          <Icon color="var(--lobe-color-error)" icon={XCircle} size={14} />
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            {t('externalAgentConfig.availability.notInstalled')}
          </Tag>
        </Flexbox>
      );
    };

    return (
      <Flexbox className={styles.card} gap={0}>
        <div className={styles.cardHeader}>
          <Flexbox horizontal align="center" gap={8}>
            <Icon icon={MonitorSmartphone} size={16} />
            <Text strong className={styles.title}>
              {t('externalAgentConfig.title')}
            </Text>
          </Flexbox>
          <Tooltip title={t('externalAgentConfig.redetect')}>
            <ActionIcon
              aria-label={t('externalAgentConfig.redetect')}
              disabled={!boundDeviceId || checkingCapability}
              icon={RefreshCw}
              loading={checkingCapability}
              size="small"
              onClick={() => boundDeviceId && void checkCapability(boundDeviceId)}
            />
          </Tooltip>
        </div>
        <div className={styles.detailList}>
          <div className={styles.detailRow}>
            <Text className={styles.detailLabel}>{t('externalAgentConfig.platform.label')}</Text>
            <div className={styles.detailContent}>
              <Tag style={{ marginInlineEnd: 0 }}>{platformName}</Tag>
              {externalAgentId && (
                <Text code fontSize={12}>
                  {externalAgentId}
                </Text>
              )}
            </div>
          </div>
          <div className={styles.detailRow}>
            <Text className={styles.detailLabel}>{t('externalAgentConfig.device.label')}</Text>
            <div className={styles.detailContent}>
              {boundDevice ? (
                <Flexbox horizontal align="center" gap={6}>
                  <Text ellipsis style={{ fontSize: 14 }}>
                    {boundDevice.hostname}
                  </Text>
                  <Tag
                    color={boundDevice.online ? 'success' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {boundPresenceUnknown
                      ? t('devices.status.checking')
                      : boundDevice.online
                        ? t('externalAgentConfig.device.online')
                        : t('externalAgentConfig.device.offline')}
                  </Tag>
                </Flexbox>
              ) : (
                <Tag style={{ marginInlineEnd: 0 }}>
                  {boundPresenceUnknown
                    ? t('devices.status.checking')
                    : t('externalAgentConfig.device.none')}
                </Tag>
              )}
            </div>
          </div>
          <div className={styles.detailRow}>
            <Text className={styles.detailLabel}>
              {t('externalAgentConfig.availability.label')}
            </Text>
            <div className={styles.detailContent}>{renderAvailability()}</div>
          </div>
          <div className={styles.detailRow}>
            <div className={styles.detailLabel} />
            <div className={styles.detailContent}>
              <Button size="small" onClick={handleOpenChangeDevice}>
                {t('externalAgentConfig.changeDevice')}
              </Button>
            </div>
          </div>
        </div>
      </Flexbox>
    );
  },
);

ExternalAgentConfigCard.displayName = 'ExternalAgentConfigCard';

export default ExternalAgentConfigCard;

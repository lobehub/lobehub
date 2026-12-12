'use client';

import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  type ExternalAgentType,
} from '@lobechat/heterogeneous-agents';
import { registeredExternalAgentDescriptor } from '@lobechat/heterogeneous-agents/connectAgent';
import type { DeviceListItem } from '@lobechat/types';
import {
  ActionIcon,
  Button,
  createModal,
  cssVar,
  Flexbox,
  Input,
  Select,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { t as i18nT } from 'i18next';
import { RefreshCw } from 'lucide-react';
import { memo, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CommandLine from '@/components/CommandLine';
import {
  type ConnectableProvider,
  getConnectableProvider,
  toConnectableProvider,
} from '@/features/ConnectAgent/providers';
import { useAgentScan } from '@/features/ConnectAgent/useAgentScan';
import { useDeviceList } from '@/store/device';

import { pickableExternalAgentDevices } from './pickableDevices';

/** The external agent a person picked, ready for the driver switch. */
export interface ExternalAgentPick {
  deviceId: string;
  externalAgentId?: string;
  title: string;
  type: ExternalAgentType;
}

/** One pickable row: a built-in preset, or an agent registered on the device. */
interface ExternalAgentOption {
  available: boolean;
  externalAgentId?: string;
  key: string;
  provider: ConnectableProvider;
  reason?: string;
}

const optionKey = (type: string, externalAgentId?: string) =>
  type === CUSTOM_EXTERNAL_AGENT_TYPE ? `${type}:${externalAgentId}` : type;

const REGISTER_COMMAND = 'lh agent connect --exec "<command> {prompt}" -n <name> --register-only';

interface ExternalAgentPickerProps {
  current?: { deviceId?: string; externalAgentId?: string; type?: string };
  /** Whether a private workspace device may be picked, i.e. the agent is private. */
  isPrivateAgent?: boolean;
  /**
   * A workspace agent may only run on the workspace's devices: the shared ones, plus the
   * caller's own private ones when the agent itself is private (the sole runner).
   */
  isWorkspaceAgent: boolean;
  onConfirm: (pick: ExternalAgentPick) => Promise<void> | void;
  /** The tile that opened the picker, preselected when it is on the device. */
  preferredType?: string;
}

const OptionTile = memo<{
  description?: ReactNode;
  disabled: boolean;
  onChoose: () => void;
  provider: ConnectableProvider;
  selected: boolean;
}>(({ description, disabled, onChoose, provider, selected }) => (
  <Flexbox
    horizontal
    align={'center'}
    aria-checked={selected}
    aria-disabled={disabled}
    gap={10}
    role={'radio'}
    tabIndex={disabled ? -1 : 0}
    style={{
      background: selected ? cssVar.colorFillTertiary : 'transparent',
      border: `1px solid ${selected ? cssVar.colorText : cssVar.colorBorderSecondary}`,
      borderRadius: 10,
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.5 : 1,
      padding: '10px 12px',
    }}
    onClick={() => {
      if (!disabled) onChoose();
    }}
    onKeyDown={(event) => {
      if (event.key === 'Enter' && !disabled) onChoose();
    }}
  >
    <provider.brand.Avatar size={24} />
    <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
      <Text ellipsis style={{ fontWeight: selected ? 600 : 400 }}>
        {provider.title}
      </Text>
      {description && (
        <Text ellipsis fontSize={12} type={'secondary'}>
          {description}
        </Text>
      )}
    </Flexbox>
  </Flexbox>
));

OptionTile.displayName = 'ExternalAgentOptionTile';

/**
 * Pick the external agent an agent runs on: first the device it lives on, then one of the
 * external agents found there — OpenClaw, Hermes, or any agent its owner registered with
 * `lh agent connect --exec`. Only what the device reports can be picked, so the agent row never
 * names something the device cannot run.
 */
const ExternalAgentPickerContent = memo<ExternalAgentPickerProps>(
  ({ current, isPrivateAgent, isWorkspaceAgent, onConfirm, preferredType }) => {
    const { t } = useTranslation('setting');
    const { close, setCanDismissByClickOutside } = useModalContext();
    const { data: devices, isLoading: loadingDevices } = useDeviceList();

    const onlineDevices = useMemo(
      () => pickableExternalAgentDevices(devices, { isPrivateAgent, isWorkspaceAgent }),
      [devices, isPrivateAgent, isWorkspaceAgent],
    );

    const [deviceId, setDeviceId] = useState<string | undefined>(current?.deviceId);
    useEffect(() => {
      // Default to the device the agent is bound to, else the only one available.
      if (deviceId && onlineDevices.some((d) => d.deviceId === deviceId)) return;
      if (onlineDevices.length === 1) setDeviceId(onlineDevices[0]!.deviceId);
    }, [deviceId, onlineDevices]);

    const device: DeviceListItem | undefined = onlineDevices.find((d) => d.deviceId === deviceId);
    const { rescan, state } = useAgentScan(device ? { device, kind: 'device' } : null);
    const [showScanError, setShowScanError] = useState(false);

    const options = useMemo<ExternalAgentOption[]>(() => {
      if (state.status !== 'success') return [];
      const presets = EXTERNAL_AGENT_CONFIGS.flatMap(({ type }) => {
        const provider = getConnectableProvider(type);
        const status = state.agents?.[type];
        return provider
          ? [
              {
                available: !!status?.available,
                key: optionKey(type),
                provider,
                reason: status?.reason,
              },
            ]
          : [];
      });
      const registered = (state.externalAgents ?? []).map((listing) => ({
        available: listing.available,
        externalAgentId: listing.id,
        key: optionKey(CUSTOM_EXTERNAL_AGENT_TYPE, listing.id),
        provider: toConnectableProvider(registeredExternalAgentDescriptor(listing)),
        reason: listing.reason,
      }));
      return [...registered, ...presets];
    }, [state]);

    const [selectedKey, setSelectedKey] = useState<string>();
    const [openClawAgent, setOpenClawAgent] = useState(
      current?.type === 'openclaw' ? (current.externalAgentId ?? '') : '',
    );
    useEffect(() => {
      // Keep a pick that is still on the device; otherwise start from the current agent, then
      // the tile that opened the picker.
      if (selectedKey && options.some((o) => o.key === selectedKey && o.available)) return;
      const preferred = [
        current?.type && optionKey(current.type, current.externalAgentId),
        preferredType && preferredType !== CUSTOM_EXTERNAL_AGENT_TYPE && optionKey(preferredType),
      ].find((key) => key && options.some((o) => o.key === key && o.available));
      setSelectedKey(preferred || undefined);
    }, [current, options, preferredType, selectedKey]);

    const selected = options.find((o) => o.key === selectedKey);

    const [saving, setSaving] = useState(false);
    useEffect(() => setCanDismissByClickOutside(!saving), [saving, setCanDismissByClickOutside]);

    const confirm = async () => {
      if (!device || !selected) return;
      setSaving(true);
      try {
        await onConfirm({
          deviceId: device.deviceId,
          externalAgentId:
            selected.provider.type === 'openclaw'
              ? openClawAgent.trim() || undefined
              : selected.externalAgentId,
          title: selected.provider.title,
          type: selected.provider.type as ExternalAgentType,
        });
        close();
      } finally {
        setSaving(false);
      }
    };

    const describe = (option: ExternalAgentOption) => {
      if (!option.available) return t('settingAgent.driver.externalPicker.notAvailable');
      return option.externalAgentId
        ? t('settingAgent.driver.externalPicker.registered', { id: option.externalAgentId })
        : undefined;
    };

    return (
      <Flexbox gap={16} paddingBlock={'8px 0'}>
        <Flexbox gap={6}>
          <Text fontSize={12} type={'secondary'}>
            {t('settingAgent.driver.externalPicker.device')}
          </Text>
          <Flexbox horizontal align={'center'} gap={8}>
            <Select
              loading={loadingDevices}
              placeholder={t('settingAgent.driver.externalPicker.devicePlaceholder')}
              style={{ flex: 1, minWidth: 0 }}
              value={device?.deviceId}
              options={onlineDevices.map((d) => ({
                label: d.friendlyName || d.hostname || d.deviceId,
                value: d.deviceId,
              }))}
              onChange={(value: string) => {
                setDeviceId(value);
                setSelectedKey(undefined);
              }}
            />
            <ActionIcon
              aria-label={t('settingAgent.driver.externalPicker.rescan')}
              disabled={!device || state.status === 'scanning'}
              icon={RefreshCw}
              loading={state.status === 'scanning'}
              title={t('settingAgent.driver.externalPicker.rescan')}
              onClick={rescan}
            />
          </Flexbox>
        </Flexbox>

        {device && state.status === 'scanning' && (
          <Text type={'secondary'}>{t('settingAgent.driver.externalPicker.scanning')}</Text>
        )}
        {device && state.status === 'error' && (
          <Flexbox gap={4}>
            <Flexbox horizontal align={'center'} gap={8}>
              <Text type={'danger'}>{t('settingAgent.driver.externalPicker.scanFailed')}</Text>
              {state.error && (
                <Text
                  fontSize={12}
                  style={{ cursor: 'pointer' }}
                  type={'secondary'}
                  onClick={() => setShowScanError((shown) => !shown)}
                >
                  {t('settingAgent.driver.externalPicker.scanFailedDetails')}
                </Text>
              )}
            </Flexbox>
            {showScanError && state.error && (
              <Text code fontSize={12} type={'secondary'}>
                {state.error}
              </Text>
            )}
          </Flexbox>
        )}

        {options.length > 0 && (
          <Flexbox gap={8} role={'radiogroup'}>
            {options.map((option) => (
              <OptionTile
                description={describe(option)}
                disabled={!option.available}
                key={option.key}
                provider={option.provider}
                selected={option.key === selectedKey}
                onChoose={() => setSelectedKey(option.key)}
              />
            ))}
          </Flexbox>
        )}

        {selected?.provider.type === 'openclaw' && (
          <Flexbox gap={6}>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.driver.externalPicker.openclawAgent')}
            </Text>
            <Input
              placeholder={'main'}
              value={openClawAgent}
              onChange={(event) => setOpenClawAgent(event.target.value)}
            />
          </Flexbox>
        )}

        {device && state.status === 'success' && (
          <Flexbox gap={6}>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.driver.externalPicker.registerHint')}
            </Text>
            <CommandLine command={REGISTER_COMMAND} />
          </Flexbox>
        )}

        <Flexbox horizontal gap={8} justify={'flex-end'}>
          <Button disabled={saving} onClick={close}>
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={!device || !selected?.available}
            loading={saving}
            variant={'primary'}
            onClick={confirm}
          >
            {t('settingAgent.driver.externalPicker.confirm')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  },
);

ExternalAgentPickerContent.displayName = 'ExternalAgentPickerContent';

export const openExternalAgentPicker = (props: ExternalAgentPickerProps) =>
  createModal({
    content: <ExternalAgentPickerContent {...props} />,
    footer: null,
    maskClosable: true,
    title: i18nT('settingAgent.driver.externalPicker.title', { ns: 'setting' }),
    width: 480,
  });

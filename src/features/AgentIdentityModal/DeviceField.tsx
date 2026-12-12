'use client';

import { isDesktop } from '@lobechat/const';
import { Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LockIcon, ServerIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import type { BusinessCreateAgentCloudHost } from '@/business/client/hooks/useBusinessCreateAgentCloudHost';
import { ICON_SIZE } from '@/const/iconSize';
import { ExecutionTargetIcon } from '@/features/ExecutionTargetPicker';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import {
  type CreateAgentDevice,
  resolveCreateAgentDeviceOptions,
  stepCreateAgentDevice,
} from './createDevice';

const styles = stylex.create({
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space-sm'],
  },
  icon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorText,
    display: 'flex',
    flexShrink: 0,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  iconLocked: {
    color: cssVar.colorTextTertiary,
  },
  row: {
    alignItems: 'center',
    backgroundColor: {
      ':hover': cssVar.colorFillQuaternary,
      'default': 'transparent',
    },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    columnGap: densityTokens['--lobe-density-space-base'],
    cursor: 'pointer',
    display: 'flex',
    paddingBlock: densityTokens['--lobe-density-space-md'],
    paddingInline: densityTokens['--lobe-density-space-base'],
    textAlign: 'start',
    width: '100%',
  },
  rowOn: {
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': cssVar.colorFillTertiary,
    },
    borderColor: cssVar.colorPrimary,
  },
});

interface DeviceFieldProps {
  /** How this deployment offers the cloud host row; the form reads it once for the field. */
  cloudHost: BusinessCreateAgentCloudHost;
  onChange: (value: CreateAgentDevice) => void;
  value: CreateAgentDevice;
}

/**
 * Where the new agent runs, as a radio group of rows that each say what they
 * give. The cloud host row follows the deployment: chosen like any other row
 * where the account may have one; listed but locked, with the plan that
 * includes it, where it may not — the form is where every new agent passes,
 * so it is where the host is seen, and a click on the locked row opens the
 * way to get one; absent where the deployment has none.
 */
const DeviceField = ({ cloudHost, onChange, value }: DeviceFieldProps) => {
  const { t } = useTranslation('setting');
  const tokens = useDensityTokens();
  const options = resolveCreateAgentDeviceOptions(isDesktop, cloudHost.state);
  const locked = cloudHost.state === 'locked' ? 'cloudHost' : undefined;

  // Arrow keys move among the rows that can be chosen, as a native radio group does.
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = stepCreateAgentDevice(value, event.key, options, locked);
    if (!next) return;

    event.preventDefault();
    onChange(next);
    event.currentTarget.parentElement
      ?.querySelector<HTMLElement>(`[role="radio"][data-device="${next}"]`)
      ?.focus();
  };

  const renderRow = (option: CreateAgentDevice) => {
    const isLocked = option === locked;
    const on = option === value;

    return (
      <button
        aria-checked={on}
        aria-disabled={isLocked || undefined}
        data-device={option}
        key={option}
        role={'radio'}
        // The locked row is outside the arrow-key order, so it keeps its own tab stop.
        tabIndex={on || isLocked ? 0 : -1}
        type={'button'}
        {...stylex.props(styles.row, on && styles.rowOn)}
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (isLocked) cloudHost.onLocked?.();
          else onChange(option);
        }}
      >
        <span {...stylex.props(styles.icon, isLocked && styles.iconLocked)}>
          {option === 'cloudHost' ? (
            <Icon icon={ServerIcon} size={ICON_SIZE.md} />
          ) : (
            <ExecutionTargetIcon size={ICON_SIZE.md} target={option} />
          )}
        </span>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8}>
            <Text
              fontSize={tokens.fontSize}
              lineHeight={`${tokens.lineHeight}px`}
              type={isLocked ? 'secondary' : undefined}
              weight={500}
            >
              {t(`settingAgent.device.${option}.title`)}
            </Text>
            {isLocked && (
              <Tag size={'small'} style={{ flex: 'none' }}>
                <Flexbox horizontal align={'center'} gap={4}>
                  <Icon icon={LockIcon} />
                  {t('settingAgent.device.cloudHost.locked')}
                </Flexbox>
              </Tag>
            )}
            {option === 'sandbox' && (
              <Tag color={'green'} size={'small'} style={{ flex: 'none' }}>
                {t('settingAgent.device.sandbox.free')}
              </Tag>
            )}
          </Flexbox>
          <Text fontSize={12} type={'secondary'}>
            {t(`settingAgent.device.${option}.desc`)}
          </Text>
        </Flexbox>
      </button>
    );
  };

  return (
    <Flexbox gap={tokens.spaceXs}>
      <Text fontSize={tokens.fontSize} lineHeight={`${tokens.lineHeight}px`} type={'secondary'}>
        {t('settingAgent.device.label')}
      </Text>
      <div
        aria-label={t('settingAgent.device.label')}
        role={'radiogroup'}
        {...stylex.props(styles.group)}
      >
        {options.map((option) => renderRow(option))}
      </div>
    </Flexbox>
  );
};

export default DeviceField;

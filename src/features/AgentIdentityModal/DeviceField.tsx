'use client';

import { isDesktop } from '@lobechat/const';
import { Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ServerIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ExecutionTargetIcon } from '@/features/ExecutionTargetPicker';

import {
  type CreateAgentDevice,
  type CreateAgentDeviceOption,
  resolveCreateAgentDeviceOptions,
} from './createDevice';

const styles = stylex.create({
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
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
  iconSoon: {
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
    columnGap: 12,
    cursor: 'pointer',
    display: 'flex',
    paddingBlock: 10,
    paddingInline: 12,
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
  rowSoon: {
    backgroundColor: {
      ':hover': 'transparent',
      'default': 'transparent',
    },
    cursor: 'default',
  },
});

interface DeviceFieldProps {
  onChange: (value: CreateAgentDevice) => void;
  value: CreateAgentDevice;
}

/**
 * Where the new agent runs, as a radio group of rows that each say what they
 * give. The cloud host is listed before it can be chosen: the form is where
 * every new agent passes, so it is where the host is seen. Its row is disabled
 * with a "coming soon" tag rather than hidden.
 */
const DeviceField = ({ onChange, value }: DeviceFieldProps) => {
  const { t } = useTranslation('setting');
  const options = resolveCreateAgentDeviceOptions(isDesktop);
  const selectable = options.filter(
    (option): option is CreateAgentDevice => option !== 'cloudHost',
  );

  // Arrow keys move among the rows that can be chosen, as a native radio group does.
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0;
    if (!step) return;

    event.preventDefault();
    const index = selectable.indexOf(value);
    const next = selectable[(index + step + selectable.length) % selectable.length];
    onChange(next);
    event.currentTarget.parentElement
      ?.querySelector<HTMLElement>(`[role="radio"][data-device="${next}"]`)
      ?.focus();
  };

  const renderRow = (option: CreateAgentDeviceOption) => {
    const soon = option === 'cloudHost';
    const on = option === value;

    return (
      <button
        aria-checked={on}
        data-device={option}
        disabled={soon}
        key={option}
        role={'radio'}
        tabIndex={on ? 0 : -1}
        type={'button'}
        {...stylex.props(styles.row, on && styles.rowOn, soon && styles.rowSoon)}
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (!soon) onChange(option);
        }}
      >
        <span {...stylex.props(styles.icon, soon && styles.iconSoon)}>
          {soon ? (
            <Icon icon={ServerIcon} size={16} />
          ) : (
            <ExecutionTargetIcon size={16} target={option} />
          )}
        </span>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8}>
            <Text type={soon ? 'secondary' : undefined} weight={500}>
              {t(`settingAgent.device.${option}.title`)}
            </Text>
            {soon && (
              <Tag size={'small'} style={{ flex: 'none' }}>
                {t('settingAgent.device.cloudHost.soon')}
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
    <Flexbox gap={6}>
      <Text type={'secondary'}>{t('settingAgent.device.label')}</Text>
      <div
        aria-label={t('settingAgent.device.label')}
        role={'radiogroup'}
        {...stylex.props(styles.group)}
      >
        {options.map((option) => renderRow(option))}
      </div>
      <Text style={{ fontSize: 12 }} type={'secondary'}>
        {t('settingAgent.device.hint')}
      </Text>
    </Flexbox>
  );
};

export default DeviceField;

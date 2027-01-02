'use client';

import { ActionIcon, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LockIcon, RotateCcwIcon, SettingsIcon, WifiOffIcon } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { WorkingDirectoryMenu } from '@/features/ChatInput/ControlBar/WorkingDirectoryMenu';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';
import { densityTokens } from '@/styles/density.stylex';

import DeviceCliNotice from './DeviceCliNotice';
import { canPickDirectoryInRow, isTargetUnreachable } from './environmentTargets';
import EnvironmentTargetSelect from './EnvironmentTargetSelect';
import type { ExecutionScope, ScopedTarget } from './executionScope';
import { useAgentDefaultWorkingDirectory } from './useAgentDefaultWorkingDirectory';
import { useEnvironmentPick } from './useEnvironmentPick';
import { useTargetName } from './useTargetName';

const NARROW = '@container (max-width: 560px)';

const styles = stylex.create({
  body: { flex: '1', minWidth: 0 },
  controls: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 },
  directory: {
    flexGrow: { [NARROW]: 1, default: 0 },
    flexShrink: 0,
    width: { [NARROW]: 160, default: 220 },
  },
  label: { flexShrink: 0, width: { [NARROW]: '100%', default: 128 } },
  locked: { alignItems: 'center', display: 'flex', flex: '1', gap: 8, minHeight: 36, minWidth: 0 },
  row: {
    borderBlockStartColor: { ':not(:first-child)': cssVar.colorBorderSecondary, 'default': null },
    borderBlockStartStyle: { ':not(:first-child)': 'solid', 'default': null },
    borderBlockStartWidth: { ':not(:first-child)': 1, 'default': null },
    display: 'flex',
    flexDirection: { [NARROW]: 'column', default: 'row' },
    gap: { [NARROW]: 8, default: 16 },
    paddingBlock: 14,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
});

export interface EnvironmentRowProps {
  agentId: string;
  desc?: string;
  /** Set on "Only me": what the workspace default is, so following it names it. */
  followName?: string;
  isPending: boolean;
  isSelectable: boolean;
  label: string;
  /** The heterogeneous runtime; absent for a LobeHub agent. */
  providerType?: string;
  scope?: ExecutionScope;
  /** Absent while "Only me" follows the workspace default. */
  value?: ScopedTarget;
}

/** One "who → where" line: the run location, its default directory, and any problem there. */
const EnvironmentRow = ({
  agentId,
  desc,
  followName,
  isPending,
  isSelectable,
  label,
  providerType,
  scope,
  value,
}: EnvironmentRowProps) => {
  const { t } = useTranslation(['setting', 'device']);
  const selectId = useId();
  const navigate = useWorkspaceAwareNavigate();
  const targetName = useTargetName();
  const { data: devices } = useDeviceList();
  const pick = useEnvironmentPick(agentId, scope, value ?? 'follow');
  const directory = useAgentDefaultWorkingDirectory({
    agentId,
    deviceId: value?.deviceId,
    executionScope: scope,
    isPending,
    isSelectable,
    target: value?.target,
  });

  const device =
    value?.target === 'device'
      ? devices?.find((item) => item.deviceId === value.deviceId)
      : undefined;
  const directoryDevice = devices?.find((item) => item.deviceId === directory.targetDeviceId);
  const showsDirectory =
    directory.visible &&
    canPickDirectoryInRow({
      device: directoryDevice,
      scope,
      usesPersonalSlot: directory.usesPersonalSlot,
    });
  const locked = !isPending && !isSelectable;

  return (
    <div {...stylex.props(styles.row)}>
      <Flexbox gap={2} {...stylex.props(styles.label)}>
        <label htmlFor={selectId}>
          <Text weight={500}>{label}</Text>
        </label>
        {desc && (
          <Text fontSize={12} type={'secondary'}>
            {desc}
          </Text>
        )}
      </Flexbox>
      <Flexbox gap={8} {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.controls)}>
          {locked ? (
            <div {...stylex.props(styles.locked)}>
              <Icon color={cssVar.colorTextTertiary} icon={LockIcon} />
              <Text ellipsis>{value && targetName(value)}</Text>
            </div>
          ) : (
            <EnvironmentTargetSelect
              agentId={agentId}
              disabled={isPending}
              followName={followName}
              id={selectId}
              providerType={providerType}
              scope={scope}
              value={value}
              onPick={(next) => void pick(next)}
            />
          )}
          {showsDirectory && (
            <div {...stylex.props(styles.directory)}>
              <WorkingDirectoryMenu
                withEnvironment
                deviceDefaultCwd={directory.deviceDefaultCwd}
                disabled={directory.disabled}
                emptyLabel={t('settingAgent.envPage.workingDirectory.title')}
                isLocalDevice={directory.isLocalDevice}
                key={directory.targetDeviceId ?? 'local'}
                selectedDir={directory.selectedDir}
                targetDeviceId={directory.targetDeviceId}
                variant={'field'}
                onClear={directory.hasClearableSelection ? directory.clear : undefined}
                onPick={directory.commit}
              />
            </div>
          )}
          {device && (
            <ActionIcon
              aria-label={t('settingAgent.envPage.deviceDetail')}
              icon={SettingsIcon}
              title={t('settingAgent.envPage.deviceDetail')}
              onClick={() => navigate(`/settings/devices/${device.deviceId}`)}
            />
          )}
          {followName !== undefined && value && !locked && (
            <ActionIcon
              aria-label={t('settingAgent.envPage.resetToDefault')}
              disabled={isPending}
              icon={RotateCcwIcon}
              title={t('settingAgent.envPage.resetToDefault')}
              onClick={() => void pick('follow')}
            />
          )}
        </div>
        {device && isTargetUnreachable(device) ? (
          <Flexbox horizontal align={'center'} gap={6}>
            <Icon color={cssVar.colorWarning} icon={WifiOffIcon} />
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.envPage.deviceOffline', { device: targetName(value!) })}
            </Text>
          </Flexbox>
        ) : device && providerType ? (
          <DeviceCliNotice
            device={device}
            key={`${device.deviceId}:${providerType}`}
            providerType={providerType}
          />
        ) : null}
      </Flexbox>
    </div>
  );
};

export default EnvironmentRow;

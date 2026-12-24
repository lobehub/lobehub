'use client';

import type { DeviceExecutionTarget } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { WorkingDirectoryMenu } from '@/features/ChatInput/ControlBar/WorkingDirectoryMenu';
import { densityTokens } from '@/styles/density.stylex';

import type { ExecutionScope } from './executionScope';
import { useAgentDefaultWorkingDirectory } from './useAgentDefaultWorkingDirectory';

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  path: {
    color: cssVar.colorTextTertiary,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  pickerWrap: {
    flexShrink: 0,
    maxWidth: '100%',
    width: 'min(260px, 100%)',
  },
});

export interface AgentDefaultWorkingDirectoryCardProps {
  agentId: string;
  deviceId?: string;
  executionScope?: ExecutionScope;
  isPending: boolean;
  isSelectable: boolean;
  target?: DeviceExecutionTarget;
}

export const AgentDefaultWorkingDirectoryCard = ({
  agentId,
  deviceId,
  executionScope,
  isPending,
  isSelectable,
  target,
}: AgentDefaultWorkingDirectoryCardProps) => {
  const { t } = useTranslation(['setting', 'device']);
  const {
    clear,
    commit,
    deviceDefaultCwd,
    disabled,
    hasClearableSelection,
    isLocalDevice,
    selectedDir,
    targetDeviceId,
    visible,
  } = useAgentDefaultWorkingDirectory({
    agentId,
    deviceId,
    executionScope,
    isPending,
    isSelectable,
    target,
  });

  if (!visible) return null;

  return (
    <div {...stylex.props(styles.card)}>
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'} wrap={'wrap'}>
        <Flexbox flex={1} gap={4} style={{ minWidth: 200 }}>
          <Text fontSize={14} weight={600}>
            {t('settingAgent.envPage.workingDirectory.title')}
          </Text>
          <Text fontSize={12} type={'secondary'}>
            {t('settingAgent.envPage.workingDirectory.desc')}
          </Text>
          {selectedDir && (
            <span title={selectedDir} {...stylex.props(styles.path)}>
              {selectedDir}
            </span>
          )}
        </Flexbox>
        <div {...stylex.props(styles.pickerWrap)}>
          <WorkingDirectoryMenu
            withEnvironment
            deviceDefaultCwd={deviceDefaultCwd}
            disabled={disabled}
            emptyLabel={t('device:workingDirectory.selectFolder')}
            isLocalDevice={isLocalDevice}
            key={targetDeviceId ?? 'local'}
            selectedDir={selectedDir}
            targetDeviceId={targetDeviceId}
            variant="field"
            onClear={hasClearableSelection ? clear : undefined}
            onPick={commit}
          />
        </div>
      </Flexbox>
    </div>
  );
};

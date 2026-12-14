'use client';

import type { DeviceExecutionTarget } from '@lobechat/types';
import { Alert, Flexbox, Icon, Segmented, Switch, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, PlayIcon, UserIcon, UsersIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useClearExecutionTargetOverride } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { useAgentSelectionPolicies } from '@/features/ResourcePermission/useAgentSelectionPolicies';
import { useDeviceList } from '@/store/device';

import type { ExecutionScope, RunSource } from './executionScope';
import type { ExecutionScopeView, ScopedTarget } from './useExecutionScope';

const styles = stylex.create({
  followRow: {
    alignItems: 'center',
    backgroundColor: { ':hover': cssVar.colorFillTertiary, 'default': 'transparent' },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: 'pointer',
    display: 'flex',
    gap: 12,
    paddingBlock: 10,
    paddingInline: 12,
    textAlign: 'start',
    width: '100%',
  },
  followRowActive: {
    backgroundColor: { ':hover': cssVar.colorFillTertiary, 'default': cssVar.colorFillQuaternary },
    borderColor: cssVar.colorPrimary,
  },
  summary: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    gap: 8,
    paddingBlock: 10,
    paddingInline: 12,
  },
});

const SOURCE_COLOR: Record<RunSource, string> = {
  default: 'info',
  fixed: 'warning',
  self: 'success',
};

const useTargetName = () => {
  const { t } = useTranslation(['setting', 'chat']);
  const { data: devices } = useDeviceList();

  return ({ deviceId, target }: ScopedTarget) => {
    switch (target as DeviceExecutionTarget) {
      case 'device': {
        const device = devices?.find((d) => d.deviceId === deviceId);
        return device?.friendlyName || device?.hostname || deviceId || '';
      }
      case 'sandbox': {
        return t('settingAgent.envPage.modes.sandbox.title');
      }
      case 'local': {
        return t('chat:heteroAgent.executionTarget.local');
      }
      case 'auto': {
        return t('chat:heteroAgent.executionTarget.auto');
      }
      default: {
        return t('chat:heteroAgent.executionTarget.none');
      }
    }
  };
};

interface ExecutionScopeBarProps {
  agentId: string;
  effective: ScopedTarget;
  view: ExecutionScopeView;
}

const ExecutionScopeBar = memo<ExecutionScopeBarProps>(({ agentId, effective, view }) => {
  const { t } = useTranslation('setting');
  const targetName = useTargetName();
  const clearOverride = useClearExecutionTargetOverride(agentId);
  const {
    canEditPolicies,
    canFixExecutionTarget,
    executionTargetPolicy,
    setExecutionTargetPolicy,
  } = useAgentSelectionPolicies(agentId);

  if (!view.scoped || !view.scope) return null;

  const { canEditDefault, canEditSelf, hasOverride, runSource, scope } = view;
  const fixed = view.policy === 'fixed';
  const defaultName = targetName(view.workspaceDefault);
  const sourceLabel: Record<RunSource, string> = {
    default: t('settingAgent.envScope.source.default'),
    fixed: t('settingAgent.envScope.source.fixed'),
    self: t('settingAgent.envScope.source.self'),
  };

  const banner = (() => {
    if (scope === 'self')
      return {
        title: t('settingAgent.envScope.banner.self', { name: defaultName }),
        type: 'success',
      };
    if (fixed)
      return canEditDefault
        ? { title: t('settingAgent.envScope.banner.managerFixed'), type: 'warning' }
        : { title: t('settingAgent.envScope.banner.memberFixed'), type: 'warning' };
    if (!canEditDefault)
      return { title: t('settingAgent.envScope.banner.workspaceReadOnly'), type: 'info' };
    if (hasOverride)
      return {
        title: t('settingAgent.envScope.banner.workspaceOwnPick', { name: targetName(effective) }),
        type: 'info',
      };
    return { title: t('settingAgent.envScope.banner.workspace'), type: 'info' };
  })();

  return (
    <Flexbox gap={12}>
      <div {...stylex.props(styles.summary)}>
        <Icon color={cssVar.colorTextSecondary} icon={PlayIcon} size={ICON_SIZE.sm} />
        <Text type={'secondary'}>{t('settingAgent.envScope.runsOn')}</Text>
        <Text ellipsis weight={600}>
          {targetName(effective)}
        </Text>
        {runSource && (
          <Tag color={SOURCE_COLOR[runSource]} size={'small'} style={{ marginInlineStart: 'auto' }}>
            {sourceLabel[runSource]}
          </Tag>
        )}
      </div>

      <Segmented<ExecutionScope>
        value={scope}
        options={[
          {
            icon: <Icon icon={UsersIcon} />,
            label: t('settingAgent.envScope.tab.workspace'),
            value: 'workspace',
          },
          {
            disabled: !canEditSelf,
            icon: <Icon icon={UserIcon} />,
            label: t('settingAgent.envScope.tab.self'),
            value: 'self',
          },
        ]}
        onChange={(next) => view.setScope(next)}
      />

      <Alert showIcon title={banner.title} type={banner.type as 'info'} />

      {scope === 'self' && (
        <button
          aria-checked={!hasOverride}
          role={'radio'}
          type={'button'}
          {...stylex.props(styles.followRow, !hasOverride && styles.followRowActive)}
          onClick={() => {
            if (hasOverride) void clearOverride();
          }}
        >
          <Icon icon={UsersIcon} size={ICON_SIZE.sm} />
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text fontSize={14} weight={500}>
              {t('settingAgent.envScope.followDefault.title')}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.envScope.followDefault.desc', { name: defaultName })}
            </Text>
          </Flexbox>
          {!hasOverride && (
            <Icon icon={CheckIcon} size={ICON_SIZE.md} style={{ color: cssVar.colorPrimary }} />
          )}
        </button>
      )}

      {scope === 'workspace' && canEditPolicies && (
        <Flexbox horizontal align={'flex-start'} gap={12}>
          <Flexbox flex={1} gap={2}>
            <Text weight={500}>{t('settingAgent.envScope.memberPolicy.title')}</Text>
            <Text fontSize={12} type={'secondary'}>
              {t(
                executionTargetPolicy === 'fixed'
                  ? 'settingAgent.envScope.memberPolicy.off'
                  : 'settingAgent.envScope.memberPolicy.on',
              )}
            </Text>
          </Flexbox>
          <Switch
            aria-label={t('settingAgent.envScope.memberPolicy.title')}
            checked={executionTargetPolicy !== 'fixed'}
            disabled={executionTargetPolicy !== 'fixed' && !canFixExecutionTarget}
            size={'small'}
            onChange={(allowed) => setExecutionTargetPolicy(allowed ? 'member' : 'fixed')}
          />
        </Flexbox>
      )}
    </Flexbox>
  );
});

ExecutionScopeBar.displayName = 'ExecutionScopeBar';

export default ExecutionScopeBar;

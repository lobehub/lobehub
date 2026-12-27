'use client';

import { Flexbox, Icon, Segmented } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { RotateCcwIcon, UserIcon, UsersIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/executionScope';
import type { ExecutionScopeView } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope';

const styles = stylex.create({
  note: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: '11px',
    color: cssVar.colorTextTertiary,
  },
  resetButton: {
    cursor: 'pointer',
    display: 'flex',
    flexShrink: 0,
    gap: '4px',
    alignItems: 'center',
    padding: '0',
    borderStyle: 'none',
    fontSize: '11px',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorPrimary },
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    transition: 'color 0.2s',
  },
  root: {
    paddingBlockEnd: '4px',
    paddingInline: '8px',
  },
});

interface ExecutionScopeSwitchProps {
  onUseDefault: () => void;
  view: ExecutionScopeView;
}

const ExecutionScopeSwitch = memo<ExecutionScopeSwitchProps>(({ onUseDefault, view }) => {
  const { t } = useTranslation('chat');
  const { canEditSelf, hasOverride, policy, scope } = view;

  const note =
    policy === 'fixed'
      ? t('heteroAgent.executionTarget.scope.fixedNote')
      : scope === 'self'
        ? t('heteroAgent.executionTarget.onlyYou')
        : hasOverride
          ? t('heteroAgent.executionTarget.scope.ownPickNote')
          : t('heteroAgent.executionTarget.sharedNotice');

  return (
    <Flexbox gap={6} {...stylex.props(styles.root)}>
      <Segmented<ExecutionScope>
        block
        size={'small'}
        value={scope}
        options={[
          {
            icon: <Icon icon={UsersIcon} />,
            label: t('heteroAgent.executionTarget.scope.workspace'),
            value: 'workspace',
          },
          {
            disabled: !canEditSelf,
            icon: <Icon icon={UserIcon} />,
            label: t('heteroAgent.executionTarget.scope.self'),
            value: 'self',
          },
        ]}
        onChange={view.setScope}
      />
      <div {...stylex.props(styles.note)}>
        <span>{note}</span>
        {hasOverride ? (
          <button {...stylex.props(styles.resetButton)} type={'button'} onClick={onUseDefault}>
            <Icon icon={RotateCcwIcon} />
            <span>{t('heteroAgent.executionTarget.useWorkspaceDefault')}</span>
          </button>
        ) : null}
      </div>
    </Flexbox>
  );
});

ExecutionScopeSwitch.displayName = 'ExecutionScopeSwitch';

export default ExecutionScopeSwitch;

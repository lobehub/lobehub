'use client';

import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import { CheckIcon, ExternalLinkIcon, LaptopIcon, ServerCogIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';

import { useAgentDevicePool } from './useAgentDevicePool';

/** The Device pools tab of the Devices settings page. */
export const DEVICE_POOLS_TAB_PATH = '/settings/devices?tab=pools';

export const ManageDevicePoolsButton = memo(() => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  return (
    <Button
      icon={ExternalLinkIcon}
      size={'small'}
      type={'text'}
      onClick={() => navigate(DEVICE_POOLS_TAB_PATH)}
    >
      {t('devicePools.agent.manage')}
    </Button>
  );
});

ManageDevicePoolsButton.displayName = 'ManageDevicePoolsButton';

const styles = stylex.create({
  option: {
    cursor: 'pointer',
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    transition: 'border-color 0.2s, background-color 0.2s',
  },
  optionReadonly: {
    cursor: 'default',
    backgroundColor: { 'default': 'transparent', ':hover': 'transparent' },
  },
  optionSelected: {
    borderColor: cssVar.colorPrimaryBorder,
    backgroundColor: { 'default': cssVar.colorPrimaryBg, ':hover': cssVar.colorPrimaryBg },
  },
  radio: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: '50%',
    color: cssVar.colorTextLightSolid,
  },
  radioSelected: {
    borderColor: cssVar.colorPrimary,
    backgroundColor: cssVar.colorPrimary,
  },
  tile: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
  },
});

interface ScopeOptionProps {
  description: ReactNode;
  disabled: boolean;
  icon: LucideIcon;
  onSelect: () => void;
  selected: boolean;
  title: ReactNode;
}

const ScopeOption = memo<ScopeOptionProps>(
  ({ description, disabled, icon, onSelect, selected, title }) => (
    <div
      aria-checked={selected}
      aria-disabled={disabled}
      role={'radio'}
      tabIndex={disabled ? -1 : 0}
      {...stylex.props(
        styles.option,
        selected && styles.optionSelected,
        disabled && styles.optionReadonly,
      )}
      onClick={() => !disabled && !selected && onSelect()}
      onKeyDown={(e) => {
        if (disabled || selected || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onSelect();
      }}
    >
      <span {...stylex.props(styles.radio, selected && styles.radioSelected)}>
        {selected && <Icon icon={CheckIcon} size={12} />}
      </span>
      <span {...stylex.props(styles.tile)}>
        <Icon icon={icon} size={16} />
      </span>
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text ellipsis weight={500}>
          {title}
        </Text>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {description}
        </Text>
      </Flexbox>
    </div>
  ),
);

ScopeOption.displayName = 'ScopeOption';

/**
 * The devices a CLI agent may operate: every device it has access to, or only
 * the devices of one device pool. A pool is the whole scope — the agent cannot
 * reach any device outside it, for its own runs, share links and bot channels.
 * Everyone who can see the agent sees its scope; only those who manage it
 * change it.
 */
const AgentDevicePoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('setting');
  const { bind, bound, canManage, poolId, pools, saving } = useAgentDevicePool(agentId);
  const { data: devices } = useDeviceList();
  const onlineIds = new Set((devices ?? []).filter((d) => d.online).map((d) => d.deviceId));
  const disabled = !canManage || saving;

  const memberSummary = (pool: (typeof pools)[number]) => {
    const names = pool.members.map((m) => {
      const online = !!m.gatewayDeviceId && onlineIds.has(m.gatewayDeviceId);
      return `${online ? '●' : '○'} ${m.name ?? t('devicePools.unknownDevice')}`;
    });
    return names.length ? names.join('   ') : t('devicePools.emptyMembers.member');
  };

  return (
    <Flexbox gap={8} role={'radiogroup'}>
      <ScopeOption
        description={t('devicePools.agent.scopeHint.all')}
        disabled={disabled}
        icon={LaptopIcon}
        selected={!poolId}
        title={t('devicePools.agent.scope.all')}
        onSelect={() => void bind(null)}
      />
      {pools.map((pool) => (
        <ScopeOption
          description={memberSummary(pool)}
          disabled={disabled}
          icon={ServerCogIcon}
          key={pool.id}
          selected={poolId === pool.id}
          title={t('devicePools.agent.option', { count: pool.members.length, name: pool.name })}
          onSelect={() => void bind(pool.id)}
        />
      ))}
      {poolId && !bound && (
        <ScopeOption
          selected
          description={t('devicePools.agent.scopeHint.pool')}
          disabled={disabled}
          icon={ServerCogIcon}
          title={t('devicePools.agent.missing')}
          onSelect={() => {}}
        />
      )}
      <Text fontSize={12} type={'secondary'}>
        {poolId
          ? t('devicePools.agent.scopeHint.pool')
          : pools.length === 0
            ? t('devicePools.agent.noPools')
            : !canManage
              ? t('devicePools.agent.readonly')
              : null}
      </Text>
    </Flexbox>
  );
});

AgentDevicePoolBinding.displayName = 'AgentDevicePoolBinding';

export default AgentDevicePoolBinding;

'use client';

import type { AccountPoolAccountStatus } from '@lobechat/types';
import { ActionIcon, Flexbox, InputNumber, Switch, Tag, Text, toast, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { XIcon } from 'lucide-react';
import { type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentQuotaStore } from '@/store/agentQuota';

import { WindowMeter } from '../AccountRow';
import { formatTime } from '../QuotaCalendar';
import { poolMemberState } from './poolView';

/** Column widths shared by {@link PoolMemberRow} and {@link PoolMemberHeader}. */
export const POOL_COLUMN = {
  account: 160,
  actions: 28,
  device: 160,
  priority: 72,
  quota: 220,
  state: 110,
  toggle: 64,
} as const;

const dot = (online: boolean): CSSProperties => ({
  backgroundColor: online ? cssVar.colorSuccess : cssVar.colorTextQuaternary,
  borderRadius: '50%',
  flex: 'none',
  height: 8,
  width: 8,
});

export const PoolMemberHeader = ({ canManage }: { canManage: boolean }) => {
  const { t } = useTranslation('setting');
  const label = (text: string, style: CSSProperties) => (
    <Text ellipsis fontSize={12} style={style} type={'secondary'}>
      {text}
    </Text>
  );
  return (
    <Flexbox horizontal align={'center'} gap={16} paddingInline={12} style={{ paddingBlock: 4 }}>
      {label(t('subscriptionAccounts.columns.account'), { flex: 1, minWidth: POOL_COLUMN.account })}
      {label(t('subscriptionAccounts.pools.columns.state'), {
        flex: 'none',
        width: POOL_COLUMN.state,
      })}
      {label(t('subscriptionAccounts.pools.columns.device'), {
        flex: 1,
        minWidth: POOL_COLUMN.device,
      })}
      {label(t('subscriptionAccounts.columns.quota'), { flex: 'none', width: POOL_COLUMN.quota })}
      {label(t('subscriptionAccounts.pools.columns.priority'), {
        flex: 'none',
        width: POOL_COLUMN.priority,
      })}
      {label(t('subscriptionAccounts.pools.columns.active'), {
        flex: 'none',
        textAlign: 'center',
        width: POOL_COLUMN.toggle,
      })}
      {canManage && <span style={{ flex: 'none', width: POOL_COLUMN.actions }} />}
    </Flexbox>
  );
};

/** Where the scheduler puts an account for the next run: next, its place, or why it is skipped. */
export const PoolStateTag = ({ status }: { status?: AccountPoolAccountStatus }) => {
  const { t } = useTranslation('setting');
  const state = poolMemberState(status);
  if (state.kind === 'next')
    return (
      <Tag color={'success'} size={'small'}>
        {t('subscriptionAccounts.pools.state.next')}
      </Tag>
    );
  if (state.kind === 'queued')
    return (
      <Tag size={'small'}>
        {t('subscriptionAccounts.pools.state.queued', { position: state.position })}
      </Tag>
    );
  if (state.kind === 'skipped')
    return (
      <Tag color={state.reason === 'exhausted' ? 'error' : undefined} size={'small'}>
        {t(`subscriptionAccounts.pools.skip.${state.reason}`)}
      </Tag>
    );
  return <Text type={'secondary'}>—</Text>;
};

/** A device's online dot and name. */
export const PoolDeviceLabel = ({ name, online }: { name: string; online: boolean }) => (
  <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
    <span style={dot(online)} />
    <Text ellipsis fontSize={12} type={online ? undefined : 'secondary'}>
      {name}
    </Text>
  </Flexbox>
);

interface PoolMemberRowProps {
  accountId: string;
  canManage: boolean;
  /** Display name from the account list, used until the status read answers. */
  fallbackName: string;
  now: number;
  paused: boolean;
  poolId: string;
  priority: number;
  status?: AccountPoolAccountStatus;
}

/**
 * One account of a pool: where the scheduler would put it for the next run,
 * the devices it is signed in on, its two windows with their resets, and —
 * for an admin — its priority, pause switch and removal.
 */
const PoolMemberRow = ({
  accountId,
  canManage,
  fallbackName,
  now,
  paused,
  poolId,
  priority,
  status,
}: PoolMemberRowProps) => {
  const { t } = useTranslation('setting');
  const [setQuotaPoolMember, removeQuotaPoolMember] = useAgentQuotaStore((s) => [
    s.setQuotaPoolMember,
    s.removeQuotaPoolMember,
  ]);

  const update = async (value: { paused?: boolean; priority?: number }) => {
    try {
      await setQuotaPoolMember({ accountId, poolId, ...value });
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    }
  };

  const remove = async () => {
    try {
      await removeQuotaPoolMember(poolId, accountId);
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    }
  };

  const stateTag = <PoolStateTag status={status} />;

  const resetNote = (at: number | null | undefined) =>
    at ? t('subscriptionAccounts.pools.resets', { time: formatTime(at, now, t) }) : undefined;

  const devices = status?.devices ?? [];

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={16}
      paddingInline={12}
      style={{ borderRadius: cssVar.borderRadius, paddingBlock: 8 }}
    >
      <Text ellipsis style={{ flex: 1, minWidth: POOL_COLUMN.account }} weight={500}>
        {status?.name || fallbackName}
      </Text>
      <Flexbox style={{ flex: 'none', width: POOL_COLUMN.state }}>{stateTag}</Flexbox>
      <Flexbox gap={2} style={{ flex: 1, minWidth: POOL_COLUMN.device }}>
        {devices.length === 0 ? (
          <Text fontSize={12} type={'secondary'}>
            {status ? t('subscriptionAccounts.pools.noDevice') : '—'}
          </Text>
        ) : (
          devices.map((device) => (
            <PoolDeviceLabel key={device.deviceId} name={device.name} online={device.online} />
          ))
        )}
      </Flexbox>
      <Flexbox gap={2} style={{ flex: 'none', width: POOL_COLUMN.quota }}>
        <Tooltip title={resetNote(status?.sessionResetsAt)}>
          <div>
            <WindowMeter
              label={t('subscriptionAccounts.meter.session')}
              value={status?.sessionUtil}
            />
          </div>
        </Tooltip>
        <Tooltip title={resetNote(status?.weeklyResetsAt)}>
          <div>
            <WindowMeter
              label={t('subscriptionAccounts.meter.weekly')}
              value={status?.weeklyUtil}
            />
          </div>
        </Tooltip>
        {status?.sessionResetsAt && (
          <Text fontSize={11} type={'secondary'}>
            {resetNote(status.sessionResetsAt)}
          </Text>
        )}
      </Flexbox>
      <Flexbox style={{ flex: 'none', width: POOL_COLUMN.priority }}>
        {canManage ? (
          <InputNumber
            max={1000}
            min={0}
            precision={0}
            size={'small'}
            style={{ width: POOL_COLUMN.priority }}
            value={priority}
            variant={'filled'}
            onBlur={(e) => {
              const raw = (e.target as HTMLInputElement).value.trim();
              // A cleared field keeps the priority rather than saving 0.
              const next = Number(raw);
              if (raw && Number.isInteger(next) && next !== priority)
                void update({ priority: next });
            }}
          />
        ) : (
          <Text>{priority}</Text>
        )}
      </Flexbox>
      <Flexbox align={'center'} style={{ flex: 'none', width: POOL_COLUMN.toggle }}>
        <Switch
          checked={!paused}
          disabled={!canManage}
          size={'small'}
          onChange={(checked) => void update({ paused: !checked })}
        />
      </Flexbox>
      {canManage && (
        <ActionIcon
          icon={XIcon}
          size={'small'}
          style={{ flex: 'none' }}
          title={t('subscriptionAccounts.pools.removeAccount')}
          onClick={() => void remove()}
        />
      )}
    </Flexbox>
  );
};

export default PoolMemberRow;

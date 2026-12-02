'use client';

import type { DevicePoolDeviceStatus } from '@lobechat/types';
import { ActionIcon, Flexbox, Switch, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { XIcon } from 'lucide-react';
import { type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useDevicePoolStore } from '@/store/devicePool';

import { devicePoolMemberState } from './poolView';

/** Column widths shared by {@link PoolMemberRow} and {@link PoolMemberHeader}. */
const COLUMN = {
  actions: 28,
  device: 200,
  handle: 24,
  running: 96,
  state: 120,
  toggle: 64,
} as const;

const dot = (online: boolean): CSSProperties => ({
  backgroundColor: online ? cssVar.colorSuccess : cssVar.colorTextQuaternary,
  borderRadius: '50%',
  boxShadow: online ? `0 0 0 3px ${cssVar.colorSuccessBg}` : undefined,
  flex: 'none',
  height: 8,
  width: 8,
});

export const PoolMemberHeader = ({ canManage }: { canManage: boolean }) => {
  const { t } = useTranslation('setting');
  const label = (text: string, style: CSSProperties) => (
    <Text ellipsis fontSize={11} style={{ letterSpacing: 0.3, ...style }} type={'secondary'}>
      {text}
    </Text>
  );
  return (
    <Flexbox horizontal align={'center'} gap={16} paddingInline={12} style={{ paddingBlock: 6 }}>
      {canManage && <span style={{ flex: 'none', width: COLUMN.handle }} />}
      {label(t('devicePools.columns.device'), { flex: 1, minWidth: COLUMN.device })}
      {label(t('devicePools.columns.state'), { flex: 'none', width: COLUMN.state })}
      {label(t('devicePools.columns.running'), { flex: 'none', width: COLUMN.running })}
      {label(t('devicePools.columns.active'), {
        flex: 'none',
        textAlign: 'center',
        width: COLUMN.toggle,
      })}
      {canManage && <span style={{ flex: 'none', width: COLUMN.actions }} />}
    </Flexbox>
  );
};

/** Where the scheduler puts a device for the next run: next, its place, or why it is skipped. */
const StateTag = ({ status }: { status?: DevicePoolDeviceStatus }) => {
  const { t } = useTranslation('setting');
  const state = devicePoolMemberState(status);
  if (state.kind === 'next')
    return (
      <Tag color={'success'} size={'small'}>
        {t('devicePools.state.next')}
      </Tag>
    );
  if (state.kind === 'queued')
    return <Tag size={'small'}>{t('devicePools.state.queued', { position: state.position })}</Tag>;
  if (state.kind === 'skipped')
    return <Tag size={'small'}>{t(`devicePools.skip.${state.reason}`)}</Tag>;
  return <Text type={'secondary'}>—</Text>;
};

interface PoolMemberRowProps {
  /** `false`: the pool can no longer use the device (e.g. made private); only removal is left. */
  available: boolean;
  canManage: boolean;
  /** Gateway device id; `null` for a device the caller can no longer see. */
  deviceId: string | null;
  /** The drag handle that moves the device in the priority order, for an admin. */
  handle?: ReactNode;
  /** The member row id, which removal names. */
  memberId: string;
  name: string;
  paused: boolean;
  poolId: string;
  status?: DevicePoolDeviceStatus;
}

/**
 * One device of a pool: its presence, where the scheduler would put it for the
 * next run and how many runs it has in progress — and, for an admin, a drag
 * handle for its priority, its pause switch and removal.
 */
const PoolMemberRow = ({
  available,
  canManage,
  deviceId,
  handle,
  memberId,
  name,
  paused,
  poolId,
  status,
}: PoolMemberRowProps) => {
  const { t } = useTranslation('setting');
  const [setDevicePoolMember, removeDevicePoolMember] = useDevicePoolStore((s) => [
    s.setDevicePoolMember,
    s.removeDevicePoolMember,
  ]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch {
      toast.error(t('devicePools.saveFailed'));
    }
  };

  const online = !!status?.online;

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={16}
      paddingInline={12}
      style={{
        borderRadius: cssVar.borderRadius,
        flex: 1,
        minWidth: 0,
        opacity: available ? 1 : 0.5,
        paddingBlock: 8,
      }}
    >
      {canManage && (
        <Flexbox align={'center'} style={{ flex: 'none', width: COLUMN.handle }}>
          {handle}
        </Flexbox>
      )}
      <Flexbox horizontal align={'center'} gap={8} style={{ flex: 1, minWidth: COLUMN.device }}>
        <span style={dot(online)} />
        <Text ellipsis type={online ? undefined : 'secondary'} weight={500}>
          {status?.name || name}
        </Text>
      </Flexbox>
      <Flexbox style={{ flex: 'none', width: COLUMN.state }}>
        {available ? (
          <StateTag status={status} />
        ) : (
          <Tag size={'small'}>{t('devicePools.state.unavailable')}</Tag>
        )}
      </Flexbox>
      <Text
        fontSize={13}
        style={{ flex: 'none', fontVariantNumeric: 'tabular-nums', width: COLUMN.running }}
        type={'secondary'}
      >
        {status ? t('devicePools.running', { count: status.runningCount }) : '—'}
      </Text>
      <Flexbox align={'center'} style={{ flex: 'none', width: COLUMN.toggle }}>
        <Switch
          checked={!paused}
          disabled={!canManage || !available || !deviceId}
          size={'small'}
          onChange={(checked) =>
            deviceId && void run(() => setDevicePoolMember({ deviceId, paused: !checked, poolId }))
          }
        />
      </Flexbox>
      {canManage && (
        <ActionIcon
          icon={XIcon}
          size={'small'}
          style={{ flex: 'none' }}
          title={t('devicePools.removeDevice')}
          onClick={() => void run(() => removeDevicePoolMember(poolId, memberId))}
        />
      )}
    </Flexbox>
  );
};

export default PoolMemberRow;

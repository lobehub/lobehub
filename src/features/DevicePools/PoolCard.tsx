'use client';

import type { DevicePoolListItem } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import {
  ActionIcon,
  confirmModal,
  DropdownMenu,
  Flexbox,
  Select,
  SortableList,
  Tag,
  Text,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { GripVerticalIcon, MoreHorizontalIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';
import { devicePoolSelectors, useDevicePoolStore } from '@/store/devicePool';

import { openDevicePoolFormModal } from './PoolFormModal';
import PoolMemberRow, { PoolMemberHeader } from './PoolMemberRow';
import {
  addablePoolDevices,
  deviceDisplayName,
  nextPoolPriority,
  poolPriorityOrder,
  reorderDeviceIds,
} from './poolView';

/** The scheduling view moves with every run and device connection. */
const STATUS_REFRESH_MS = 30_000;

/** The agents running on a pool, each opening its settings; private ones of others are counted. */
const BoundAgents = ({ pool }: { pool: DevicePoolListItem }) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const { agents, hiddenCount } = pool.bindings;

  return (
    <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
      <Text fontSize={12} type={'secondary'}>
        {t('devicePools.agents.title', { count: agents.length + hiddenCount })}
      </Text>
      {agents.length + hiddenCount === 0 ? (
        <Text fontSize={12} type={'secondary'}>
          {t('devicePools.agents.none')}
        </Text>
      ) : (
        <>
          {agents.map((agent) => {
            const name = agentDisplayName(agent) || t('devicePools.agents.untitled');
            return (
              <Tag
                key={agent.id}
                size={'small'}
                style={{ cursor: 'pointer' }}
                icon={
                  <AgentAvatar
                    agentId={agent.id}
                    avatar={agent.avatar}
                    background={agent.backgroundColor ?? undefined}
                    name={name}
                    size={16}
                  />
                }
                onClick={() => navigate(`/agent/${agent.id}/environment`)}
              >
                {name}
              </Tag>
            );
          })}
          {hiddenCount > 0 && (
            <Tooltip title={t('devicePools.agents.hiddenTip')}>
              <Tag size={'small'}>{t('devicePools.agents.hidden', { count: hiddenCount })}</Tag>
            </Tooltip>
          )}
        </>
      )}
    </Flexbox>
  );
};

interface PoolCardProps {
  canManage: boolean;
  pool: DevicePoolListItem;
}

const PoolCard = ({ canManage, pool }: PoolCardProps) => {
  const { t } = useTranslation('setting');
  const [
    useFetchDevicePoolStatus,
    setDevicePoolMember,
    reorderDevicePoolMembers,
    deleteDevicePool,
  ] = useDevicePoolStore((s) => [
    s.useFetchDevicePoolStatus,
    s.setDevicePoolMember,
    s.reorderDevicePoolMembers,
    s.deleteDevicePool,
  ]);
  useFetchDevicePoolStatus(pool.id, { refreshInterval: STATUS_REFRESH_MS });
  const status = useDevicePoolStore(devicePoolSelectors.poolStatus(pool.id));
  const { data: devices } = useDeviceList();
  const statusById = new Map(status?.devices.map((d) => [d.deviceId, d]));
  const memberById = new Map(pool.members.map((m) => [m.id, m]));
  const order = poolPriorityOrder(pool);
  const addable = canManage ? addablePoolDevices(devices ?? [], pool) : [];

  const nextDevice = status?.next ? statusById.get(status.next) : undefined;
  const summary = !status
    ? undefined
    : nextDevice
      ? t('devicePools.next', { device: nextDevice.name })
      : t('devicePools.noneAvailable');

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch {
      toast.error(t('devicePools.saveFailed'));
    }
  };

  const renderRow = (memberId: string, handle?: ReactNode) => {
    const member = memberById.get(memberId);
    if (!member) return null;
    return (
      <PoolMemberRow
        available={member.available}
        canManage={canManage}
        deviceId={member.gatewayDeviceId}
        handle={handle}
        memberId={member.id}
        name={member.name ?? t('devicePools.unknownDevice')}
        paused={member.paused}
        poolId={pool.id}
        status={member.gatewayDeviceId ? statusById.get(member.gatewayDeviceId) : undefined}
      />
    );
  };

  const boundCount = pool.bindings.agents.length + pool.bindings.hiddenCount;
  const remove = () =>
    confirmModal({
      content: boundCount
        ? t('devicePools.deleteConfirm.descBound', { count: boundCount })
        : t('devicePools.deleteConfirm.desc'),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: () => run(() => deleteDevicePool(pool.id)),
      title: t('devicePools.deleteConfirm.title', { name: pool.name }),
    });

  return (
    <Flexbox
      gap={8}
      padding={12}
      style={{
        border: `1px solid ${cssVar.colorBorderSecondary}`,
        borderRadius: cssVar.borderRadiusLG,
      }}
    >
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          <Text weight={600}>{pool.name}</Text>
          {pool.description && (
            <Text fontSize={12} type={'secondary'}>
              {pool.description}
            </Text>
          )}
          {summary && (
            <Text fontSize={12} type={nextDevice ? undefined : 'warning'}>
              {summary}
            </Text>
          )}
        </Flexbox>
        {canManage && (
          <Flexbox horizontal align={'center'} gap={8}>
            <Select
              disabled={addable.length === 0}
              placeholder={addable.length ? t('devicePools.addDevice') : t('devicePools.noAddable')}
              style={{ minWidth: 200 }}
              value={null}
              variant={'filled'}
              options={addable.map((device) => ({
                label: deviceDisplayName(device),
                value: device.deviceId,
              }))}
              onChange={(value) =>
                value &&
                void run(() =>
                  setDevicePoolMember({
                    deviceId: value as string,
                    poolId: pool.id,
                    priority: nextPoolPriority(pool),
                  }),
                )
              }
            />
            <DropdownMenu
              items={[
                {
                  icon: PencilIcon,
                  key: 'edit',
                  label: t('devicePools.edit'),
                  onClick: () => openDevicePoolFormModal(pool),
                },
                {
                  danger: true,
                  icon: Trash2Icon,
                  key: 'delete',
                  label: t('delete', { ns: 'common' }),
                  onClick: remove,
                },
              ]}
            >
              <ActionIcon icon={MoreHorizontalIcon} size={'small'} />
            </DropdownMenu>
          </Flexbox>
        )}
      </Flexbox>
      <BoundAgents pool={pool} />
      {pool.members.length === 0 ? (
        <Text fontSize={12} style={{ paddingBlock: 12 }} type={'secondary'}>
          {canManage ? t('devicePools.emptyMembers.admin') : t('devicePools.emptyMembers.member')}
        </Text>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <Flexbox gap={2} style={{ minWidth: 640 }}>
            <PoolMemberHeader canManage={canManage} />
            {canManage ? (
              <SortableList
                gap={2}
                items={order.map((id) => ({ id }))}
                renderItem={({ id }: { id: string }) => (
                  <SortableList.Item id={id} style={{ padding: 0 }}>
                    {renderRow(id, <SortableList.DragHandle title={t('devicePools.dragHint')} />)}
                  </SortableList.Item>
                )}
                // The lifted row floats over the others, so it gets a surface of its own.
                renderOverlay={({ id }: { id: string }) => (
                  <Flexbox
                    style={{
                      background: cssVar.colorBgElevated,
                      borderRadius: cssVar.borderRadius,
                      boxShadow: cssVar.boxShadowSecondary,
                      cursor: 'grabbing',
                    }}
                  >
                    {renderRow(id, <ActionIcon icon={GripVerticalIcon} size={'small'} />)}
                  </Flexbox>
                )}
                onChange={(items: { id: string }[]) =>
                  void run(() =>
                    reorderDevicePoolMembers(
                      pool.id,
                      reorderDeviceIds(
                        pool,
                        items.map((item) => item.id),
                      ),
                    ),
                  )
                }
              />
            ) : (
              order.map((id) => <Fragment key={id}>{renderRow(id)}</Fragment>)
            )}
          </Flexbox>
        </div>
      )}
    </Flexbox>
  );
};

export default PoolCard;

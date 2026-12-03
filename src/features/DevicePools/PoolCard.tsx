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
import {
  GripVerticalIcon,
  MoreHorizontalIcon,
  PencilIcon,
  ServerIcon,
  Trash2Icon,
} from 'lucide-react';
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

/** The agents running on a pool, each opening its settings; private ones of others are counted. */
const BoundAgents = ({ pool }: { pool: DevicePoolListItem }) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const { agents, hiddenCount } = pool.bindings;

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={8}
      paddingBlock={10}
      paddingInline={16}
      wrap={'wrap'}
      style={{
        background: cssVar.colorFillQuaternary,
        borderTop: `1px solid ${cssVar.colorBorderSecondary}`,
      }}
    >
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
  const [setDevicePoolMember, reorderDevicePoolMembers, deleteDevicePool] = useDevicePoolStore(
    (s) => [s.setDevicePoolMember, s.reorderDevicePoolMembers, s.deleteDevicePool],
  );
  // The pool list polls every pool's status in one request (see `DevicePools`).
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
      style={{
        background: cssVar.colorBgContainer,
        border: `1px solid ${cssVar.colorBorderSecondary}`,
        borderRadius: cssVar.borderRadiusLG,
        overflow: 'hidden',
      }}
    >
      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        justify={'space-between'}
        padding={16}
        wrap={'wrap'}
      >
        <Flexbox horizontal align={'center'} gap={12} style={{ flex: 1, minWidth: 0 }}>
          <Flexbox
            align={'center'}
            justify={'center'}
            style={{
              background: cssVar.colorFillTertiary,
              borderRadius: cssVar.borderRadius,
              color: cssVar.colorTextSecondary,
              flex: 'none',
              height: 36,
              width: 36,
            }}
          >
            <ServerIcon size={18} />
          </Flexbox>
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
              <Text ellipsis fontSize={15} weight={600}>
                {pool.name}
              </Text>
              {summary && (
                <Flexbox horizontal align={'center'} gap={6}>
                  <span
                    style={{
                      background: nextDevice ? cssVar.colorSuccess : cssVar.colorWarning,
                      borderRadius: '50%',
                      flex: 'none',
                      height: 6,
                      width: 6,
                    }}
                  />
                  <Text fontSize={12} type={nextDevice ? 'secondary' : 'warning'}>
                    {summary}
                  </Text>
                </Flexbox>
              )}
            </Flexbox>
            {pool.description && (
              <Text ellipsis fontSize={12} type={'secondary'}>
                {pool.description}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        {canManage && (
          <Flexbox horizontal align={'center'} gap={8}>
            <Select
              disabled={addable.length === 0}
              placeholder={addable.length ? t('devicePools.addDevice') : t('devicePools.noAddable')}
              style={{ minWidth: 180 }}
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
              <ActionIcon
                icon={MoreHorizontalIcon}
                size={'small'}
                title={t('more', { ns: 'common' })}
              />
            </DropdownMenu>
          </Flexbox>
        )}
      </Flexbox>
      {pool.members.length === 0 ? (
        <Text
          fontSize={12}
          type={'secondary'}
          style={{
            borderTop: `1px solid ${cssVar.colorBorderSecondary}`,
            padding: 16,
          }}
        >
          {canManage ? t('devicePools.emptyMembers.admin') : t('devicePools.emptyMembers.member')}
        </Text>
      ) : (
        <div style={{ borderTop: `1px solid ${cssVar.colorBorderSecondary}`, overflowX: 'auto' }}>
          <Flexbox gap={2} paddingBlock={8} paddingInline={8} style={{ minWidth: 640 }}>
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
                    {renderRow(
                      id,
                      <ActionIcon
                        icon={GripVerticalIcon}
                        size={'small'}
                        title={t('devicePools.dragHint')}
                      />,
                    )}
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
      <BoundAgents pool={pool} />
    </Flexbox>
  );
};

export default PoolCard;

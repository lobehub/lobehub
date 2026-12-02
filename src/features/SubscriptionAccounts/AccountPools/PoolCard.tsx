'use client';

import { agentDisplayName } from '@lobechat/types';
import {
  ActionIcon,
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
import { confirmModal } from '@/components/ConfirmModal';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import {
  agentQuotaSelectors,
  type QuotaAccount,
  type QuotaPool,
  useAgentQuotaStore,
} from '@/store/agentQuota';

import { accountDisplayName, PROVIDER_NAME } from '../AccountRow';
import { isSubscriptionProvider } from '../accountView';
import { formatTime } from '../QuotaCalendar';
import { openPoolFormModal } from './PoolFormModal';
import PoolMemberRow, { PoolMemberHeader } from './PoolMemberRow';
import { addablePoolAccounts, nextPoolPriority, poolPriorityOrder } from './poolView';

/** The scheduling view moves with every run and device connection. */
const STATUS_REFRESH_MS = 30_000;

interface PoolCardProps {
  accounts: QuotaAccount[];
  canManage: boolean;
  now: number;
  pool: QuotaPool;
  /** Priority is set by drag and drop in this scope (feature flag); otherwise by a number. */
  reorderable: boolean;
}

/** The agents running on a pool, each opening its settings; private ones of others are counted. */
const BoundAgents = ({ pool }: { pool: QuotaPool }) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  // A list hydrated from storage before the bindings shipped says nothing yet.
  if (!pool.bindings) return null;
  const { agents, hiddenCount } = pool.bindings;

  return (
    <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
      <Text fontSize={12} type={'secondary'}>
        {t('subscriptionAccounts.pools.agents.title', { count: agents.length + hiddenCount })}
      </Text>
      {agents.length + hiddenCount === 0 ? (
        <Text fontSize={12} type={'secondary'}>
          {t('subscriptionAccounts.pools.agents.none')}
        </Text>
      ) : (
        <>
          {agents.map((agent) => {
            const name = agentDisplayName(agent) || t('subscriptionAccounts.pools.agents.untitled');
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
            <Tooltip title={t('subscriptionAccounts.pools.agents.hiddenTip')}>
              <Tag size={'small'}>
                {t('subscriptionAccounts.pools.agents.hidden', { count: hiddenCount })}
              </Tag>
            </Tooltip>
          )}
        </>
      )}
    </Flexbox>
  );
};

const PoolCard = ({ accounts, canManage, now, pool, reorderable }: PoolCardProps) => {
  const { t } = useTranslation('setting');
  const [useFetchQuotaPoolStatus, setQuotaPoolMember, reorderQuotaPoolMembers, deleteQuotaPool] =
    useAgentQuotaStore((s) => [
      s.useFetchQuotaPoolStatus,
      s.setQuotaPoolMember,
      s.reorderQuotaPoolMembers,
      s.deleteQuotaPool,
    ]);
  useFetchQuotaPoolStatus(pool.id, { refreshInterval: STATUS_REFRESH_MS });
  const status = useAgentQuotaStore(agentQuotaSelectors.poolStatus(pool.id));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const statusById = new Map(status?.accounts.map((a) => [a.accountId, a]));
  // With drag and drop, rows follow the priority order an admin drags (each
  // row's tag still says where the scheduler puts it). Without it, rows follow
  // the scheduler once the status answers, and pool priority until then.
  const order = reorderable
    ? poolPriorityOrder(pool)
    : status
      ? [
          ...status.accounts.map((a) => a.accountId),
          ...pool.members.map((m) => m.accountId).filter((id) => !statusById.has(id)),
        ]
      : pool.members.map((m) => m.accountId);
  const memberById = new Map(pool.members.map((m) => [m.accountId, m]));
  const addable = canManage ? addablePoolAccounts(accounts, pool) : [];

  const nextAccount = status?.next && statusById.get(status.next.accountId);
  const nextDevice = nextAccount?.devices.find((d) => d.deviceId === status?.next?.deviceId);
  const summary = !status
    ? undefined
    : nextAccount
      ? t('subscriptionAccounts.pools.next', {
          account: nextAccount.name ?? '',
          device: nextDevice?.name ?? '',
        })
      : status.resetsAt
        ? t('subscriptionAccounts.pools.noneAvailableUntil', {
            time: formatTime(status.resetsAt, now, t),
          })
        : t('subscriptionAccounts.pools.noneAvailable');

  const reorder = async (accountIds: string[]) => {
    try {
      await reorderQuotaPoolMembers(pool.id, accountIds);
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    }
  };

  const renderRow = (accountId: string, handle?: ReactNode) => {
    const member = memberById.get(accountId);
    if (!member) return null;
    const account = accountById.get(accountId);
    return (
      <PoolMemberRow
        accountId={accountId}
        canManage={canManage}
        fallbackName={account ? accountDisplayName(account) : accountId}
        handle={handle}
        now={now}
        paused={member.paused}
        poolId={pool.id}
        priority={reorderable ? undefined : member.priority}
        status={statusById.get(accountId)}
      />
    );
  };

  const add = async (accountId: string) => {
    try {
      await setQuotaPoolMember({ accountId, poolId: pool.id, priority: nextPoolPriority(pool) });
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    }
  };

  const boundCount = pool.bindings ? pool.bindings.agents.length + pool.bindings.hiddenCount : 0;
  const providerName = isSubscriptionProvider(pool.provider)
    ? PROVIDER_NAME[pool.provider]
    : pool.provider;

  const remove = () =>
    confirmModal({
      content: boundCount
        ? t('subscriptionAccounts.pools.deleteConfirm.descBound', { count: boundCount })
        : t('subscriptionAccounts.pools.deleteConfirm.desc'),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: async () => {
        try {
          await deleteQuotaPool(pool.id);
        } catch {
          toast.error(t('subscriptionAccounts.pools.saveFailed'));
        }
      },
      title: t('subscriptionAccounts.pools.deleteConfirm.title', { name: pool.name }),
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
          <Flexbox horizontal align={'center'} gap={8}>
            <Text weight={600}>{pool.name}</Text>
            {/* A pool holds one type of account, and only agents of that type bind to it. */}
            <Tooltip
              title={t('subscriptionAccounts.pools.providerTip', { provider: providerName })}
            >
              <Tag size={'small'}>{providerName}</Tag>
            </Tooltip>
          </Flexbox>
          {pool.description && (
            <Text fontSize={12} type={'secondary'}>
              {pool.description}
            </Text>
          )}
          {summary && (
            <Text fontSize={12} type={nextAccount ? undefined : 'warning'}>
              {summary}
            </Text>
          )}
        </Flexbox>
        {canManage && (
          <Flexbox horizontal align={'center'} gap={8}>
            <Select
              disabled={addable.length === 0}
              style={{ minWidth: 200 }}
              value={null}
              variant={'filled'}
              options={addable.map((account) => ({
                label: accountDisplayName(account),
                value: account.id,
              }))}
              placeholder={
                addable.length
                  ? t('subscriptionAccounts.pools.addAccountOf', { provider: providerName })
                  : t('subscriptionAccounts.pools.noAddable', { provider: providerName })
              }
              onChange={(value) => value && void add(value as string)}
            />
            <DropdownMenu
              items={[
                {
                  icon: PencilIcon,
                  key: 'edit',
                  label: t('subscriptionAccounts.pools.edit'),
                  onClick: () => openPoolFormModal(pool),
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
          {canManage
            ? t('subscriptionAccounts.pools.emptyMembers.admin')
            : t('subscriptionAccounts.pools.emptyMembers.member')}
        </Text>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <Flexbox gap={2} style={{ minWidth: 860 }}>
            <PoolMemberHeader canManage={canManage} reorderable={reorderable} />
            {canManage && reorderable ? (
              <SortableList
                gap={2}
                items={order.map((id) => ({ id }))}
                renderItem={({ id }: { id: string }) => (
                  <SortableList.Item id={id} style={{ padding: 0 }}>
                    {renderRow(
                      id,
                      <SortableList.DragHandle title={t('subscriptionAccounts.pools.dragHint')} />,
                    )}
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
                onChange={(items: { id: string }[]) => void reorder(items.map((item) => item.id))}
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

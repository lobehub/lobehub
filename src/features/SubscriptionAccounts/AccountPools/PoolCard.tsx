'use client';

import { ActionIcon, confirmModal, DropdownMenu, Flexbox, Select, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { MoreHorizontalIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  agentQuotaSelectors,
  type QuotaAccount,
  type QuotaPool,
  useAgentQuotaStore,
} from '@/store/agentQuota';

import { accountDisplayName } from '../AccountRow';
import { formatTime } from '../QuotaCalendar';
import { openPoolFormModal } from './PoolFormModal';
import PoolMemberRow, { PoolMemberHeader } from './PoolMemberRow';
import { addablePoolAccounts, nextPoolPriority } from './poolView';

/** The scheduling view moves with every run and device connection. */
const STATUS_REFRESH_MS = 30_000;

interface PoolCardProps {
  accounts: QuotaAccount[];
  canManage: boolean;
  now: number;
  pool: QuotaPool;
}

const PoolCard = ({ accounts, canManage, now, pool }: PoolCardProps) => {
  const { t } = useTranslation('setting');
  const [useFetchQuotaPoolStatus, setQuotaPoolMember, deleteQuotaPool] = useAgentQuotaStore((s) => [
    s.useFetchQuotaPoolStatus,
    s.setQuotaPoolMember,
    s.deleteQuotaPool,
  ]);
  useFetchQuotaPoolStatus(pool.id, { refreshInterval: STATUS_REFRESH_MS });
  const status = useAgentQuotaStore(agentQuotaSelectors.poolStatus(pool.id));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const statusById = new Map(status?.accounts.map((a) => [a.accountId, a]));
  // Scheduler order once the status answers; pool priority until then.
  const order = status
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

  const add = async (accountId: string) => {
    try {
      await setQuotaPoolMember({ accountId, poolId: pool.id, priority: nextPoolPriority(pool) });
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    }
  };

  const remove = () =>
    confirmModal({
      content: t('subscriptionAccounts.pools.deleteConfirm.desc'),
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
          <Text weight={600}>{pool.name}</Text>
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
              placeholder={t('subscriptionAccounts.pools.addAccount')}
              style={{ minWidth: 200 }}
              value={null}
              variant={'filled'}
              options={addable.map((account) => ({
                label: accountDisplayName(account),
                value: account.id,
              }))}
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
      {pool.members.length === 0 ? (
        <Text fontSize={12} style={{ paddingBlock: 12 }} type={'secondary'}>
          {canManage
            ? t('subscriptionAccounts.pools.emptyMembers.admin')
            : t('subscriptionAccounts.pools.emptyMembers.member')}
        </Text>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <Flexbox gap={2} style={{ minWidth: 860 }}>
            <PoolMemberHeader canManage={canManage} />
            {order.map((accountId) => {
              const member = memberById.get(accountId);
              if (!member) return null;
              const account = accountById.get(accountId);
              return (
                <PoolMemberRow
                  accountId={accountId}
                  canManage={canManage}
                  fallbackName={account ? accountDisplayName(account) : accountId}
                  key={accountId}
                  now={now}
                  paused={member.paused}
                  poolId={pool.id}
                  priority={member.priority}
                  status={statusById.get(accountId)}
                />
              );
            })}
          </Flexbox>
        </div>
      )}
    </Flexbox>
  );
};

export default PoolCard;

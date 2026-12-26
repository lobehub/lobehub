'use client';

import type { DeviceListItem } from '@lobechat/types';
import { ActionIcon, Button, confirmModal, Flexbox, Select, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { PlusIcon, XIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';
import UserAvatar from '@/components/UserAvatar';
import { deviceService } from '@/services/device';
import { densityTokens } from '@/styles/density.stylex';
import { getWorkspaceMemberName } from '@/utils/workspaceMemberName';

import { EXEC_GRANT_DURATIONS, type ExecGrantDuration, expiresAtFor } from './grantableMembers';
import { DURATION_LABEL_KEY, openGrantExecModal } from './openGrantExecModal';
import { refreshExecGrants, useExecGrants } from './useExecGrants';

const PADDING = densityTokens['--lobe-density-card-padding'];

const styles = stylex.create({
  desc: { paddingBlockStart: '10px', paddingBlockEnd: '4px', paddingInline: PADDING },
  placeholder: { paddingBlock: '14px', paddingInline: PADDING },
  row: {
    paddingBlock: '10px',
    paddingInline: PADDING,
    borderBlockStartWidth: { default: null, [stylex.when.siblingBefore(':is(*)')]: '1px' },
    borderBlockStartStyle: { default: null, [stylex.when.siblingBefore(':is(*)')]: 'solid' },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)')]: cssVar.colorBorderSecondary,
    },
  },
});

/**
 * Exec grants only matter on a public workspace device: on a private one no
 * other member may operate it at all, grant or not.
 */
export const showsExecGrants = (device: DeviceListItem, canEdit: boolean) =>
  canEdit && device.scope === 'workspace' && device.registered && device.visibility === 'public';

/** Resolves a member's display name and avatar; a departed member falls back to their id. */
const useMemberLookup = () => {
  useFetchWorkspaceMembers();
  const members = useWorkspaceMembers();
  return useMemo(() => {
    const byId = new Map(members.map((member) => [member.userId, member]));
    return (userId: string) => {
      const member = byId.get(userId);
      return {
        avatar: member?.user?.avatar,
        name: member ? getWorkspaceMemberName(member) : userId,
      };
    };
  }, [members]);
};

/** Header action: grant a member exec on this device. */
export const GrantExecButton = memo<{ device: DeviceListItem }>(({ device }) => {
  const { t } = useTranslation('setting');
  const { data } = useExecGrants(device.deviceId);
  const grantedUserIds = useMemo(
    () => new Set(data?.filter((g) => g.status === 'approved').map((g) => g.granteeId)),
    [data],
  );

  return (
    <Button
      icon={PlusIcon}
      size={'small'}
      onClick={() =>
        openGrantExecModal({
          deviceId: device.deviceId,
          enrollerUserId: device.enroller?.userId,
          grantedUserIds,
        })
      }
    >
      {t('devices.execGrants.add')}
    </Button>
  );
});

GrantExecButton.displayName = 'GrantExecButton';

/**
 * A member's request waiting for a decision: how long to allow, then approve
 * or reject. Defaults to an hour, the shortest window, since the requester
 * usually needs it for the command they are blocked on.
 */
const PendingActions = memo<{ deviceId: string; requestId: string }>(({ deviceId, requestId }) => {
  const { t } = useTranslation('setting');
  const [duration, setDuration] = useState<ExecGrantDuration>(1);
  const [busy, setBusy] = useState<'approve' | 'reject'>();

  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(decision);
    try {
      await deviceService.decideExec({
        decision,
        deviceId,
        expiresAt: decision === 'approve' ? expiresAtFor(duration) : undefined,
        requestId,
      });
    } catch (cause) {
      toast.error((cause as Error).message);
    } finally {
      await refreshExecGrants(deviceId);
      setBusy(undefined);
    }
  };

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
      <Select
        disabled={!!busy}
        size={'small'}
        style={{ width: 120 }}
        value={duration === null ? 'null' : String(duration)}
        options={EXEC_GRANT_DURATIONS.map((hours) => ({
          label: t(DURATION_LABEL_KEY[String(hours)] as any),
          value: hours === null ? 'null' : String(hours),
        }))}
        onChange={(value) =>
          setDuration(value === 'null' ? null : (Number(value) as ExecGrantDuration))
        }
      />
      <Button
        disabled={!!busy}
        loading={busy === 'reject'}
        size={'small'}
        onClick={() => void decide('reject')}
      >
        {t('devices.execGrants.reject')}
      </Button>
      <Button
        disabled={!!busy}
        loading={busy === 'approve'}
        size={'small'}
        onClick={() => void decide('approve')}
      >
        {t('devices.execGrants.approve')}
      </Button>
    </Flexbox>
  );
});

PendingActions.displayName = 'ExecGrantPendingActions';

/**
 * Who besides the device's managers may run commands on it (`lh device exec`,
 * or their agents), with each grant's note, expiry and last use.
 */
export const ExecGrantList = memo<{ deviceId: string }>(({ deviceId }) => {
  const { t } = useTranslation('setting');
  const { data, error, isLoading } = useExecGrants(deviceId);
  const lookup = useMemberLookup();

  const revoke = (grant: NonNullable<typeof data>[number], target: string) => {
    const { name } = lookup(grant.granteeId);
    confirmModal({
      content: t('devices.execGrants.revokeConfirmDesc', { target }),
      okButtonProps: { danger: true },
      okText: t('devices.execGrants.revoke'),
      onOk: async () => {
        try {
          await deviceService.revokeExec({ deviceId, grantId: grant.id });
          await refreshExecGrants(deviceId);
        } catch (cause) {
          toast.error((cause as Error).message);
          throw cause;
        }
      },
      title: t('devices.execGrants.revokeConfirmTitle', { name }),
    });
  };

  const body = (() => {
    if (isLoading)
      return (
        <Text {...stylex.props(styles.placeholder)} fontSize={13} type={'secondary'}>
          {t('devices.execGrants.loading')}
        </Text>
      );
    if (error && !data)
      return (
        <Text {...stylex.props(styles.placeholder)} fontSize={13} type={'secondary'}>
          {t('devices.execGrants.error')}
        </Text>
      );
    if (!data?.length)
      return (
        <Text {...stylex.props(styles.placeholder)} fontSize={13} type={'secondary'}>
          {t('devices.execGrants.empty')}
        </Text>
      );

    return data.map((grant) => {
      const grantee = lookup(grant.granteeId);
      if (grant.status === 'pending')
        return (
          <Flexbox
            horizontal
            align={'center'}
            {...stylex.props(styles.row)}
            gap={12}
            key={grant.id}
          >
            <UserAvatar avatar={grantee.avatar} name={grantee.name} size={28} />
            <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
              <Flexbox horizontal align={'center'} gap={6}>
                <Text ellipsis weight={500}>
                  {grantee.name}
                </Text>
                <Tag color={'warning'} size={'small'}>
                  {t('devices.execGrants.pending')}
                </Tag>
              </Flexbox>
              {grant.requestedCommand && (
                <Text code ellipsis fontSize={12} title={grant.requestedCommand} type={'secondary'}>
                  {grant.requestedCommand}
                </Text>
              )}
              <Text ellipsis fontSize={12} type={'secondary'}>
                {t('devices.execGrants.requestedAt', { time: dayjs(grant.createdAt).fromNow() })}
              </Text>
            </Flexbox>
            <PendingActions deviceId={deviceId} requestId={grant.id} />
          </Flexbox>
        );
      const target = t(`devices.execGrants.target.${grant.scope}`, {
        agent: grant.agentId,
        channel: grant.channelId,
        operation: grant.operationId ?? grant.id,
      });
      const meta = [
        target,
        grant.expiresAt
          ? t('devices.execGrants.expiresAt', { time: dayjs(grant.expiresAt).fromNow() })
          : t('devices.execGrants.noExpiry'),
        grant.lastUsedAt
          ? t('devices.execGrants.lastUsed', { time: dayjs(grant.lastUsedAt).fromNow() })
          : t('devices.execGrants.neverUsed'),
        grant.grantedBy
          ? t('devices.execGrants.grantedBy', { name: lookup(grant.grantedBy).name })
          : undefined,
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <Flexbox horizontal align={'center'} {...stylex.props(styles.row)} gap={12} key={grant.id}>
          <UserAvatar avatar={grantee.avatar} name={grantee.name} size={28} />
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text ellipsis weight={500}>
              {grantee.name}
            </Text>
            {grant.note && (
              <Text ellipsis fontSize={13} title={grant.note}>
                {grant.note}
              </Text>
            )}
            <Text ellipsis fontSize={12} type={'secondary'}>
              {meta}
            </Text>
          </Flexbox>
          <ActionIcon
            aria-label={t('devices.execGrants.revoke')}
            icon={XIcon}
            size={'small'}
            title={t('devices.execGrants.revoke')}
            onClick={() => revoke(grant, target)}
          />
        </Flexbox>
      );
    });
  })();

  return (
    <Flexbox>
      <Text {...stylex.props(styles.desc)} fontSize={12} type={'secondary'}>
        {t('devices.execGrants.desc')}
      </Text>
      {body}
    </Flexbox>
  );
});

ExecGrantList.displayName = 'ExecGrantList';

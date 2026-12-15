'use client';

import type { DeviceListItem } from '@lobechat/types';
import { ActionIcon, Button, confirmModal, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { PlusIcon, XIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';
import UserAvatar from '@/components/UserAvatar';
import { deviceService } from '@/services/device';
import { densityTokens } from '@/styles/density.stylex';
import { getWorkspaceMemberName } from '@/utils/workspaceMemberName';

import { openGrantExecModal } from './openGrantExecModal';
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
  const grantedUserIds = useMemo(() => new Set(data?.map((g) => g.granteeId)), [data]);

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
 * Who besides the device's managers may run commands on it (`lh device exec`,
 * or their agents), with each grant's note, expiry and last use.
 */
export const ExecGrantList = memo<{ deviceId: string }>(({ deviceId }) => {
  const { t } = useTranslation('setting');
  const { data, error, isLoading } = useExecGrants(deviceId);
  const lookup = useMemberLookup();

  const revoke = (granteeId: string) => {
    const { name } = lookup(granteeId);
    confirmModal({
      content: t('devices.execGrants.revokeConfirmDesc', { name }),
      okButtonProps: { danger: true },
      okText: t('devices.execGrants.revoke'),
      onOk: async () => {
        try {
          await deviceService.revokeExec({ deviceId, granteeId });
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
      const meta = [
        grant.expiresAt
          ? t('devices.execGrants.expiresAt', { time: dayjs(grant.expiresAt).fromNow() })
          : t('devices.execGrants.noExpiry'),
        grant.lastUsedAt
          ? t('devices.execGrants.lastUsed', { time: dayjs(grant.lastUsedAt).fromNow() })
          : t('devices.execGrants.neverUsed'),
        t('devices.execGrants.grantedBy', { name: lookup(grant.grantedBy).name }),
      ].join(' · ');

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
            onClick={() => revoke(grant.granteeId)}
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

import { PROJECT_MEMBER_ROLES, type ProjectMemberRole } from '@lobechat/types';
import { Button, Flexbox, Select, Tag, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import UserAvatar from '@/components/UserAvatar';
import type { ProjectMemberItem } from '@/services/projectReview';
import { useInterfaceDensity } from '@/styles/density';

interface MemberRowProps {
  busy: boolean;
  /** Tags the project creator, whose row would otherwise look like any member's. */
  isCreator?: boolean;
  member: ProjectMemberItem;
  onRemove: () => void;
  onRoleChange: (role: ProjectMemberRole | null) => void;
}

export function MemberRow({ busy, isCreator, member, onRemove, onRoleChange }: MemberRowProps) {
  const { t } = useTranslation('project');
  // Someone who left the workspace no longer has a member profile, only their account.
  const profile = member.left ? member.formerProfile : member.user;
  const name = profile?.name ?? (member.left ? t('settings.creatorUnknown') : member.userId);
  const compact = useInterfaceDensity() === 'compact';
  return (
    <Flexbox horizontal align="center" gap={12} paddingBlock={compact ? 8 : 12} paddingInline={16}>
      <UserAvatar avatar={member.user?.avatar} name={name} size={28} />
      <Flexbox flex={1} style={{ minWidth: 0 }}>
        <Text ellipsis type={member.left ? 'secondary' : undefined}>
          {name}
        </Text>
        {profile?.email && name !== profile.email && (
          <Text ellipsis fontSize={12} type="secondary">
            {profile.email}
          </Text>
        )}
      </Flexbox>
      {member.left && <Tag>{t('review.members.left')}</Tag>}
      {isCreator && <Tag>{t('settings.creator')}</Tag>}
      {member.left ? (
        <Button disabled={busy} loading={busy} onClick={onRemove}>
          {t('review.members.remove')}
        </Button>
      ) : (
        <Select
          aria-label={t('review.members.roleOf', { name })}
          disabled={busy}
          style={{ width: 180 }}
          value={member.role}
          options={[
            { label: t('review.members.inheritRole'), value: 'workspace' },
            ...PROJECT_MEMBER_ROLES.map((role) => ({
              label: t(`review.role.${role}`),
              value: role,
            })),
          ]}
          onChange={(role) =>
            role && onRoleChange(role === 'workspace' ? null : (role as ProjectMemberRole))
          }
        />
      )}
    </Flexbox>
  );
}

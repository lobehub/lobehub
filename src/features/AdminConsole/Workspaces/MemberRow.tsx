import type { AdminWorkspaceMember } from '@lobechat/types';
import { ActionIcon, Icon, Tag, Text, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { TrashIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import UserAvatar from '@/components/UserAvatar';

import { styles } from './style';
import { personDisplayName, personSecondaryText } from './utils';

interface MemberRowProps {
  member: AdminWorkspaceMember;
  onRemove: (member: AdminWorkspaceMember) => void;
}

/**
 * One workspace member. The owner is read-only: ownership transfer is an
 * owner-initiated upstream operation, so the console shows the role and withholds
 * the remove action instead of offering one that would always fail.
 */
const MemberRow = memo<MemberRowProps>(({ member, onRemove }) => {
  const { t } = useTranslation('adminConsole');

  const name = personDisplayName(member);
  const secondary = personSecondaryText(member, name);
  const isOwner = member.role === 'owner';

  return (
    <div {...stylex.props(styles.memberRow)}>
      <UserAvatar avatar={member.avatar} name={name} size={36} />
      <div {...stylex.props(styles.memberText)}>
        <Text ellipsis weight={500}>
          {name}
        </Text>
        {secondary ? (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {secondary}
          </Text>
        ) : null}
      </div>
      <div {...stylex.props(styles.memberTrailing)}>
        <Tag color={isOwner ? 'gold' : 'default'} size={'small'}>
          {t(`workspaces.role.${member.role}`)}
        </Tag>
        {isOwner ? null : (
          <Tooltip title={t('workspaces.remove')}>
            <ActionIcon
              aria-label={t('workspaces.removeMember', { name })}
              icon={<Icon icon={TrashIcon} />}
              size={'small'}
              variant={'borderless'}
              onClick={() => onRemove(member)}
            />
          </Tooltip>
        )}
      </div>
    </div>
  );
});

MemberRow.displayName = 'AdminWorkspaceMemberRow';

export default MemberRow;

'use client';

import type { SkillListItem } from '@lobechat/types';
import { Flexbox, Text, Tooltip } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { useAuthorInfo } from '@/business/client/hooks/useAuthorInfo';
import UserAvatar from '@/components/UserAvatar';

const AVATAR_SIZE = 18;

/**
 * The member a library skill came from. Renders nothing in the personal space,
 * where every skill is one's own, or once that member has left the workspace.
 */
const SkillAuthor = ({ skill }: { skill: SkillListItem }) => {
  const { t } = useTranslation('setting');
  const author = useAuthorInfo(skill.userId ?? undefined);
  const name = author?.fullName;
  if (!name) return null;

  // Who installs someone else's package is not its author.
  const installed = skill.source === 'market' || !!skill.upstream;
  return (
    <Tooltip title={t(`skillCenter.author.${installed ? 'added' : 'created'}`, { name })}>
      <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: AVATAR_SIZE }}>
        <UserAvatar
          avatar={author.avatar}
          name={name}
          shape={'circle'}
          size={AVATAR_SIZE}
          style={{ flex: 'none' }}
          title={''}
        />
        <Text ellipsis fontSize={12} type={'secondary'}>
          {name}
        </Text>
      </Flexbox>
    </Tooltip>
  );
};

SkillAuthor.displayName = 'SkillAuthor';

export default SkillAuthor;

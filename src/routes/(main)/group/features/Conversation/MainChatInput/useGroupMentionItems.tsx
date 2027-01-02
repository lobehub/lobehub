import { agentDisplayName } from '@lobechat/types';
import type { SlashOptions } from '@lobehub/editor';
import isEqual from 'fast-deep-equal';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { mentionLabel } from '@/features/ChatInput/InputEditor/marketMentionItems';
import { useConversationStore } from '@/features/Conversation';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

/**
 * The group's members for the @ menu, in the order the sidebar lists them.
 * Always an array: the composer reads its presence as "this is a group chat"
 * and stops offering agents from outside the group.
 */
export const useGroupMentionItems = (): NonNullable<SlashOptions['items']> => {
  const { t } = useTranslation('common');
  const groupId = useConversationStore((s) => s.context.groupId);
  const members = useAgentGroupStore(agentGroupSelectors.getGroupMembers(groupId ?? ''), isEqual);

  return useMemo(
    () =>
      members.map((member) => {
        const name = member.name?.trim();
        const title = member.title?.trim();
        const description = member.description?.trim();
        const displayName = agentDisplayName(member, t('defaultSession'));
        // The role is the headline when nobody named the agent; do not repeat it.
        const secondary = [name ? title : undefined, description].filter(Boolean).join(' · ');

        return {
          icon: (
            <AgentAvatar
              agentId={member.id}
              avatar={member.avatar ?? undefined}
              background={member.backgroundColor ?? undefined}
              size={24}
            />
          ),
          key: `member-${member.id}`,
          label: mentionLabel(displayName, secondary),
          metadata: {
            id: member.id,
            // The label can be a ReactNode; the inserted chip and the search use plain text.
            label: displayName,
            searchText: [name, title, description].filter(Boolean).join(' '),
            type: 'member' as const,
          },
        };
      }),
    [members, t],
  );
};

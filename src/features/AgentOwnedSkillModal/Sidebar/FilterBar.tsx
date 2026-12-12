'use client';

import { ActionIcon, type DropdownItem, DropdownMenu, Flexbox, Icon, SearchBar } from '@lobehub/ui';
import { Check, ListFilter } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import { type AgentSkillOwner } from './skillItems';

const check = (checked: boolean) => <Icon icon={Check} style={{ opacity: checked ? 1 : 0 }} />;

interface FilterBarProps {
  /** The agent the list is narrowed to; `undefined` shows every agent. */
  agentId?: string;
  keyword: string;
  onAgentChange: (agentId: string | undefined) => void;
  onKeywordChange: (keyword: string) => void;
  owners: AgentSkillOwner[];
}

/** The top of the skill sidebar: a keyword search and a filter by owning agent. */
const FilterBar = memo<FilterBarProps>(
  ({ agentId, keyword, onAgentChange, onKeywordChange, owners }) => {
    const { t } = useTranslation('chat');

    const items = useMemo<DropdownItem[]>(
      () => [
        {
          extra: check(!agentId),
          key: 'all',
          label: t('agentOwnedSkill.sidebar.allAgents'),
          onClick: () => onAgentChange(undefined),
        },
        { type: 'divider' },
        ...owners.map((owner) => ({
          extra: check(owner.agentId === agentId),
          icon: (
            <AgentAvatar
              agentId={owner.agentId}
              avatar={owner.agentAvatar}
              background={owner.agentBackgroundColor ?? undefined}
              name={owner.agentName}
              size={16}
            />
          ),
          key: owner.agentId,
          label: `${owner.agentName} (${owner.count})`,
          onClick: () => onAgentChange(owner.agentId),
        })),
      ],
      [agentId, onAgentChange, owners, t],
    );

    return (
      <Flexbox horizontal align={'center'} gap={4} paddingBlock={'4px 8px'} paddingInline={8}>
        <SearchBar
          allowClear
          placeholder={t('agentOwnedSkill.sidebar.searchPlaceholder')}
          style={{ flex: 1, minWidth: 0 }}
          value={keyword}
          onInputChange={onKeywordChange}
        />
        <DropdownMenu items={items} placement={'bottomRight'}>
          <ActionIcon
            active={!!agentId}
            icon={ListFilter}
            title={t('agentOwnedSkill.sidebar.filterByAgent')}
          />
        </DropdownMenu>
      </Flexbox>
    );
  },
);

FilterBar.displayName = 'AgentOwnedSkillSidebarFilterBar';

export default FilterBar;

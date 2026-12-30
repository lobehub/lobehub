'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import { HistoryIcon } from 'lucide-react';
import { memo, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import { agentOwnedSkillSelectors, useAgentOwnedSkillStore } from '@/store/agentOwnedSkill';

import type { AgentOwnedSkillDetailViewStore } from './viewStore';

export interface AgentOwnedSkillDetailHeaderProps {
  agentId: string;
  /** The skill's name as the opener already knows it, shown until the detail loads. */
  fallbackTitle: string;
  /** The readable title, for a library skill: it has no detail to load here. */
  knownTitle?: string;
  skillId: string;
  /** Switches the body to the version history; left out where that is a tab of the body. */
  viewStore?: AgentOwnedSkillDetailViewStore;
}

// The modal header is its drag handle; keep a press on the button from starting a drag.
const stopPropagation = (event: PointerEvent) => event.stopPropagation();

interface VersionsToggleProps {
  agentId: string;
  skillId: string;
  viewStore: AgentOwnedSkillDetailViewStore;
}

/** Switches the body between `SKILL.md` and the version history; nothing until the detail loads. */
const AgentOwnedSkillVersionsToggle = memo<VersionsToggleProps>(
  ({ agentId, skillId, viewStore }) => {
    const { t } = useTranslation('chat');
    // The body fetches the detail; this only reads what it loaded.
    const skill = useAgentOwnedSkillStore(
      agentOwnedSkillSelectors.getSkillDetail({ agentId, skillId }),
    );
    const showingVersions = useStore(viewStore, (s) => s.view) === 'versions';
    if (!skill) return null;

    return (
      <Button
        icon={HistoryIcon}
        size={'small'}
        type={showingVersions ? 'default' : 'text'}
        onClick={() => viewStore.setState({ view: showingVersions ? 'content' : 'versions' })}
        onPointerDown={stopPropagation}
      >
        {showingVersions
          ? t('agentOwnedSkill.detail.backToContent')
          : t('agentOwnedSkill.detail.tab.versions', { count: skill.versions.length })}
      </Button>
    );
  },
);

AgentOwnedSkillVersionsToggle.displayName = 'AgentOwnedSkillVersionsToggle';

/**
 * The detail modal's title row: the skill's readable title with its slug as a
 * hint, and the version history toggle on the right.
 */
const AgentOwnedSkillDetailHeader = memo<AgentOwnedSkillDetailHeaderProps>(
  ({ agentId, fallbackTitle, knownTitle, skillId, viewStore }) => {
    const params = { agentId, skillId };
    // The body fetches the detail; the header only reads what it loaded.
    const skill = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillDetail(params));

    const slug = skill?.name || fallbackTitle;
    const title = skill?.title || knownTitle || slug;

    return (
      <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0 }}>
        <Flexbox horizontal align={'baseline'} flex={1} gap={8} style={{ minWidth: 0 }}>
          <Text ellipsis style={{ flex: 'none', maxWidth: '70%' }} weight={600}>
            {title}
          </Text>
          {slug && slug !== title && (
            <Text ellipsis fontSize={12} type={'secondary'} weight={400}>
              {slug}
            </Text>
          )}
        </Flexbox>
        {viewStore && (
          <AgentOwnedSkillVersionsToggle
            agentId={agentId}
            skillId={skillId}
            viewStore={viewStore}
          />
        )}
      </Flexbox>
    );
  },
);

AgentOwnedSkillDetailHeader.displayName = 'AgentOwnedSkillDetailHeader';

export default AgentOwnedSkillDetailHeader;

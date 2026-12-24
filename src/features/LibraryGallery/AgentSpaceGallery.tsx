'use client';

import { Empty, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { BotIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { ResourceSectionSkeleton } from '@/components/Skeleton/ResourceHome';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

import AgentSpaceCard from './AgentSpaceCard';
import { libraryCardStyles } from './LibraryCard';

/** Measured height of `AgentSpaceCard`, so the placeholder does not jump. */
const CARD_HEIGHT = 170;

interface AgentSpaceGalleryProps {
  onOpen: (id: string) => void;
}

/** Every agent's dedicated library, identified by the agent rather than a cover. */
const AgentSpaceGallery = ({ onOpen }: AgentSpaceGalleryProps) => {
  const { t } = useTranslation('file');
  const useFetchAgentSpaceList = useKnowledgeBaseStore((s) => s.useFetchAgentSpaceList);
  const { error, isHydrated, revalidate } = useFetchAgentSpaceList(true);
  const data = useKnowledgeBaseStore(knowledgeBaseSelectors.agentSpaceList);
  const openAgentSpace = useKnowledgeBaseStore((s) => s.openAgentSpace);
  const [openingAgentId, setOpeningAgentId] = useState<string>();

  const handleOpen = async (space: AgentKnowledgeSpaceItem) => {
    if (openingAgentId) return;

    setOpeningAgentId(space.agentId);
    try {
      onOpen(await openAgentSpace(space));
    } catch (error) {
      console.error('Failed to open agent library:', error);
      toast.error(t('docs.library.agentSpaces.openFailed'));
    } finally {
      setOpeningAgentId(undefined);
    }
  };

  return (
    <AsyncBoundary
      data={data}
      error={error}
      isEmpty={data?.length === 0}
      isLoading={!data && (!isHydrated || !error)}
      loading={<ResourceSectionSkeleton count={8} itemHeight={CARD_HEIGHT} minItemWidth={220} />}
      empty={
        <Empty
          description={t('docs.library.agentSpaces.emptyDesc')}
          icon={BotIcon}
          title={t('docs.library.agentSpaces.emptyTitle')}
        />
      }
      onRetry={() => revalidate()}
    >
      <div {...stylex.props(libraryCardStyles.grid)}>
        {data?.map((space) => (
          <AgentSpaceCard
            key={space.agentId}
            opening={openingAgentId === space.agentId}
            space={space}
            onOpen={handleOpen}
          />
        ))}
      </div>
    </AsyncBoundary>
  );
};

export default AgentSpaceGallery;

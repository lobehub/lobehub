'use client';

import { Empty } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { BotIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';

import AgentSpaceCard from './AgentSpaceCard';
import { GalleryNoMatch, GallerySkeleton } from './GalleryState';
import { libraryCardStyles } from './LibraryCard';
import { matchLibrary } from './matchLibrary';
import { useOpenAgentLibrary } from './useAgentLibrary';

/** Measured height of `AgentSpaceCard`, so the placeholder does not jump. */
const CARD_HEIGHT = 173;

interface AgentSpaceGalleryProps {
  onClearQuery: () => void;
  query: string;
}

/** Every agent's dedicated library, identified by the agent rather than a cover. */
const AgentSpaceGallery = ({ onClearQuery, query }: AgentSpaceGalleryProps) => {
  const { t } = useTranslation('file');
  const useFetchAgentSpaceList = useKnowledgeBaseStore((s) => s.useFetchAgentSpaceList);
  const { error, isHydrated, revalidate } = useFetchAgentSpaceList(true);
  const data = useKnowledgeBaseStore(knowledgeBaseSelectors.agentSpaceList);
  const { open, openingAgentId } = useOpenAgentLibrary();
  const shown = data?.filter((space) => matchLibrary(query, space.title, space.description));

  return (
    <AsyncBoundary
      data={data}
      error={error}
      isEmpty={data?.length === 0}
      isLoading={!data && (!isHydrated || !error)}
      loading={<GallerySkeleton itemHeight={CARD_HEIGHT} />}
      empty={
        <Empty
          description={t('docs.library.agentSpaces.emptyDesc')}
          icon={BotIcon}
          title={t('docs.library.agentSpaces.emptyTitle')}
        />
      }
      onRetry={() => revalidate()}
    >
      {shown?.length === 0 ? (
        <GalleryNoMatch onClear={onClearQuery} />
      ) : (
        <div {...stylex.props(libraryCardStyles.grid)}>
          {shown?.map((space) => (
            <AgentSpaceCard
              key={space.agentId}
              opening={openingAgentId === space.agentId}
              space={space}
              onOpen={open}
            />
          ))}
        </div>
      )}
    </AsyncBoundary>
  );
};

export default AgentSpaceGallery;

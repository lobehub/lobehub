'use client';

import { Empty, Flexbox, Spin, Text, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { BotIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncBoundary from '@/components/AsyncBoundary';
import {
  RESOURCE_HOME_SECTIONS,
  ResourceSectionSkeleton,
} from '@/components/Skeleton/ResourceHome';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { useDensity } from '@/styles/density';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

import { libraryCardStyles } from './LibraryCard';

interface AgentSpaceGalleryProps {
  onOpen: (id: string) => void;
}

/** Every agent's dedicated library, identified by the agent rather than a cover. */
const AgentSpaceGallery = ({ onOpen }: AgentSpaceGalleryProps) => {
  const { t } = useTranslation('file');
  const useFetchAgentSpaceList = useKnowledgeBaseStore((s) => s.useFetchAgentSpaceList);
  const { error, isHydrated, revalidate } = useFetchAgentSpaceList(true);
  const data = useKnowledgeBaseStore(knowledgeBaseSelectors.agentSpaceList);
  const { tokens } = useDensity();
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
      loading={<ResourceSectionSkeleton {...RESOURCE_HOME_SECTIONS.libraries} />}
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
        {data?.map((space) => {
          const name = space.title || t('docs.library.agentSpaces.untitled');

          return (
            <button
              aria-busy={openingAgentId === space.agentId}
              key={space.agentId}
              type={'button'}
              {...stylex.props(libraryCardStyles.card)}
              onClick={() => handleOpen(space)}
            >
              <Flexbox gap={10} padding={tokens.spaceLg} width={'100%'}>
                <AgentAvatar
                  agentId={space.agentId}
                  avatar={space.avatar}
                  background={space.backgroundColor ?? undefined}
                  name={name}
                  size={40}
                />
                <span {...stylex.props(libraryCardStyles.name)}>{name}</span>
                <div {...stylex.props(libraryCardStyles.description)}>
                  {space.description || t('docs.library.noDescription')}
                </div>
                <Flexbox horizontal align={'center'} gap={8} height={20}>
                  <Text ellipsis fontSize={12} type={'secondary'}>
                    {[
                      t('docs.library.agentSpaces.items', { count: space.itemCount }),
                      space.updatedAt &&
                        t('docs.library.updatedAt', { time: dayjs(space.updatedAt).fromNow() }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  {openingAgentId === space.agentId && <Spin size={'small'} />}
                </Flexbox>
              </Flexbox>
            </button>
          );
        })}
      </div>
    </AsyncBoundary>
  );
};

export default AgentSpaceGallery;

'use client';

import { ARTBOARD_LIST_PATH, artboardPagePath } from '@lobechat/types';
import { cssVar, Empty, Flexbox, Tag, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { FrameIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import {
  RESOURCE_HOME_SECTIONS,
  ResourceSectionSkeleton,
} from '@/components/Skeleton/ResourceHome';
import { libraryCardStyles } from '@/features/LibraryGallery/LibraryCard';
import NavHeader from '@/features/NavHeader';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useClientDataSWR } from '@/libs/swr';
import { artboardService } from '@/services/artboard';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import { useArtboardFeature } from '../useArtboardFeature';

const styles = stylex.create({
  content: {
    width: '100%',
    maxWidth: '1200px',
    marginInline: 'auto',
    paddingBlockStart: densityTokens['--lobe-density-page-padding-block-start'],
    paddingBlockEnd: '64px',
    paddingInline: densityTokens['--lobe-density-space4xl'],
  },
  scroll: {
    overflowX: 'hidden',
    overflowY: 'auto',
    flex: '1',
  },
});

export const ARTBOARD_LIST_SWR_KEY = ['artboard-list', ARTBOARD_LIST_PATH] as const;

/**
 * Docs → Artboards: every artboard the user can reach, whether or not it
 * belongs to a project or a task, each opening on its own page.
 */
const ArtboardLibrary = memo(() => {
  const { t } = useTranslation('file');
  const { t: tProject } = useTranslation('project');
  const { tokens } = useDensity();
  const navigate = useWorkspaceAwareNavigate();
  const { enabled } = useArtboardFeature();
  const { data, error, isLoading, mutate } = useClientDataSWR(
    enabled ? ARTBOARD_LIST_SWR_KEY : null,
    () => artboardService.listRecent(),
  );

  return (
    <Flexbox height={'100%'}>
      <NavHeader
        left={<Flexbox style={{ marginLeft: 8 }}>{t('docs.section.artboards')}</Flexbox>}
        style={{ borderBottom: `1px solid ${cssVar.colorBorderSecondary}` }}
      />
      <div {...stylex.props(styles.scroll)}>
        <div {...stylex.props(styles.content)}>
          <AsyncBoundary
            data={data}
            error={error}
            isEmpty={data?.length === 0}
            isLoading={!data && (isLoading || !error)}
            loading={<ResourceSectionSkeleton {...RESOURCE_HOME_SECTIONS.libraries} />}
            empty={
              <Empty
                description={t('docs.artboards.emptyDesc')}
                icon={FrameIcon}
                title={t('docs.artboards.emptyTitle')}
              />
            }
            onRetry={() => void mutate()}
          >
            <div {...stylex.props(libraryCardStyles.grid)}>
              {data?.map((artboard) => (
                <button
                  key={artboard.id}
                  type={'button'}
                  {...stylex.props(libraryCardStyles.card)}
                  onClick={() => navigate(artboardPagePath(artboard.id))}
                >
                  <Flexbox
                    gap={6}
                    paddingBlock={tokens.spaceBase}
                    paddingInline={tokens.spaceLg}
                    width={'100%'}
                  >
                    <Flexbox horizontal align={'center'} gap={6} justify={'space-between'}>
                      <span {...stylex.props(libraryCardStyles.name)}>{artboard.title}</span>
                      <Tag
                        color={artboard.phase === 'finalized' ? 'success' : undefined}
                        size={'small'}
                      >
                        {tProject(
                          artboard.phase === 'finalized'
                            ? 'artboard.header.phaseFinalized'
                            : 'artboard.header.phaseDraft',
                        )}
                      </Tag>
                    </Flexbox>
                    <div {...stylex.props(libraryCardStyles.description)}>
                      {artboard.description || t('docs.library.noDescription')}
                    </div>
                    <Text fontSize={12} type={'secondary'}>
                      {t('docs.library.updatedAt', { time: dayjs(artboard.updatedAt).fromNow() })}
                    </Text>
                  </Flexbox>
                </button>
              ))}
            </div>
          </AsyncBoundary>
        </div>
      </div>
    </Flexbox>
  );
});

ArtboardLibrary.displayName = 'ArtboardLibrary';

export default ArtboardLibrary;

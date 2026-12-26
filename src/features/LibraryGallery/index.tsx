'use client';

import { Button, cssVar, Empty, Flexbox, SearchBar, Tabs } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { LibraryBigIcon, PlusIcon } from 'lucide-react';
import { memo, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import AsyncBoundary from '@/components/AsyncBoundary';
import { useCreateNewModal } from '@/features/LibraryModal';
import NavHeader from '@/features/NavHeader';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { densityTokens } from '@/styles/density.stylex';
import { isMobileSurface } from '@/utils/mobileSurface';

import AgentSpaceGallery from './AgentSpaceGallery';
import { GalleryNoMatch, GallerySkeleton } from './GalleryState';
import { CreateLibraryCard, LibraryCard, libraryCardStyles } from './LibraryCard';
import { matchLibrary } from './matchLibrary';

/** Measured height of `LibraryCard`, so the placeholder does not jump. */
const CARD_HEIGHT = 197;
const QUERY_PARAM = 'q';
const TAB_PARAM = 'tab';
const AGENTS_TAB = 'agents';
const MINE_TAB = 'mine';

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

/**
 * Every library of the current Docs mode as a cover card — the library index.
 * The sidebar keeps only the few opened most recently.
 */
const LibraryGallery = memo(() => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const { allowed: canCreate, reason } = usePermission('create_content');
  const { open: openCreateLibrary } = useCreateNewModal();
  const showAgentSpaces = useServerConfigStore(serverConfigSelectors.enableAgentKnowledgeSpace);
  const mobile = isMobileSurface();
  // In the URL so coming back from a library lands on the same tab and results.
  const [searchParams, setSearchParams] = useSearchParams();
  const setParam = (key: string, value?: string) =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  // The input keeps its own copy: a navigation per keystroke lags behind typing.
  const [query, setQuery] = useState(() => searchParams.get(QUERY_PARAM) ?? '');
  const search = (value: string) => {
    setQuery(value);
    setParam(QUERY_PARAM, value.trim());
  };
  const showingAgents = showAgentSpaces && searchParams.get(TAB_PARAM) === AGENTS_TAB;
  const setLibraryId = useResourceManagerStore((s) => s.setLibraryId);
  // Coming back from a library, its id must not keep scoping uploads and lists.
  useLayoutEffect(() => {
    setLibraryId(undefined);
  }, [setLibraryId]);

  // Same surface as the sidebar: the Private / Workspace mode narrows the list.
  const listVisibility = useResourceManagerStore((s) => s.listVisibility);
  const visibility = listVisibility === 'private' ? ('private' as const) : ('public' as const);
  const useFetchKnowledgeBaseList = useKnowledgeBaseStore((s) => s.useFetchKnowledgeBaseList);
  const { error, isHydrated, revalidate } = useFetchKnowledgeBaseList(visibility);
  const data = useKnowledgeBaseStore(knowledgeBaseSelectors.getKnowledgeBaseList(visibility));
  const shown = data?.filter((library) => matchLibrary(query, library.name, library.description));
  const agentSpaces = useKnowledgeBaseStore(knowledgeBaseSelectors.agentSpaceList);
  const nothingToSearch = (showingAgents ? agentSpaces : data)?.length === 0;

  const openLibrary = (id: string) => {
    setLibraryId(id);
    navigate(`/resource/library/${id}`);
  };

  const handleCreate = () => {
    if (!canCreate) return;
    openCreateLibrary({ onSuccess: openLibrary });
  };

  const searchLabel = t(
    showingAgents ? 'docs.library.search.agents' : 'docs.library.search.libraries',
  );
  const searchBar = nothingToSearch ? null : (
    <SearchBar
      allowClear
      aria-label={searchLabel}
      placeholder={searchLabel}
      style={mobile ? { marginBlockEnd: 16 } : { minWidth: 0, width: 220 }}
      value={query}
      variant={'filled'}
      onChange={(event) => search(event.target.value)}
    />
  );

  return (
    <Flexbox height={'100%'}>
      <NavHeader
        style={{ borderBottom: `1px solid ${cssVar.colorBorderSecondary}` }}
        // In a narrow window the search box gives way, not the tabs.
        styles={mobile ? undefined : { left: { flexShrink: 0 }, right: { minWidth: 0 } }}
        left={
          <Flexbox horizontal align={'center'} style={{ marginLeft: 8 }}>
            {showAgentSpaces ? (
              <Tabs
                activeKey={showingAgents ? AGENTS_TAB : MINE_TAB}
                size={'small'}
                variant={'rounded'}
                items={[
                  { key: MINE_TAB, label: t('docs.library.tabs.mine') },
                  { key: AGENTS_TAB, label: t('docs.library.tabs.agents') },
                ]}
                onChange={(key) => setParam(TAB_PARAM, key === AGENTS_TAB ? key : undefined)}
              />
            ) : (
              <span style={{ whiteSpace: 'nowrap' }}>{t('docs.section.library')}</span>
            )}
          </Flexbox>
        }
        right={
          <Flexbox allowShrink horizontal align={'center'} gap={8}>
            {!mobile && searchBar}
            {!showingAgents && (
              <Button
                disabled={!canCreate}
                icon={PlusIcon}
                title={canCreate ? undefined : reason}
                variant={'primary'}
                onClick={handleCreate}
              >
                {t('library.new')}
              </Button>
            )}
          </Flexbox>
        }
      />
      <div {...stylex.props(styles.scroll)}>
        <div {...stylex.props(styles.content)}>
          {mobile && searchBar}
          {showingAgents ? (
            <AgentSpaceGallery query={query} onClearQuery={() => search('')} />
          ) : (
            <AsyncBoundary
              data={data}
              error={error}
              isEmpty={data?.length === 0}
              isLoading={!data && (!isHydrated || !error)}
              loading={<GallerySkeleton itemHeight={CARD_HEIGHT} />}
              empty={
                <Empty
                  description={t('docs.library.emptyDesc')}
                  icon={LibraryBigIcon}
                  title={t('docs.library.emptyTitle')}
                  action={
                    <Button
                      disabled={!canCreate}
                      icon={PlusIcon}
                      size={'middle'}
                      onClick={handleCreate}
                    >
                      {t('library.new')}
                    </Button>
                  }
                />
              }
              onRetry={() => revalidate()}
            >
              {shown?.length === 0 ? (
                <GalleryNoMatch onClear={() => search('')} />
              ) : (
                <div {...stylex.props(libraryCardStyles.grid)}>
                  {shown?.map((library) => (
                    <LibraryCard key={library.id} library={library} onOpen={openLibrary} />
                  ))}
                  {!query.trim() && (
                    <CreateLibraryCard disabled={!canCreate} onCreate={handleCreate} />
                  )}
                </div>
              )}
            </AsyncBoundary>
          )}
        </div>
      </div>
    </Flexbox>
  );
});

LibraryGallery.displayName = 'LibraryGallery';

export default LibraryGallery;

'use client';

import { Button, Center, Empty } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { BookTextIcon, WifiOffIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import MemoryContextsSkeleton from '@/components/Skeleton/MemoryContexts';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useGlobalStore } from '@/store/global';

import DetailPage from './DetailPage';
import ListPanel from './ListPanel';
import { openCreateGlossaryModal } from './modals';
import {
  type GlossaryFilterState,
  useGlossaryActions,
  useGlossaryDetail,
  useGlossaryList,
} from './useGlossaryData';

const styles = stylex.create({
  root: {
    display: 'flex',
    height: '100%',
    minWidth: 0,
    width: '100%',
  },
});

const MemoryGlossary = () => {
  const { t } = useTranslation('memory');
  const isMobile = useIsMobile();
  const workspaceId = useActiveWorkspaceId();
  const hasWorkspace = Boolean(workspaceId);
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('id');

  const setNavPanelFolded = useGlobalStore((s) => s.setNavPanelFolded);
  const mobileFoldOwnerRef = useRef<symbol | null>(null);

  useLayoutEffect(() => {
    if (!isMobile) return;
    mobileFoldOwnerRef.current ??= Symbol('glossaryMobileFold');
    const owner = mobileFoldOwnerRef.current;
    setNavPanelFolded(true, owner);
    return () => {
      setNavPanelFolded(false, owner);
    };
  }, [isMobile, setNavPanelFolded]);

  const [filters, setFilters] = useState<GlossaryFilterState>({
    aiGeneratedOnly: false,
    glossaryOnly: true,
    publicOnly: false,
    query: '',
  });

  const handleSelectEntity = (id: string | null) => {
    if (selectedId === id) return;
    const next = new URLSearchParams(searchParams);
    if (id) {
      next.set('id', id);
    } else {
      next.delete('id');
    }
    setSearchParams(next, { replace: true });
  };

  const { error, isLoading, items, mutate, total } = useGlossaryList(filters);
  // Respect an explicit `?id=` deep-link even when the entity is outside the filtered list
  // (e.g. non-glossary entities or items past the 200-item list limit).
  const effectiveId = selectedId ?? (isMobile ? null : (items[0]?.id ?? null));

  const { detail, isLoading: isDetailLoading } = useGlossaryDetail(effectiveId);
  const actions = useGlossaryActions();

  const handleCreateClick = () => {
    openCreateGlossaryModal({
      hasWorkspace,
      onCreate: actions.create,
      onCreated: (created) => handleSelectEntity(created.id),
      title: t('glossary.create.title'),
    });
  };

  if (isLoading && items.length === 0) {
    return <MemoryContextsSkeleton />;
  }

  if (error && items.length === 0) {
    return (
      <Center flex={1} height={'100%'}>
        <Empty
          action={<Button onClick={() => mutate()}>{t('glossary.error.retry')}</Button>}
          description={t('glossary.error.desc')}
          icon={WifiOffIcon}
          title={t('glossary.error.title')}
        />
      </Center>
    );
  }

  const showList = !isMobile || !effectiveId;
  const showDetail = !isMobile || Boolean(effectiveId);

  return (
    <div {...stylex.props(styles.root)}>
      {showList && (
        <ListPanel
          filters={filters}
          hasWorkspace={hasWorkspace}
          isMobile={isMobile}
          items={items}
          selectedId={effectiveId}
          total={total}
          onChangeFilters={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
          onCreateClick={handleCreateClick}
          onSelect={handleSelectEntity}
        />
      )}
      {showDetail &&
        (detail ? (
          <DetailPage
            actions={actions}
            allItems={items}
            detail={detail}
            hasWorkspace={hasWorkspace}
            isMobile={isMobile}
            key={detail.id}
            onBack={() => handleSelectEntity(null)}
            onSelectEntity={handleSelectEntity}
          />
        ) : isDetailLoading && effectiveId ? (
          <MemoryContextsSkeleton />
        ) : (
          <Center flex={1}>
            <Empty
              description={t('glossary.list.pick')}
              icon={BookTextIcon}
              action={
                isMobile && selectedId ? (
                  <Button onClick={() => handleSelectEntity(null)}>
                    {t('glossary.actions.backToList')}
                  </Button>
                ) : undefined
              }
            />
          </Center>
        ))}
    </div>
  );
};

export default MemoryGlossary;

'use client';

import { Button, Center, Empty } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { BookTextIcon, WifiOffIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import MemoryContextsSkeleton from '@/components/Skeleton/MemoryContexts';
import { useIsMobile } from '@/hooks/useIsMobile';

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
    width: '100%',
  },
});

const MemoryGlossary = () => {
  const { t } = useTranslation('memory');
  const isMobile = useIsMobile();
  const workspaceId = useActiveWorkspaceId();
  const hasWorkspace = Boolean(workspaceId);

  const [filters, setFilters] = useState<GlossaryFilterState>({
    aiGeneratedOnly: false,
    glossaryOnly: true,
    publicOnly: false,
    query: '',
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { error, isLoading, items, mutate, total } = useGlossaryList(filters);
  const effectiveId =
    selectedId && items.some((item) => item.id === selectedId)
      ? selectedId
      : isMobile
        ? null
        : (items[0]?.id ?? null);

  const { detail } = useGlossaryDetail(effectiveId);
  const actions = useGlossaryActions();

  const handleCreateClick = () => {
    openCreateGlossaryModal({
      hasWorkspace,
      onCreate: actions.create,
      onCreated: (created) => setSelectedId(created.id),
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
          onSelect={setSelectedId}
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
            onBack={() => setSelectedId(null)}
            onSelectEntity={setSelectedId}
          />
        ) : (
          <Center flex={1}>
            <Empty description={t('glossary.list.pick')} icon={BookTextIcon} />
          </Center>
        ))}
    </div>
  );
};

export default MemoryGlossary;

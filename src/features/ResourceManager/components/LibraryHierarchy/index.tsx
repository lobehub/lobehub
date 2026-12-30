'use client';

import { Center, cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { FolderPlusIcon } from 'lucide-react';
import { memo, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { VList } from 'virtua';

import AsyncBoundary from '@/components/AsyncBoundary';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { useFolderPath } from '@/features/ResourceManager/hooks/useFolderPath';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useFileStore } from '@/store/file';
import { useTreeStore } from '@/store/tree';

import AddButton from '../Header/AddButton';
import { KnowledgeBaseListProvider } from '../KnowledgeBaseListProvider';
import { HierarchyNode } from './HierarchyNode';
import SearchResults from './SearchResults';
import { resolveHierarchySelectedKey } from './selection';
import TreeSkeleton from './TreeSkeleton';
import { useInitLibraryTree } from './useInitLibraryTree';
import { buildVisibleNodes } from './visibleNodes';

const LibraryHierarchy = memo(() => {
  const { t } = useTranslation('file');
  const { currentFolderId } = useFolderPath();
  const [currentViewItemId, librarySearchQuery] = useResourceManagerStore((s) => [
    s.currentViewItemId,
    s.librarySearchQuery,
  ]);
  // Effect 1: Library switch → reset + load root (seeded from the persisted tree)
  const libraryId = useInitLibraryTree();

  const children = useTreeStore((s) => s.children);
  const expanded = useTreeStore((s) => s.expanded);
  const status = useTreeStore((s) => s.status);
  const errors = useTreeStore((s) => s.errors);
  const expandAncestors = useTreeStore((s) => s.expandAncestors);
  const toggle = useTreeStore((s) => s.toggle);
  const loadChildren = useTreeStore((s) => s.loadChildren);

  // Reuse Explorer Breadcrumb's SWR cache so the sidebar doesn't double-fetch
  // document.getFolderBreadcrumb when navigating into a folder.
  const useFetchFolderBreadcrumb = useFileStore((s) => s.useFetchFolderBreadcrumb);
  const { data: folderChain } = useFetchFolderBreadcrumb(currentFolderId);

  // Effect 2: Folder navigation → expand ancestors once breadcrumb resolves
  useEffect(() => {
    if (!folderChain?.length) return;
    void expandAncestors(folderChain.map((c) => c.id));
  }, [folderChain, expandAncestors]);

  const isLoading = status[''] === 'loading';

  const visibleNodes = useMemo(() => buildVisibleNodes(children, expanded), [children, expanded]);

  const selectedKey = resolveHierarchySelectedKey({ currentFolderId, currentViewItemId });

  const hasData = visibleNodes.length > 0;
  // The root fetch is in flight with nothing cached yet.
  const isRootLoading = isLoading && !children[''];
  // Only genuinely empty once a library is selected and the root resolved with no rows.
  const isRootEmpty = !!libraryId && visibleNodes.length === 0;
  // A *failed* root load — previously swallowed to 'idle', which fell through to the
  // "add folder" empty (Read §1.1 failure-as-empty). Branch it before empty.
  const rootError = status[''] === 'error' ? errors[''] : undefined;

  const emptyState = (
    <Center gap={16} padding={24} style={{ height: '100%', textAlign: 'center' }}>
      <Icon color={cssVar.colorTextQuaternary} icon={FolderPlusIcon} size={ICON_DISPLAY_SIZE.sm} />
      <Flexbox align={'center'} gap={4}>
        <Text strong>{t('library.hierarchy.empty.title')}</Text>
        <Text style={{ fontSize: 12 }} type={'secondary'}>
          {t('library.hierarchy.empty.desc')}
        </Text>
      </Flexbox>
      <AddButton />
    </Center>
  );

  // A typed query swaps the tree for flat, library-scoped results. The tree
  // stays mounted underneath in store terms (children / expanded are untouched),
  // so clearing the query brings the exact same tree back.
  const hasSearchQuery = librarySearchQuery.trim().length > 0;

  return (
    <KnowledgeBaseListProvider>
      {hasSearchQuery && libraryId ? (
        <SearchResults libraryId={libraryId} query={librarySearchQuery} />
      ) : (
        <AsyncBoundary
          data={hasData ? (children[''] ?? true) : undefined}
          empty={emptyState}
          error={rootError}
          errorVariant={'block'}
          isEmpty={isRootEmpty}
          isLoading={isRootLoading}
          loading={<TreeSkeleton />}
          onRetry={() => loadChildren('')}
        >
          <Flexbox paddingInline={4} style={{ height: '100%' }}>
            <VList
              bufferSize={typeof window !== 'undefined' ? window.innerHeight : 0}
              style={{ height: '100%' }}
            >
              {visibleNodes.map(({ item, key, level, parentKey }) => (
                <div key={key} style={{ paddingBottom: 2 }}>
                  <HierarchyNode
                    isExpanded={!!expanded[item.id]}
                    isLoading={status[item.id] === 'loading'}
                    item={item}
                    level={level}
                    parentKey={parentKey}
                    selectedKey={selectedKey}
                    onToggle={toggle}
                  />
                </div>
              ))}
            </VList>
          </Flexbox>
        </AsyncBoundary>
      )}
    </KnowledgeBaseListProvider>
  );
});

LibraryHierarchy.displayName = 'FileTree';

export default LibraryHierarchy;

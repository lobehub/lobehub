'use client';

import { ActionIcon, confirmModal, cssVar, Flexbox, toast } from '@lobehub/ui';
import { BookMinusIcon, FileBoxIcon, SearchIcon, Trash2Icon } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useFileBatchTransferActions } from '@/business/client/hooks/useFileBatchTransferActions';
import NavHeader from '@/features/NavHeader';
import { confirmDeleteFiles } from '@/features/ResourceManager/components/FileUsage/confirmDelete';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { getExplorerSelectedCount } from '@/features/ResourceManager/store/selectors';
import { openWorkspaceDeleteAllModal } from '@/features/WorkspaceDeleteAllModal';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePermission } from '@/hooks/usePermission';
import { useFileStore } from '@/store/file';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { useHeaderActionSize } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import AddButton from '../../Header/AddButton';
import BatchActionsDropdown, { type MultiSelectActionType } from '../ToolBar/BatchActionsDropdown';
import SortDropdown from '../ToolBar/SortDropdown';
import SourceFilter from '../ToolBar/SourceFilter';
import ViewSwitcher from '../ToolBar/ViewSwitcher';
import Breadcrumb from './Breadcrumb';
import DriveCategoryTabs from './DriveCategoryTabs';
import SearchInput from './SearchInput';

/**
 * Toolbar for the resource explorer
 */
const Header = memo(() => {
  const { t } = useTranslation(['components', 'common', 'file', 'knowledgeBase']);
  const headerActionSize = useHeaderActionSize(true);

  const activeWorkspaceId = useActiveWorkspaceId();

  // Get state and actions from store
  const [
    libraryId,
    category,
    runAction,
    resolveSelectedResourceIds,
    selectAllState,
    selectFileIds,
    selectionTotal,
    viewMode,
  ] = useResourceManagerStore((s) => [
    s.libraryId,
    s.category,
    s.onActionClick,
    s.resolveSelectedResourceIds,
    s.selectAllState,
    s.selectedFileIds,
    s.selectionTotal,
    s.viewMode,
  ]);
  const { allowed: canEditResources, reason } = usePermission('edit_own_content');
  const onActionClick = useCallback(
    (type: MultiSelectActionType) => {
      if (type !== 'batchChunking') return runAction(type);
      return runAction(type, (start) => {
        confirmModal({
          cancelText: t('cancel', { ns: 'common' }),
          content: t('video.batchTranscribe', { ns: 'file' }),
          okText: t('FileManager.actions.batchChunking'),
          onOk: start,
          title: t('FileManager.actions.batchChunking'),
        });
      });
    },
    [runAction, t],
  );
  const isMobile = useIsMobile();
  const mobile = isMobileSurface();
  const [searching, setSearching] = useState(false);
  const total = useFileStore((s) => s.total);
  const selectCount = getExplorerSelectedCount({
    selectAllState,
    selectedIds: selectFileIds,
    total: selectionTotal ?? total,
  });
  const isAgentLibrary = useKnowledgeBaseStore(
    knowledgeBaseSelectors.isAgentLibrary(libraryId ?? undefined),
  );
  const hasSelected = selectAllState === 'all' || selectCount > 0;
  const isWorkspaceDeleteAll = !!activeWorkspaceId && selectAllState === 'all';
  const batchTransferActions = useFileBatchTransferActions(selectCount);

  // Outside a library the explorer is the drive: its header switches file types
  const leftContent = hasSelected ? (
    <Flexbox horizontal align={'center'} gap={8} style={{ marginLeft: 0 }}>
      {libraryId && !isAgentLibrary ? (
        <ActionIcon
          disabled={!canEditResources}
          icon={BookMinusIcon}
          size={headerActionSize}
          title={canEditResources ? t('FileManager.actions.removeFromLibrary') : reason}
          onClick={() => {
            if (!canEditResources) return;
            confirmModal({
              cancelText: t('cancel', { ns: 'common' }),
              content: t('FileManager.actions.confirmRemoveFromLibrary', {
                count: selectCount,
              }),
              okButtonProps: {
                danger: true,
              },
              okText: t('FileManager.actions.removeFromLibrary'),
              onOk: async () => {
                await onActionClick('removeFromKnowledgeBase');
                toast.success(t('FileManager.actions.removeFromLibrarySuccess'));
              },
              title: t('FileManager.actions.removeFromLibrary'),
            });
          }}
        />
      ) : null}

      <ActionIcon
        disabled={!canEditResources}
        icon={FileBoxIcon}
        size={headerActionSize}
        title={canEditResources ? t('FileManager.actions.batchChunking') : reason}
        onClick={async () => {
          if (!canEditResources) return;
          await onActionClick('batchChunking');
        }}
      />

      {batchTransferActions?.map((action) => (
        <ActionIcon
          disabled={!canEditResources}
          icon={action.icon}
          key={action.key}
          size={headerActionSize}
          title={canEditResources ? action.label : reason}
          onClick={() => {
            if (!canEditResources) return;
            action.onClick();
          }}
        />
      ))}

      <ActionIcon
        disabled={!canEditResources}
        icon={Trash2Icon}
        size={headerActionSize}
        title={
          canEditResources
            ? t(isWorkspaceDeleteAll ? 'FileManager.actions.deleteAll' : 'delete', {
                ns: isWorkspaceDeleteAll ? 'components' : 'common',
              })
            : reason
        }
        onClick={() => {
          if (!canEditResources) return;

          const handleDelete = async () => {
            await onActionClick('delete');
            toast.success(t('FileManager.actions.deleteSuccess'));
          };

          if (isWorkspaceDeleteAll) {
            openWorkspaceDeleteAllModal({
              acknowledgeText: t('FileManager.actions.confirmDeleteAllWorkspaceAcknowledge'),
              cancelText: t('cancel', { ns: 'common' }),
              confirmText: t('FileManager.actions.deleteAll'),
              description: t('FileManager.actions.confirmDeleteAllWorkspaceFiles'),
              onConfirm: handleDelete,
              title: t('FileManager.actions.deleteAll'),
            });
            return;
          }

          void confirmDeleteFiles({
            content: t(
              selectAllState === 'all'
                ? 'FileManager.actions.confirmDeleteAllFiles'
                : 'FileManager.actions.confirmDeleteMultiFiles',
              { count: selectCount },
            ),
            count: selectCount,
            onOk: handleDelete,
            resolveIds: resolveSelectedResourceIds,
          });
        }}
      />
    </Flexbox>
  ) : !libraryId ? (
    // On a phone the type switch has its own row below; the header names the page.
    mobile ? undefined : (
      <Flexbox style={{ marginLeft: 4, minWidth: 0 }}>
        <DriveCategoryTabs />
      </Flexbox>
    )
  ) : (
    <Flexbox horizontal align={'center'} gap={4} style={{ marginLeft: 8 }}>
      <Breadcrumb category={category} knowledgeBaseId={libraryId} />
    </Flexbox>
  );

  const categoryRow = mobile && !libraryId && !hasSelected;
  // The open field takes its own row, so what is selected in the results keeps its actions above.
  const searchRow = isMobile && searching;

  const header = (
    <NavHeader
      left={leftContent}
      right={
        <>
          {/*
            Grid view carries the source chips on its item-count row (where the
            count and the pool it counts belong together). The list view has no
            such row — its header is a horizontally scrolling column strip — so
            the chips live here instead, and a standing filter stays visible in
            both views.
          */}
          {viewMode === 'list' && <SourceFilter />}
          {!isMobile && <SearchInput />}
          {isMobile && !searching && (
            <ActionIcon
              icon={SearchIcon}
              size={headerActionSize}
              title={t('FileManager.search.placeholder')}
              onClick={() => setSearching(true)}
            />
          )}
          <SortDropdown />
          <BatchActionsDropdown selectCount={selectCount} onActionClick={onActionClick} />
          <ViewSwitcher />
          <Flexbox style={{ marginLeft: isMobile ? 4 : 8 }}>
            {/* A phone header has no room for the labelled button. */}
            <AddButton iconOnly={isMobile} />
          </Flexbox>
        </>
      }
      style={
        categoryRow || searchRow
          ? undefined
          : { borderBottom: `1px solid ${cssVar.colorBorderSecondary}` }
      }
    />
  );

  if (!categoryRow && !searchRow) return header;

  return (
    <>
      {header}
      <Flexbox
        flex={'none'}
        gap={8}
        paddingBlock={'0 8px'}
        paddingInline={16}
        style={{ borderBottom: `1px solid ${cssVar.colorBorderSecondary}` }}
      >
        {searchRow && <SearchInput block onExpandedChange={setSearching} />}
        {categoryRow && <DriveCategoryTabs />}
      </Flexbox>
    </>
  );
});

export default Header;

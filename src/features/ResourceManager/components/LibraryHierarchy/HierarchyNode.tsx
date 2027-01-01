'use client';

import { DERIVED_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
import { Block, Flexbox, Icon, Input, stopPropagation, toast, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { FileText, FolderIcon, FolderOpenIcon, LockIcon } from 'lucide-react';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import FileIcon from '@/components/FileIcon';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import { PAGE_FILE_TYPE } from '@/features/ResourceManager/constants';
import {
  getTransparentDragImage,
  useCurrentDrag,
  useDragActive,
  useSetCurrentDrag,
} from '@/features/ResourceManager/DndContextWrapper';
import {
  type DropPosition,
  getRelativeY,
  resolveDropPosition,
} from '@/features/ResourceManager/dragDropPosition';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { libraryFolderPath } from '@/features/ResourceManager/utils/resourcePath';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { showContextMenu } from '@/libs/contextMenu';
import type { TreeItem } from '@/store/tree';
import { isExpandable, useTreeStore } from '@/store/tree';

import { useFileItemClick } from '../Explorer/hooks/useFileItemClick';
import { useFileItemDropdown } from '../Explorer/ItemDropdown/useFileItemDropdown';
import FolderAddButton from './FolderAddButton';
import HierarchyNodeMenuButton from './HierarchyNodeMenuButton';
import HierarchyNodeToggle from './HierarchyNodeToggle';
import { treeItemMarker } from './markers.stylex';
import { isRowOwnClick, resolveFolderRowClick } from './rowClick';
import { isHierarchyNodeActive, resolveDeletedFolderRedirect } from './selection';
import { styles } from './styles';

interface HierarchyNodeProps {
  /**
   * Flat rendering for the sidebar search results: no expand caret (the row
   * is not part of the loaded tree, so there is nothing to expand inline) and
   * no drag source (its parent folder may not be loaded, so a drop could not
   * be reconciled).
   */
  flat?: boolean;
  isExpanded: boolean;
  isLoading: boolean;
  item: TreeItem;
  level?: number;
  onToggle: (folderId: string) => void;
  parentKey: string;
  selectedKey: string | null;
}

export const HierarchyNode = memo<HierarchyNodeProps>(
  ({ item, level = 0, flat, isExpanded, isLoading, onToggle, selectedKey, parentKey }) => {
    const metrics = useNavItemMetrics();
    const navigate = useWorkspaceAwareNavigate();

    const [setMode, libraryId] = useResourceManagerStore((s) => [s.setMode, s.libraryId]);
    const [pendingTreeRenameItemId, setPendingTreeRenameItemId] = useResourceManagerStore((s) => [
      s.pendingTreeRenameItemId,
      s.setPendingTreeRenameItemId,
    ]);

    const renameItem = useTreeStore((s) => s.renameItem);

    const { t } = useTranslation('chat');
    // Personal mode has no second audience, so `visibility` carries no meaning
    // there and every node would wear a lock for nothing.
    const activeWorkspaceId = useActiveWorkspaceId();
    const isPrivate = Boolean(activeWorkspaceId) && item.visibility === 'private';

    const [isRenaming, setIsRenaming] = useState(false);
    const [renamingValue, setRenamingValue] = useState(item.name);
    const inputRef = useRef<HTMLInputElement>(null);

    const { isPage, emoji } = useMemo(() => {
      const lowerFileType = item.fileType?.toLowerCase();
      const lowerName = item.name?.toLowerCase();
      const isPDF = lowerFileType === 'pdf' || lowerName?.endsWith('.pdf');
      const isOfficeFile =
        lowerName?.endsWith('.xls') ||
        lowerName?.endsWith('.xlsx') ||
        lowerName?.endsWith('.doc') ||
        lowerName?.endsWith('.docx') ||
        lowerName?.endsWith('.ppt') ||
        lowerName?.endsWith('.pptx') ||
        lowerName?.endsWith('.odt');
      const pageMatch =
        !isPDF &&
        !isOfficeFile &&
        (item.sourceType === DERIVED_DOCUMENT_SOURCE_TYPE || item.fileType === PAGE_FILE_TYPE);

      return {
        emoji: pageMatch ? item.metadata?.emoji : null,
        isPage: pageMatch,
      };
    }, [item.fileType, item.sourceType, item.name, item.metadata?.emoji]);

    const handleRenameStart = useCallback(() => {
      setIsRenaming(true);
      setRenamingValue(item.name);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }, [item.name]);

    const handleRenameConfirm = useCallback(async () => {
      if (!renamingValue.trim()) {
        toast.error(t('FileManager.actions.folderNameRequired', { ns: 'components' }));
        return;
      }

      if (renamingValue.trim() === item.name) {
        setIsRenaming(false);
        return;
      }

      try {
        await renameItem(item.id, parentKey, renamingValue.trim());
        toast.success(t('FileManager.actions.renameSuccess', { ns: 'components' }));
        setIsRenaming(false);
      } catch (error) {
        console.error('Rename error:', error);
        toast.error(t('FileManager.actions.renameError', { ns: 'components' }));
      }
    }, [item.id, item.name, parentKey, renamingValue, renameItem, t]);

    // A folder freshly created from the tree's per-folder "+" enters inline
    // rename as soon as its row mounts (the parent was expanded/revalidated by
    // the creating button).
    useEffect(() => {
      if (!item.isFolder || pendingTreeRenameItemId !== item.id) return;
      setPendingTreeRenameItemId(null);
      handleRenameStart();
    }, [
      handleRenameStart,
      item.id,
      item.isFolder,
      pendingTreeRenameItemId,
      setPendingTreeRenameItemId,
    ]);

    const handleRenameCancel = useCallback(() => {
      setIsRenaming(false);
      setRenamingValue(item.name);
    }, [item.name]);

    /**
     * Where the explorer sits right now, as of the last commit. The delete is
     * async, so `handleDeleted` can run long after the context menu captured
     * its closure — by then the user may have opened another folder or another
     * library, and the captured values would send them back to a folder they
     * have already left.
     */
    const live = useRef({ isMounted: true, libraryId, selectedKey });
    useEffect(() => {
      live.current.libraryId = libraryId;
      live.current.selectedKey = selectedKey;
    });
    useEffect(
      () => () => {
        live.current.isMounted = false;
      },
      [],
    );

    /**
     * Deleting a folder the explorer is sitting inside — the folder itself, or
     * any ancestor of where it is parked — would leave it on a route that no
     * longer resolves: an empty list under a breadcrumb naming a folder that
     * was just removed. Step out to the deleted row's own parent instead.
     *
     * Runs before the tree purge, so the subtree is still walkable here. An
     * unmounted row means the user navigated away mid-delete, which is reason
     * enough to leave them alone.
     */
    const handleDeleted = useCallback(() => {
      if (!live.current.isMounted) return;

      const redirect = resolveDeletedFolderRedirect({
        children: useTreeStore.getState().children,
        item,
        libraryId: live.current.libraryId,
        parentKey,
        selectedKey: live.current.selectedKey,
      });

      if (redirect) navigate(redirect);
    }, [item, parentKey, navigate]);

    const { menuItems } = useFileItemDropdown({
      fileId: item.fileId,
      fileType: item.fileType,
      filename: item.name,
      id: item.id,
      libraryId,
      onDeleted: handleDeleted,
      onRenameStart: item.isFolder ? handleRenameStart : undefined,
      parentId: parentKey,
      size: item.size,
      sourceType: item.sourceType,
      url: item.url,
      userId: item.userId,
      visibility: item.visibility,
    });

    const isDragActive = useDragActive();
    const currentDrag = useCurrentDrag();
    const setCurrentDrag = useSetCurrentDrag();
    const [isDragging, setIsDragging] = useState(false);
    const [dropPosition, setDropPosition] = useState<DropPosition>(null);

    const dragData = useMemo(
      () => ({
        fileType: item.fileType,
        isFolder: item.isFolder,
        name: item.name,
        sourceType: item.sourceType,
      }),
      [item.fileType, item.isFolder, item.name, item.sourceType],
    );

    const handleDragStart = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        setIsDragging(true);
        setCurrentDrag({
          data: dragData,
          id: item.id,
          parentKey,
          type: item.isFolder ? 'folder' : 'file',
        });

        const img = getTransparentDragImage();
        if (img && e.dataTransfer) {
          e.dataTransfer.setDragImage(img, 0, 0);
        }
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
        }
      },
      [dragData, item.id, item.isFolder, parentKey, setCurrentDrag],
    );

    const handleDragEnd = useCallback(() => {
      setIsDragging(false);
      setDropPosition(null);
    }, []);

    const handleDragOver = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        if (!isDragActive || !currentDrag) {
          setDropPosition(null);
          return;
        }

        const position = resolveDropPosition({
          drag: currentDrag,
          libraryId,
          relY: getRelativeY(e.clientY, e.currentTarget.getBoundingClientRect()),
          target: { id: item.id, isFolder: item.isFolder, parentKey },
        });

        setDropPosition(position);
        if (!position) return;

        e.preventDefault();
        e.stopPropagation();
      },
      [currentDrag, isDragActive, item.id, item.isFolder, libraryId, parentKey],
    );

    const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
      const nextTarget = e.relatedTarget as Node | null;
      if (nextTarget && e.currentTarget.contains(nextTarget)) return;

      setDropPosition(null);
    }, []);

    const handleDrop = useCallback(() => {
      setDropPosition(null);
    }, []);

    useEffect(() => {
      if (!isDragActive) setDropPosition(null);
    }, [isDragActive]);

    const handleItemClick = useFileItemClick({
      id: item.id,
      isFolder: item.isFolder,
      isPage,
      libraryId,
    });

    const handleFolderClick = useCallback(
      (folderId: string) => {
        if (libraryId) navigate(libraryFolderPath(libraryId, folderId));

        setMode('explorer');
      },
      [libraryId, navigate, setMode],
    );

    if (item.isFolder) {
      const isActive = isHierarchyNodeActive(item, selectedKey);

      const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const action = resolveFolderRowClick(e, { flat, isActive });
        if (action === 'toggle') onToggle(item.id);
        else if (action === 'navigate') handleFolderClick(item.id);
      };

      return (
        <Flexbox gap={2}>
          <Block
            clickable
            horizontal
            align={'center'}
            data-drop-item={flat ? undefined : 'true'}
            data-drop-target-id={item.id}
            data-is-folder={String(item.isFolder)}
            data-parent-key={flat ? undefined : parentKey}
            draggable={!flat}
            gap={metrics.gap}
            height={metrics.rowHeight}
            paddingInline={metrics.paddingInline}
            variant={isActive ? 'filled' : 'borderless'}
            className={
              stylex.props(
                styles.treeItem,
                treeItemMarker,
                dropPosition === 'inside' && styles.fileItemDragOver,
                dropPosition === 'before' && styles.dropBefore,
                dropPosition === 'after' && styles.dropAfter,
                isDragging && styles.dragging,
              ).className
            }
            style={{
              ...(metrics.radius === undefined ? undefined : { borderRadius: metrics.radius }),
              paddingInlineStart: level * 12 + metrics.paddingInline,
            }}
            onClick={handleRowClick}
            onDragEnd={handleDragEnd}
            onDragLeave={flat ? undefined : handleDragLeave}
            onDragOver={flat ? undefined : handleDragOver}
            onDragStart={handleDragStart}
            onDrop={flat ? undefined : handleDrop}
            onContextMenu={(e) => {
              e.preventDefault();
              showContextMenu(menuItems());
            }}
          >
            {flat ? (
              <div style={{ width: 20 }} />
            ) : (
              <HierarchyNodeToggle
                isExpanded={isExpanded}
                isLoading={isLoading}
                onToggle={() => onToggle(item.id)}
              />
            )}
            <Flexbox
              horizontal
              align={'center'}
              flex={1}
              gap={metrics.gap}
              style={{ minHeight: metrics.iconBox, minWidth: 0, overflow: 'hidden' }}
            >
              <Icon icon={isExpanded ? FolderOpenIcon : FolderIcon} size={metrics.iconSize} />
              {isRenaming ? (
                <Input
                  ref={inputRef}
                  size="small"
                  style={{ flex: 1 }}
                  value={renamingValue}
                  onBlur={handleRenameConfirm}
                  onChange={(e) => setRenamingValue(e.target.value)}
                  onClick={stopPropagation}
                  onPointerDown={stopPropagation}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleRenameConfirm();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      handleRenameCancel();
                    }
                  }}
                />
              ) : (
                <span
                  style={{
                    flex: 1,
                    fontSize: metrics.fontSize,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.name}
                </span>
              )}
            </Flexbox>
            <Flexbox horizontal align={'center'}>
              {!flat && <FolderAddButton folderId={item.id} />}
              <HierarchyNodeMenuButton menuItems={menuItems} />
            </Flexbox>
          </Block>
        </Flexbox>
      );
    }

    // Render as file. A document that holds other documents gets the folder's
    // caret; the row itself still opens the document.
    const isActive = isHierarchyNodeActive(item, selectedKey);
    const handleFileRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (isRowOwnClick(e)) handleItemClick();
    };

    return (
      <Flexbox gap={2}>
        <Block
          clickable
          horizontal
          align={'center'}
          data-drop-item={flat ? undefined : 'true'}
          data-drop-target-id={item.id}
          data-is-folder={false}
          data-parent-key={flat ? undefined : parentKey}
          draggable={!flat}
          gap={metrics.gap}
          height={metrics.rowHeight}
          paddingInline={metrics.paddingInline}
          variant={isActive ? 'filled' : 'borderless'}
          className={
            stylex.props(
              styles.treeItem,
              treeItemMarker,
              isDragging && styles.dragging,
              dropPosition === 'inside' && styles.fileItemDragOver,
              dropPosition === 'before' && styles.dropBefore,
              dropPosition === 'after' && styles.dropAfter,
            ).className
          }
          style={{
            ...(metrics.radius === undefined ? undefined : { borderRadius: metrics.radius }),
            paddingInlineStart: level * 12 + metrics.paddingInline,
          }}
          onClick={handleFileRowClick}
          onDragEnd={handleDragEnd}
          onDragLeave={flat ? undefined : handleDragLeave}
          onDragOver={flat ? undefined : handleDragOver}
          onDragStart={handleDragStart}
          onDrop={flat ? undefined : handleDrop}
          onContextMenu={(e) => {
            e.preventDefault();
            showContextMenu(menuItems());
          }}
        >
          {!flat && isExpandable(item) ? (
            <HierarchyNodeToggle
              isExpanded={isExpanded}
              isLoading={isLoading}
              onToggle={() => onToggle(item.id)}
            />
          ) : (
            <div style={{ width: 20 }} />
          )}
          <Flexbox
            horizontal
            align={'center'}
            flex={1}
            gap={metrics.gap}
            style={{ minHeight: metrics.iconBox, minWidth: 0, overflow: 'hidden' }}
          >
            {isPrivate ? (
              <Tooltip title={t('resources.visibility.privateTooltip', { ns: 'chat' })}>
                <Icon icon={LockIcon} size={metrics.iconSize} />
              </Tooltip>
            ) : isPage ? (
              emoji ? (
                <span style={{ fontSize: metrics.iconSize }}>{emoji}</span>
              ) : (
                <Icon icon={FileText} size={metrics.iconSize} />
              )
            ) : (
              <FileIcon fileName={item.name} fileType={item.fileType} size={metrics.iconSize} />
            )}
            <span
              style={{
                flex: 1,
                fontSize: metrics.fontSize,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {item.name}
            </span>
          </Flexbox>
          <HierarchyNodeMenuButton menuItems={menuItems} />
        </Block>
      </Flexbox>
    );
  },
);

HierarchyNode.displayName = 'HierarchyNode';

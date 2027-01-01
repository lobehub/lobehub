'use client';

import type { SkillResourceTreeNode } from '@lobechat/types';
import type { DropdownItem } from '@lobehub/ui';
import { ContextMenuTrigger, Icon, Input } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDown, ChevronRight, File, FolderIcon, FolderOpenIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { sx } from '@/styles/sx';

const styles = stylex.create({
  item: {
    cursor: 'pointer',
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '6px',
    paddingInlineEnd: '8px',
    borderRadius: '6px',
    fontSize: '13px',
    lineHeight: 1.4,
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  // The hover fill still wins over the selected fill, as it did before.
  itemSelected: {
    color: cssVar.colorPrimary,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
  label: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Inline rename should look like plain filename text.
  // Ant Input adds default spacing/border/font styles (and `size="small"` adds extra scaling),
  // so we fully neutralize visual chrome to avoid layout jump when entering edit mode.
  editingInput: {
    marginBlockStart: '0 !important',
    marginBlockEnd: '0 !important',
    marginInlineStart: '0 !important',
    marginInlineEnd: '0 !important',
    paddingBlockStart: '0 !important',
    paddingBlockEnd: '0 !important',
    paddingInlineStart: '0 !important',
    paddingInlineEnd: '0 !important',
    borderWidth: '0 !important',
    borderStyle: 'none',
    borderColor: 'currentcolor !important',
    fontSize: '13px !important',
    lineHeight: '1.4 !important',
    backgroundColor: 'transparent !important',
    backgroundImage: 'none !important',
    outline: 'none !important',
    boxShadow: 'none !important',
  },
  // Reset wrapper-level styles too; the input root carries its own height/padding/radius.
  // If only `input` is reset, the row can still shift by a few pixels.
  editingInputRoot: {
    height: 'auto !important',
    marginBlockStart: '0 !important',
    marginBlockEnd: '0 !important',
    marginInlineStart: '0 !important',
    marginInlineEnd: '0 !important',
    paddingBlockStart: '0 !important',
    paddingBlockEnd: '0 !important',
    paddingInlineStart: '0 !important',
    paddingInlineEnd: '0 !important',
    borderWidth: '0 !important',
    borderStyle: 'none',
    borderColor: 'currentcolor !important',
    borderRadius: '0 !important',
    backgroundColor: 'transparent !important',
    backgroundImage: 'none !important',
    boxShadow: 'none !important',
  },
});

interface FileTreeProps {
  editableFilePath?: string | null;
  getFileContextMenuItems?: (file: { name: string; path: string }) => DropdownItem[];
  onCancelRenameFile?: () => void;
  onCommitRenameFile?: (
    file: { name: string; path: string },
    newName: string,
  ) => Promise<void> | void;
  onSelectFile: (path: string) => void;
  resourceTree: SkillResourceTreeNode[];
  rootFile?: {
    label: string;
    path: string;
  } | null;
  selectedFile: string;
}

const TreeNode = memo<{
  depth: number;
  editableFilePath?: string | null;
  expandedFolders: Set<string>;
  getFileContextMenuItems?: (file: { name: string; path: string }) => DropdownItem[];
  node: SkillResourceTreeNode;
  onCancelRenameFile?: () => void;
  onCommitRenameFile?: (
    file: { name: string; path: string },
    newName: string,
  ) => Promise<void> | void;
  onSelectFile: (_path: string) => void;
  onToggleFolder: (_path: string) => void;
  selectedFile: string;
}>(
  ({
    node,
    depth,
    selectedFile,
    onSelectFile,
    expandedFolders,
    onToggleFolder,
    getFileContextMenuItems,
    editableFilePath,
    onCancelRenameFile,
    onCommitRenameFile,
  }) => {
    const isDir = node.type === 'directory';
    const isExpanded = expandedFolders.has(node.path);
    const isSelected = !isDir && selectedFile === node.path;
    const isEditing = !isDir && editableFilePath === node.path && !!onCommitRenameFile;
    const [editingName, setEditingName] = useState(node.name);
    const inputRef = useRef<HTMLInputElement>(null);
    const isSubmittingRef = useRef(false);

    useEffect(() => {
      if (!isEditing) return;

      setEditingName(node.name);
      requestAnimationFrame(() => {
        inputRef.current?.focus?.();
        inputRef.current?.select?.();
      });
    }, [isEditing, node.name]);

    const handleClick = () => {
      if (isEditing) return;

      if (isDir) {
        onToggleFolder(node.path);
      } else {
        onSelectFile(node.path);
      }
    };

    const handleCancelRename = useCallback(() => {
      setEditingName(node.name);
      onCancelRenameFile?.();
    }, [node.name, onCancelRenameFile]);

    const handleCommitRename = useCallback(async () => {
      if (!isEditing || !onCommitRenameFile || isSubmittingRef.current) return;

      const nextName = editingName.trim();
      if (nextName === node.name) {
        handleCancelRename();
        return;
      }

      isSubmittingRef.current = true;
      try {
        await onCommitRenameFile({ name: node.name, path: node.path }, nextName);
        onCancelRenameFile?.();
      } finally {
        isSubmittingRef.current = false;
      }
    }, [
      editingName,
      handleCancelRename,
      isEditing,
      node.name,
      node.path,
      onCancelRenameFile,
      onCommitRenameFile,
    ]);

    const contextMenuItems =
      !isDir && !isEditing
        ? getFileContextMenuItems?.({ name: node.name, path: node.path })
        : undefined;

    const nodeContent = (
      <div
        {...sx(styles.item, isSelected && styles.itemSelected, {
          paddingInlineStart: 8 + depth * 16,
        })}
        title={node.path}
        onClick={handleClick}
      >
        {isDir && <Icon icon={isExpanded ? ChevronDown : ChevronRight} />}
        {!isDir && <span style={{ flexShrink: 0, width: '1em' }} />}
        <Icon icon={isDir ? (isExpanded ? FolderOpenIcon : FolderIcon) : File} />
        {isEditing ? (
          <Input
            className={stylex.props(styles.editingInputRoot).className}
            classNames={{ input: stylex.props(styles.editingInput).className }}
            ref={inputRef}
            value={editingName}
            variant={'borderless'}
            onBlur={() => void handleCommitRename()}
            onChange={(e) => setEditingName(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
                void handleCommitRename();
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                handleCancelRename();
              }
            }}
          />
        ) : (
          <span {...stylex.props(styles.label)}>{node.name}</span>
        )}
      </div>
    );

    return (
      <>
        {!isDir && contextMenuItems && contextMenuItems.length > 0 ? (
          <ContextMenuTrigger items={contextMenuItems}>{nodeContent}</ContextMenuTrigger>
        ) : (
          nodeContent
        )}
        {isDir &&
          isExpanded &&
          node.children?.map((child) => (
            <TreeNode
              depth={depth + 1}
              editableFilePath={editableFilePath}
              expandedFolders={expandedFolders}
              getFileContextMenuItems={getFileContextMenuItems}
              key={child.path}
              node={child}
              selectedFile={selectedFile}
              onCancelRenameFile={onCancelRenameFile}
              onCommitRenameFile={onCommitRenameFile}
              onSelectFile={onSelectFile}
              onToggleFolder={onToggleFolder}
            />
          ))}
      </>
    );
  },
);

TreeNode.displayName = 'TreeNode';

const FileTree = memo<FileTreeProps>(
  ({
    resourceTree,
    rootFile,
    selectedFile,
    onSelectFile,
    getFileContextMenuItems,
    editableFilePath,
    onCancelRenameFile,
    onCommitRenameFile,
  }) => {
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

    useEffect(() => {
      // Expand all directories by default when tree is loaded
      const allDirs = new Set<string>();
      const collectDirs = (nodes: SkillResourceTreeNode[]) => {
        for (const node of nodes) {
          if (node.type === 'directory') {
            allDirs.add(node.path);
            if (node.children) collectDirs(node.children);
          }
        }
      };
      collectDirs(resourceTree);
      setExpandedFolders(allDirs);
    }, [resourceTree]);

    const handleToggleFolder = useCallback((path: string) => {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });
    }, []);

    const rootFilePath = rootFile === undefined ? 'SKILL.md' : rootFile?.path;
    const rootFileLabel = rootFile === undefined ? 'SKILL.md' : rootFile?.label;
    const isRootFileSelected = !!rootFilePath && selectedFile === rootFilePath;

    const hasResources = useMemo(() => resourceTree.length > 0, [resourceTree]);
    const rootFileContextMenuItems = useMemo(
      () =>
        rootFilePath && rootFileLabel
          ? getFileContextMenuItems?.({ name: rootFileLabel, path: rootFilePath })
          : undefined,
      [getFileContextMenuItems, rootFileLabel, rootFilePath],
    );

    const rootFileContent = rootFilePath && rootFileLabel && (
      <div
        {...sx(styles.item, isRootFileSelected && styles.itemSelected, { paddingInlineStart: 8 })}
        onClick={() => onSelectFile(rootFilePath)}
      >
        <span style={{ flexShrink: 0, width: '1em' }} />
        <Icon icon={File} />
        <span {...stylex.props(styles.label)}>{rootFileLabel}</span>
      </div>
    );

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {rootFileContent && rootFileContextMenuItems && rootFileContextMenuItems.length > 0 ? (
          <ContextMenuTrigger items={rootFileContextMenuItems}>
            {rootFileContent}
          </ContextMenuTrigger>
        ) : (
          rootFileContent
        )}
        {hasResources &&
          resourceTree.map((node) => (
            <TreeNode
              depth={0}
              editableFilePath={editableFilePath}
              expandedFolders={expandedFolders}
              getFileContextMenuItems={getFileContextMenuItems}
              key={node.path}
              node={node}
              selectedFile={selectedFile}
              onCancelRenameFile={onCancelRenameFile}
              onCommitRenameFile={onCommitRenameFile}
              onSelectFile={onSelectFile}
              onToggleFolder={handleToggleFolder}
            />
          ))}
      </div>
    );
  },
);

FileTree.displayName = 'FileTree';

export { default as FileTreeSkeleton } from './Skeleton';

export default FileTree;

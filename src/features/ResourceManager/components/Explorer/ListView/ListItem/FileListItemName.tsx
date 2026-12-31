import { Center, Flexbox, Icon, Input, stopPropagation, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { FileText, FolderIcon, LockIcon } from 'lucide-react';

import FileIcon from '@/components/FileIcon';
import { ICON_SIZE } from '@/const/iconSize';

import LibraryTags from '../../LibraryTags';
import { styles } from './styles';
import TruncatedFileName from './TruncatedFileName';

interface FileListItemNameProps {
  emoji?: string | null;
  fallbackName: string;
  fileType: string;
  inputRef: any;
  isFolder: boolean;
  isPage: boolean;
  /**
   * Private to its creator, so no other workspace member can open it. A library
   * mixes both scopes (the Resources mode filter is deliberately skipped inside
   * one), which is exactly where the distinction needs to be visible.
   */
  isPrivate?: boolean;
  isRenaming: boolean;
  /** Libraries the row is filed into, tagged after the name in the drive. */
  knowledgeBaseIds?: string[];
  name: string;
  onRenameCancel: () => void;
  onRenameConfirm: () => void;
  onRenamingValueChange: (value: string) => void;
  privateTooltip: string;
  renamingValue: string;
}

const FileListItemName = ({
  emoji,
  fallbackName,
  fileType,
  inputRef,
  isFolder,
  isPage,
  isPrivate,
  isRenaming,
  knowledgeBaseIds,
  name,
  onRenameCancel,
  onRenameConfirm,
  onRenamingValueChange,
  privateTooltip,
  renamingValue,
}: FileListItemNameProps) => (
  <Flexbox horizontal align={'center'} className={stylex.props(styles.nameContainer).className}>
    <Flexbox
      align={'center'}
      justify={'center'}
      style={{ fontSize: 24, marginInline: 8, width: 24 }}
    >
      {isPrivate ? (
        <Tooltip title={privateTooltip}>
          <Center height={24} width={24}>
            <Icon icon={LockIcon} size={ICON_SIZE.xxl} />
          </Center>
        </Tooltip>
      ) : isFolder ? (
        <Icon icon={FolderIcon} size={ICON_SIZE.xxl} />
      ) : isPage ? (
        emoji ? (
          <span style={{ fontSize: 24 }}>{emoji}</span>
        ) : (
          <Center height={24} width={24}>
            <Icon icon={FileText} size={ICON_SIZE.xxl} />
          </Center>
        )
      ) : (
        <FileIcon fileName={name} fileType={fileType} size={ICON_SIZE.xxl} />
      )}
    </Flexbox>
    {isRenaming && isFolder ? (
      <Input
        ref={inputRef}
        size="small"
        style={{ flex: 1, maxWidth: 400 }}
        value={renamingValue}
        onBlur={onRenameConfirm}
        onChange={(e) => onRenamingValueChange(e.target.value)}
        onClick={stopPropagation}
        onPointerDown={stopPropagation}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onRenameConfirm();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onRenameCancel();
          }
        }}
      />
    ) : (
      <>
        <TruncatedFileName
          className={stylex.props(styles.name).className}
          name={name || fallbackName}
        />
        <LibraryTags knowledgeBaseIds={knowledgeBaseIds} />
      </>
    )}
  </Flexbox>
);

export default FileListItemName;

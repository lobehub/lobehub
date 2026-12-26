import { ICON_SIZE } from '@lobechat/const/iconSize';
import { useToolRenderCapabilities } from '@lobechat/shared-tool-ui';
import { ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import { ActionIcon } from '@lobehub/ui';
import dayjs from 'dayjs';
import { FolderOpen } from 'lucide-react';
import nodePath from 'path-browserify-esm';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import FileIcon from '@/components/FileIcon';
import { formatSize } from '@/utils/format';

interface FileItemProps {
  createdTime?: Date | string;
  isDirectory?: boolean;
  name?: string;
  path?: string;
  showTime?: boolean;
  size?: number;
  type?: string;
}

const FileItem = memo<FileItemProps>(
  ({ isDirectory, name: nameProp, path, size, type, showTime = false, createdTime }) => {
    const { t } = useTranslation('tool');
    const { openFile, openFolder, displayRelativePath } = useToolRenderCapabilities();
    const name = nameProp || path?.split('/').pop() || '';

    // Display the parent directory only — the filename is already shown above,
    // and the full path repeats it. Collapse $HOME to "~" when we have access
    // to the desktop state, so paths like `/Users/foo/Downloads/x` render as
    // `~/Downloads/x` and stay legible.
    const parentDir = useMemo(() => {
      if (!path || isDirectory) return '';
      const dir = nodePath.dirname(path);
      if (!dir || dir === '.' || dir === '/') return dir;
      return displayRelativePath?.(dir) ?? dir;
    }, [path, isDirectory, displayRelativePath]);

    const open = isDirectory ? openFolder : openFile;

    return (
      <ToolResultRow
        description={
          showTime ? createdTime && dayjs(createdTime).format('MMM DD hh:mm') : parentDir
        }
        meta={size === undefined ? undefined : formatSize(size)}
        title={name}
        actions={
          !isDirectory &&
          openFolder &&
          path && (
            <ActionIcon
              icon={FolderOpen}
              size={'small'}
              style={{ height: 24, width: 24 }}
              title={t('localFiles.openFolder')}
              onClick={(e) => {
                e.stopPropagation();
                openFolder(path);
              }}
            />
          )
        }
        icon={
          <FileIcon
            fileName={name || ''}
            fileType={type}
            isDirectory={isDirectory}
            size={ICON_SIZE.xl}
            variant={'raw'}
          />
        }
        onClick={open && path ? () => open(path) : undefined}
      />
    );
  },
);

export default FileItem;

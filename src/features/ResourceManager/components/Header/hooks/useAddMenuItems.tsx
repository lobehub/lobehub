import { Notion } from '@lobehub/icons';
import { type DropdownItem, Icon } from '@lobehub/ui';
import { type TFunction } from 'i18next';
import { FilePenLine, FileUp, FolderIcon, FolderUp, Link } from 'lucide-react';
import { useMemo } from 'react';

interface UseAddMenuItemsOptions {
  folderUploadInputId: string;
  onCreateFolder: () => void;
  onCreatePage: () => void;
  onOpenFileUpload: () => void;
  onOpenNotionGuide: () => void;
  showCreateFolder?: boolean;
  t: TFunction<'file'>;
}

const useAddMenuItems = ({
  folderUploadInputId,
  onCreateFolder,
  onCreatePage,
  onOpenFileUpload,
  onOpenNotionGuide,
  showCreateFolder = true,
  t,
}: UseAddMenuItemsOptions) =>
  useMemo<DropdownItem[]>(
    () => [
      {
        icon: <Icon icon={FilePenLine} />,
        key: 'create-note',
        label: t('header.actions.newPage'),
        onClick: onCreatePage,
      },
      ...(showCreateFolder
        ? [
            {
              icon: <Icon icon={FolderIcon} />,
              key: 'create-folder',
              label: t('header.actions.newFolder'),
              onClick: onCreateFolder,
            },
          ]
        : []),
      {
        type: 'divider',
      },
      {
        icon: <Icon icon={FileUp} />,
        key: 'upload-file',
        label: t('header.actions.uploadFile'),
        onClick: onOpenFileUpload,
      },
      {
        closeOnClick: false,
        icon: <Icon icon={FolderUp} />,
        key: 'upload-folder',
        label: <label htmlFor={folderUploadInputId}>{t('header.actions.uploadFolder')}</label>,
      },
      {
        type: 'divider',
      },
      {
        children: [
          {
            icon: <Notion />,
            key: 'connect-notion',
            label: 'Notion',
            onClick: onOpenNotionGuide,
          },
        ],
        icon: <Icon icon={Link} />,
        key: 'connect',
        label: t('header.actions.connect'),
        type: 'submenu',
      },
    ],
    [
      folderUploadInputId,
      onCreateFolder,
      onCreatePage,
      onOpenFileUpload,
      onOpenNotionGuide,
      showCreateFolder,
      t,
    ],
  );

export default useAddMenuItems;

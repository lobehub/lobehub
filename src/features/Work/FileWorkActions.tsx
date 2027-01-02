import { ActionIcon, Flexbox } from '@lobehub/ui';
import { DownloadIcon, EyeIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useFileWorkActions } from './useFileWorkActions';

const ACTION_SIZE = { blockSize: 32, size: 16 };

interface FileWorkActionsProps {
  fileId: string;
  name: string;
  onPreview: () => void;
}

/** Download and preview for a file card. Always visible: touch has no hover. */
const FileWorkActions = memo<FileWorkActionsProps>((props) => {
  const { t } = useTranslation('chat');
  const { download, downloading, previewing, togglePreview } = useFileWorkActions(props);

  const downloadLabel = t('workingPanel.works.file.download');
  const previewLabel = t(
    previewing ? 'workingPanel.works.file.closePreview' : 'workingPanel.works.file.preview',
  );

  return (
    // The card around it opens the preview on click.
    <Flexbox horizontal flex={'none'} gap={4} onClick={(event) => event.stopPropagation()}>
      <ActionIcon
        aria-label={downloadLabel}
        icon={DownloadIcon}
        loading={downloading}
        size={ACTION_SIZE}
        title={downloadLabel}
        onClick={() => void download()}
      />
      <ActionIcon
        active={previewing}
        aria-label={previewLabel}
        aria-pressed={previewing}
        icon={EyeIcon}
        size={ACTION_SIZE}
        title={previewLabel}
        onClick={togglePreview}
      />
    </Flexbox>
  );
});

FileWorkActions.displayName = 'FileWorkActions';

export default FileWorkActions;

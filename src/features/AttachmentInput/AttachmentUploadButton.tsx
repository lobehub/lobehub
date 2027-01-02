import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, Upload } from '@lobehub/ui';
import { Paperclip } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

interface AttachmentUploadButtonProps {
  accept?: string;
  blockSize?: number;
  disabled?: boolean;
  onFiles: (files: File[]) => void | Promise<void>;
  size?: number;
  title?: string;
}

const AttachmentUploadButton = memo<AttachmentUploadButtonProps>(
  ({ accept, blockSize, disabled, onFiles, size = ICON_SIZE.md, title }) => {
    const { t } = useTranslation('chat');

    return (
      <Upload
        multiple
        accept={accept}
        disabled={disabled}
        style={{ display: 'inline-flex' }}
        onFiles={(files) => void onFiles(files)}
      >
        <ActionIcon
          disabled={disabled}
          icon={Paperclip}
          size={{ blockSize: blockSize ?? size + 12, size }}
          title={title ?? t('upload.action.tooltip')}
        />
      </Upload>
    );
  },
);

export default AttachmentUploadButton;

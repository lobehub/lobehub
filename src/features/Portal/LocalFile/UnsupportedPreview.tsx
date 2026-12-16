import { Button, Center, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FileIcon from '@/components/FileIcon';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { localFileService } from '@/services/electron/localFileService';

const styles = stylex.create({
  icon: {
    width: '64px',
    height: '64px',
    borderRadius: '14px',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
});

interface UnsupportedPreviewProps {
  filePath: string;
  /** Only a file on this desktop can be handed to the system default app. */
  isLocalFile: boolean;
  oversized?: boolean;
}

const UnsupportedPreview = memo<UnsupportedPreviewProps>(({ filePath, isLocalFile, oversized }) => {
  const { t } = useTranslation('chat');
  const filename = filePath.split(/[/\\]/).at(-1) ?? filePath;

  return (
    <Center gap={16} height={'100%'} width={'100%'}>
      <Center className={stylex.props(styles.icon).className}>
        <FileIcon fileName={filename} size={ICON_DISPLAY_SIZE.md} />
      </Center>
      <Flexbox align={'center'} gap={4}>
        <Text style={{ fontWeight: 500 }}>{filename}</Text>
        <Text type={'secondary'}>
          {t(oversized ? 'workingPanel.localFile.tooLarge' : 'workingPanel.localFile.binary')}
        </Text>
      </Flexbox>
      {isLocalFile && (
        <Button onClick={() => localFileService.openLocalFile({ path: filePath })}>
          {t('workingPanel.localFile.document.openWithDefaultApp')}
        </Button>
      )}
    </Center>
  );
});

UnsupportedPreview.displayName = 'UnsupportedPreview';

export default UnsupportedPreview;

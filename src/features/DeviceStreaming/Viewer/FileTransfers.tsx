import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@lobechat/const/iconSize';
import { formatSize } from '@lobechat/utils/format';
import { ActionIcon, Button, Center, Flexbox, Icon, Progress, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MonitorXIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type FileTransfer,
  isFileSettled,
  type ViewerClient,
  type ViewerSnapshot,
} from './client/ViewerClient';
import { isDesktopValue } from './client/viewerState';
import DropTargetOverlay from './DropTargetOverlay';
import type { PictureGeometry, StagePoint } from './pictureGeometry';
import { useFileDrop } from './useFileDrop';

const styles = stylex.create({
  drop: {
    position: 'absolute',
    inset: '8px',
    zIndex: 4,
    borderColor: cssVar.colorPrimary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'dashed',
    borderWidth: '2px',
    textAlign: 'center',
    pointerEvents: 'none',
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 88%, transparent)`,
    backgroundImage: 'none',
  },
  dropRefused: { borderColor: cssVar.colorBorder },
  list: { overflowY: 'auto', maxHeight: '240px' },
  panel: {
    position: 'absolute',
    insetBlockEnd: '12px',
    insetInlineEnd: '12px',
    zIndex: 3,
    width: '320px',
    maxWidth: 'calc(100% - 24px)',
    padding: '12px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  status: { fontVariantNumeric: 'tabular-nums' },
});

interface FileRowProps {
  deviceName: string;
  ended: boolean;
  file: FileTransfer;
  viewer: ViewerClient;
}

const FileRow = ({ deviceName, ended, file, viewer }: FileRowProps) => {
  const { t } = useTranslation('device');

  const status = () => {
    switch (file.state) {
      case 'queued': {
        return t('streaming.files.queued');
      }
      case 'sending': {
        return t('streaming.files.progress', {
          sent: formatSize(file.sent),
          size: formatSize(file.size),
        });
      }
      case 'done': {
        if (file.placedIn !== undefined)
          return file.placedIn
            ? t('streaming.files.placed', { app: file.placedIn })
            : t('streaming.files.placedUnknown');
        return file.savedAs === file.name
          ? t('streaming.files.done')
          : t('streaming.files.doneRenamed', { name: file.savedAs });
      }
      case 'failed': {
        return t(`streaming.files.failed.${file.reason}`, {
          message:
            file.reason === 'too_large_for_relay' ? formatSize(Number(file.message)) : file.message,
          name: deviceName,
        });
      }
    }
  };

  return (
    <Flexbox gap={4} role={'listitem'}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} title={file.name}>
          {file.name}
        </Text>
        {file.state === 'done' && !ended && (
          <Button size={'small'} type={'text'} onClick={() => viewer.revealFile(file.id)}>
            {t('streaming.files.reveal')}
          </Button>
        )}
        <ActionIcon
          icon={XIcon}
          size={{ blockSize: 24, size: ICON_SIZE.sm }}
          title={t(isFileSettled(file) ? 'streaming.files.dismiss' : 'streaming.files.cancel')}
          onClick={() => viewer.removeFile(file.id)}
        />
      </Flexbox>
      {file.state === 'sending' && (
        <Progress
          percent={file.size === 0 ? 100 : (file.sent / file.size) * 100}
          showInfo={false}
          size={'small'}
        />
      )}
      <Text
        className={stylex.props(styles.status).className}
        fontSize={12}
        type={file.state === 'failed' ? 'danger' : 'secondary'}
      >
        {status()}
      </Text>
    </Flexbox>
  );
};

interface FileTransfersProps {
  deviceName: string;
  onDropped: () => void;
  picture: PictureGeometry;
  snapshot: ViewerSnapshot;
  viewer: ViewerClient;
}

const FileTransfers = ({
  deviceName,
  onDropped,
  picture,
  snapshot,
  viewer,
}: FileTransfersProps) => {
  const { t } = useTranslation('device');
  const { connection, dropTarget, files, streaming } = snapshot;
  const [pointer, setPointer] = useState<StagePoint>();
  const desktop = connection !== 'ended' && isDesktopValue(streaming);
  const failedFirst = files.toSorted(
    (a, b) => Number(b.state === 'failed') - Number(a.state === 'failed'),
  );

  const dragging = useFileDrop(
    (dropped, at) => {
      if (!desktop) return;
      // Let go on the picture: into whatever is there. Elsewhere (the margins): only to Downloads.
      viewer.sendFiles(dropped, picture.locate(at));
      onDropped();
    },
    (at) => {
      setPointer(at && picture.toStage(at));
      viewer.hoverDrop(at && desktop ? picture.locate(at) : undefined);
    },
  );

  return (
    <>
      {dragging && desktop && (
        <DropTargetOverlay
          deviceName={deviceName}
          picture={picture}
          pointer={pointer}
          target={dropTarget}
        />
      )}
      {dragging && connection !== 'ended' && !desktop && (
        <Center gap={8} {...stylex.props(styles.drop, styles.dropRefused)}>
          <Icon
            icon={MonitorXIcon}
            size={ICON_DISPLAY_SIZE.xs}
            style={{ color: cssVar.colorTextTertiary }}
          />
          <Text weight={600}>{t('streaming.files.dropRefused')}</Text>
        </Center>
      )}
      {files.length > 0 && (
        <Flexbox gap={12} {...stylex.props(styles.panel)}>
          <Flexbox horizontal align={'center'} justify={'space-between'}>
            <Text weight={600}>{t('streaming.files.title')}</Text>
            {files.filter(isFileSettled).length > 1 && (
              <Button size={'small'} type={'text'} onClick={() => viewer.clearSettledFiles()}>
                {t('streaming.files.clear')}
              </Button>
            )}
          </Flexbox>
          <Flexbox gap={12} role={'list'} {...stylex.props(styles.list)}>
            {failedFirst.map((file) => (
              <FileRow
                deviceName={deviceName}
                ended={connection === 'ended'}
                file={file}
                key={file.id}
                viewer={viewer}
              />
            ))}
          </Flexbox>
        </Flexbox>
      )}
    </>
  );
};

export default FileTransfers;

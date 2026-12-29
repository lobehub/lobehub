'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import StreamViewer from '@/features/DeviceStreaming/Viewer';
import {
  DISPLAY_SOURCE,
  streamWindowTitle,
} from '@/features/DeviceStreaming/Viewer/client/viewerState';
import {
  readViewerParams,
  useViewerClient,
} from '@/features/DeviceStreaming/Viewer/useViewerClient';
import WindowTitleBar from '@/features/Electron/titlebar/WindowTitleBar';
import { removeStaticLoadingScreen } from '@/spa/loadingScreen';

/** Device streaming viewer window, opened by the desktop main process for one session. */
const StreamViewerPage = () => {
  const { t } = useTranslation('device');
  const { snapshot, viewer } = useViewerClient();
  const [{ deviceId, name, probe }] = useState(readViewerParams);

  const windowTitle = streamWindowTitle(snapshot);
  const title = windowTitle ?? name;
  const barTitle = snapshot.streaming === DISPLAY_SOURCE ? name : windowTitle;

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(removeStaticLoadingScreen, []);

  return (
    <StreamViewer
      close={{ label: t('streaming.ended.close'), onClose: () => window.close() }}
      deviceId={deviceId}
      name={name}
      probe={probe}
      snapshot={snapshot}
      viewer={viewer}
      renderTitleBar={({ actions, picker }) => (
        <WindowTitleBar actions={actions}>
          <Flexbox horizontal align="center" gap={8} style={{ minWidth: 0 }}>
            {picker}
            {barTitle && (
              <Text ellipsis style={{ minWidth: 0 }} title={barTitle} type="secondary">
                {barTitle}
              </Text>
            )}
          </Flexbox>
        </WindowTitleBar>
      )}
    />
  );
};

export default StreamViewerPage;

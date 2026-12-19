'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import StreamViewer from '@/features/DeviceStreaming/Viewer';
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
<<<<<<< HEAD
  const [{ deviceId, name, probe }] = useState(readViewerParams);
=======
  const [{ name, probe }] = useState(readViewerParams);
>>>>>>> origin/main

  useEffect(() => {
    if (name) document.title = name;
  }, [name]);

  useEffect(removeStaticLoadingScreen, []);

  return (
    <StreamViewer
      close={{ label: t('streaming.ended.close'), onClose: () => window.close() }}
<<<<<<< HEAD
      deviceId={deviceId}
=======
>>>>>>> origin/main
      name={name}
      probe={probe}
      snapshot={snapshot}
      viewer={viewer}
      renderTitleBar={({ actions, picker }) => (
        <WindowTitleBar actions={actions}>{picker}</WindowTitleBar>
      )}
    />
  );
};

export default StreamViewerPage;

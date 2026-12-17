'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import StreamViewer from '@/features/DeviceStreaming/Viewer';
import {
  readViewerParams,
  useViewerClient,
} from '@/features/DeviceStreaming/Viewer/useViewerClient';
import { removeStaticLoadingScreen } from '@/spa/loadingScreen';

import PopupTitleBar from '../(popup)/_layout/TitleBar';

/** Device streaming viewer window, opened by the desktop main process for one session. */
const StreamViewerPage = () => {
  const { t } = useTranslation('device');
  const { snapshot, viewer } = useViewerClient();
  const [{ name, probe }] = useState(readViewerParams);

  useEffect(() => {
    if (name) document.title = name;
  }, [name]);

  useEffect(removeStaticLoadingScreen, []);

  return (
    <StreamViewer
      close={{ label: t('streaming.ended.close'), onClose: () => window.close() }}
      name={name}
      probe={probe}
      snapshot={snapshot}
      viewer={viewer}
      renderTitleBar={({ actions, picker }) => (
        <PopupTitleBar actions={actions}>{picker}</PopupTitleBar>
      )}
    />
  );
};

export default StreamViewerPage;

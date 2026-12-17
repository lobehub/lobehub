'use client';

import StreamViewer from '@/features/DeviceStreaming/Viewer';

import PopupTitleBar from '../_layout/TitleBar';

/** Device streaming viewer window, opened by the desktop main process for one session. */
const StreamViewerPage = () => (
  <StreamViewer
    renderTitleBar={({ actions, picker }) => (
      <PopupTitleBar actions={actions}>{picker}</PopupTitleBar>
    )}
  />
);

export default StreamViewerPage;

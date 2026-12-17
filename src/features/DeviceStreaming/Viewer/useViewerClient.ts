import { toast } from '@lobehub/ui';
import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { type ClipboardNotice, ViewerClient } from './client/ViewerClient';

let client: ViewerClient | undefined;
let clipboardNotice: (notice: ClipboardNotice, detail?: string) => void = () => {};

/** The window's query, set by the main process when it opened the viewer. */
export const readViewerParams = () => {
  const params = new URLSearchParams(location.search);
  return {
    /** The streamed device's name. */
    name: params.get('name') ?? '',
    preferredUdid: params.get('udid') ?? undefined,
    probe: params.has('probe'),
    viewerName: params.get('viewer') ?? 'LobeHub Desktop',
  };
};

/**
 * One viewer window streams one session, and its MessagePort is handed over once, so the client
 * lives as long as the page: React remounts (StrictMode, HMR) reuse it rather than reconnecting.
 */
const getClient = () => {
  if (!client) {
    const params = readViewerParams();
    client = new ViewerClient({
      onClipboardNotice: (notice, detail) => clipboardNotice(notice, detail),
      preferredUdid: params.preferredUdid,
      probe: params.probe,
      viewerName: params.viewerName,
    });
  }
  return client;
};

const NOTICE_TONE: Record<ClipboardNotice, 'error' | 'info' | 'success'> = {
  empty: 'info',
  failed: 'error',
  fetchedImage: 'success',
  fetchedText: 'success',
  localEmpty: 'info',
  readFailed: 'error',
  sent: 'success',
  writeFailed: 'error',
};

export const useViewerClient = () => {
  const { t } = useTranslation('device');
  const viewer = getClient();
  const snapshot = useSyncExternalStore(viewer.subscribe, viewer.getSnapshot);

  useEffect(() => {
    clipboardNotice = (notice, detail) => {
      toast[NOTICE_TONE[notice]](t(`streaming.clipboard.${notice}`, { detail }));
    };
    viewer.connect();
  }, [viewer, t]);

  return { snapshot, viewer };
};

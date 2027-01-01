import { toast } from '@lobehub/ui';
import type { TFunction } from 'i18next';
import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';
import { getPlatform, isMacOS } from '@/utils/platform';

import { clipboardSyncPreference } from './client/clipboardSyncPreference';
import { viewerKeyboard } from './client/keyMapping';
import { modifierModePreference } from './client/modifierModePreference';
import { qualityPreference } from './client/qualityPreference';
import { type ClipboardNotice, ViewerClient } from './client/ViewerClient';

let client: ViewerClient | undefined;
let clipboardNotice: (notice: ClipboardNotice, detail?: string) => void = () => {};

/** The window's query, set by the main process when it opened the viewer. */
export const readViewerParams = () => {
  const params = new URLSearchParams(location.search);
  return {
    deviceId: params.get('device') ?? undefined,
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
      clipboardSync:
        params.deviceId && isMacOS() ? clipboardSyncPreference(params.deviceId) : undefined,
      keyboard: viewerKeyboard(getPlatform()),
      modifierMode: modifierModePreference(),
      onClipboardNotice: (notice, detail) => clipboardNotice(notice, detail),
      onSourceSize: (size) =>
        void electronStreamingService
          .fitViewerWindow({ ...size, chromeHeight: client?.chromeHeight() ?? 0 })
          .catch(() => {}),
      preferredUdid: params.preferredUdid,
      probe: params.probe,
      quality: params.deviceId ? qualityPreference(params.deviceId) : undefined,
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
  syncFailed: 'error',
  syncOutdated: 'info',
  syncTooLarge: 'info',
  writeFailed: 'error',
};

export const toastClipboardNotice = (
  t: TFunction<'device'>,
  notice: ClipboardNotice,
  detail?: string,
) => {
  toast[NOTICE_TONE[notice]](t(`streaming.clipboard.${notice}`, { detail }));
};

export const useViewerSnapshot = (viewer: ViewerClient) =>
  useSyncExternalStore(viewer.subscribe, viewer.getSnapshot);

/** The viewer window's client, joined to the session the main process opened the window for. */
export const useViewerClient = () => {
  const { t } = useTranslation('device');
  const viewer = getClient();
  const snapshot = useViewerSnapshot(viewer);

  useEffect(() => {
    clipboardNotice = (notice, detail) => toastClipboardNotice(t, notice, detail);
    viewer.connect();
  }, [viewer, t]);

  return { snapshot, viewer };
};

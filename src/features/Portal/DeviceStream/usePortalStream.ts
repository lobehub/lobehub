import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useRelayOnly } from '@/features/DeviceStreaming/useRelayOnly';
import { qualityPreference } from '@/features/DeviceStreaming/Viewer/client/qualityPreference';
import { ViewerClient } from '@/features/DeviceStreaming/Viewer/client/ViewerClient';
import { toastClipboardNotice } from '@/features/DeviceStreaming/Viewer/useViewerClient';
import { electronStreamingService } from '@/services/electron/streaming';
import { useElectronStore } from '@/store/electron';

/**
 * A session streaming `deviceId` (this Mac when absent) into this page for as long as the caller is
 * mounted and `enabled`. A new session starts when the device or preferred Simulator changes; the
 * old one ends.
 */
export const usePortalStream = (options: {
  deviceId?: string;
  enabled: boolean;
  preferredUdid?: string;
}) => {
  const { deviceId, enabled, preferredUdid } = options;
  const { t } = useTranslation('device');
  const tRef = useRef(t);
  tRef.current = t;
  const viewerName = useElectronStore((s) => s.gatewayDeviceInfo?.hostname) || 'LobeHub Desktop';
  const viewerNameRef = useRef(viewerName);
  viewerNameRef.current = viewerName;
  // This Mac's own Simulators never leave it, so there is no relay to force.
  const relayOnly = useRelayOnly() && !!deviceId;
  const [state, setState] = useState<{ error?: string; viewer?: ViewerClient }>({});

  useEffect(() => {
    let cancelled = false;
    let viewer: ViewerClient | undefined;
    let sessionId: string | undefined;
    setState({});
    if (!enabled) return;

    electronStreamingService.openStreamPortal({ deviceId, relayOnly }).then(
      (result) => {
        sessionId = result.sessionId;
        if (cancelled) {
          void electronStreamingService.closeStreamPortal(result.sessionId).catch(() => {});
          return;
        }
        viewer = new ViewerClient({
          onClipboardNotice: (notice, detail) => toastClipboardNotice(tRef.current, notice, detail),
          preferredUdid,
          probe: false,
          quality: deviceId ? qualityPreference(deviceId) : undefined,
          simulatorsOnly: true,
          viewerName: viewerNameRef.current,
        });
        viewer.connect();
        setState({ viewer });
      },
      (error: Error) => {
        if (!cancelled) setState({ error: error.message });
      },
    );

    return () => {
      cancelled = true;
      viewer?.dispose();
      if (sessionId) void electronStreamingService.closeStreamPortal(sessionId).catch(() => {});
    };
  }, [deviceId, enabled, preferredUdid, relayOnly]);

  return state;
};

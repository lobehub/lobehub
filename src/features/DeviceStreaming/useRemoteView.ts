import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';
import { useChatStore } from '@/store/chat';
import { useElectronStore } from '@/store/electron';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { remoteViewMode } from './remoteViewVisibility';
import { showTurnOnGuide } from './TurnOnGuide';
import { useRelayOnly } from './useRelayOnly';

/**
 * The "Remote view" entry for a device: shown in the desktop app for another Mac of this account
 * that can be streamed now. `open` starts a session in its own viewer window.
 */
export const useRemoteView = (device: DeviceListItem | undefined) => {
  const { t } = useTranslation('device');
  const useFetchDeviceInfo = useElectronStore((s) => s.useFetchGatewayDeviceInfo);
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const openDeviceStream = useChatStore((s) => s.openDeviceStream);
  const relayOnly = useRelayOnly();
  useFetchDeviceInfo();

  const labEnabled = useUserStore(labPreferSelectors.enableDeviceStreaming);
  const cloud = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const mode = remoteViewMode({ cloud, currentDeviceId, device, isDesktop, labEnabled });
  const visible = mode !== undefined;

  const open = useCallback(async () => {
    if (!device) return;
    // A Windows PC with remote control off: say how to turn it on there.
    if (mode === 'turnOn') {
      showTurnOnGuide(device.friendlyName || device.hostname || device.deviceId);
      return;
    }
    // It serves the Windows user who turned it on, and someone else is signed in there now.
    if (mode === 'otherUser') {
      toast.info(
        t('streaming.remoteControl.otherUser', {
          name: device.friendlyName || device.hostname || device.deviceId,
        }),
      );
      return;
    }
    try {
      await electronStreamingService.openStreamViewer({
        deviceId: device.deviceId,
        deviceName: device.friendlyName || device.hostname || undefined,
        relayOnly,
      });
    } catch (error) {
      toast.error(t('streaming.openFailed', { message: (error as Error).message }));
    }
  }, [device, mode, relayOnly, t]);

  /** Streams the device's Simulators into the Portal beside the conversation. */
  const openInPortal = useCallback(() => {
    if (!device) return;
    openDeviceStream({
      deviceId: device.deviceId,
      deviceName: device.friendlyName || device.hostname || undefined,
    });
  }, [device, openDeviceStream]);

  /**
   * `needsTurnOn`: `open` explains why nothing streams (remote control is off, or another Windows
   * user is at that PC) instead of opening a viewer.
   */
  return { needsTurnOn: mode === 'turnOn' || mode === 'otherUser', open, openInPortal, visible };
};

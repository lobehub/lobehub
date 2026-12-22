import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';
import { useChatStore } from '@/store/chat';
import { useElectronStore } from '@/store/electron';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { isRemoteViewAvailable } from './remoteViewVisibility';

/**
 * The "Remote view" entry for a device: shown in the desktop app for another Mac of this account
 * that can be streamed now. `open` starts a session in its own viewer window.
 */
export const useRemoteView = (device: DeviceListItem | undefined) => {
  const { t } = useTranslation('device');
  const useFetchDeviceInfo = useElectronStore((s) => s.useFetchGatewayDeviceInfo);
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const openDeviceStream = useChatStore((s) => s.openDeviceStream);
  useFetchDeviceInfo();

  const labEnabled = useUserStore(labPreferSelectors.enableDeviceStreaming);
  const visible = isRemoteViewAvailable({ currentDeviceId, device, isDesktop, labEnabled });

  const open = useCallback(async () => {
    if (!device) return;
    try {
      await electronStreamingService.openStreamViewer({
        deviceId: device.deviceId,
        deviceName: device.friendlyName || device.hostname || undefined,
      });
    } catch (error) {
      toast.error(t('streaming.openFailed', { message: (error as Error).message }));
    }
  }, [device, t]);

  /** Streams the device's Simulators into the Portal beside the conversation. */
  const openInPortal = useCallback(() => {
    if (!device) return;
    openDeviceStream({
      deviceId: device.deviceId,
      deviceName: device.friendlyName || device.hostname || undefined,
    });
  }, [device, openDeviceStream]);

  return { open, openInPortal, visible };
};

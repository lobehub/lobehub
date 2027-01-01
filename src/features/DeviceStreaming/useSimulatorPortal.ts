import type { DeviceListItem } from '@lobechat/types';
import { isMacOS } from '@lobechat/utils';
import { useCallback } from 'react';

import { useChatStore } from '@/store/chat';
import { useElectronStore } from '@/store/electron';

import { useRemoteView } from './useRemoteView';

/**
 * Opens the Simulators of the machine a topic runs on in the Portal: this Mac's directly, another
 * Mac's over Device Gateway.
 */
export const useSimulatorPortal = (options: {
  device: DeviceListItem | undefined;
  isThisDevice: boolean;
}) => {
  const { device, isThisDevice } = options;
  const remoteView = useRemoteView(isThisDevice ? undefined : device);
  const hostname = useElectronStore((s) => s.gatewayDeviceInfo?.hostname);
  const openDeviceStream = useChatStore((s) => s.openDeviceStream);
  const local = isThisDevice && isMacOS();

  const openLocal = useCallback(
    () => openDeviceStream({ deviceName: hostname }),
    [hostname, openDeviceStream],
  );

  return {
    open: local ? openLocal : remoteView.openInPortal,
    // A PC that still has to turn remote control on has no Simulators to show.
    visible: local || (remoteView.visible && !remoteView.needsTurnOn),
  };
};

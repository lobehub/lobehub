import { isDesktop } from '@lobechat/const';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';

import { useClientDataSWR } from '@/libs/swr';
import { electronStreamingService } from '@/services/electron/streaming';

const KEY = ['streaming/pairingStatus'];

/**
 * Which devices are paired for unattended access, both ways: `viewers` may view this computer
 * without anyone here, `hosts` are computers this device may view that way. Refreshed whenever a
 * pairing of this device finishes.
 */
export const usePairingStatus = () => {
  const swr = useClientDataSWR(isDesktop ? KEY : null, () =>
    electronStreamingService.getPairingStatus(),
  );
  useWatchBroadcast('streamPairingChanged', ({ stage }) => {
    if (stage === 'paired') void swr.mutate();
  });
  return swr;
};

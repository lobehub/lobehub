import { useClientDataSWR } from '@/libs/swr';
import { electronStreamingService, type RemoteControlStatus } from '@/services/electron/streaming';

export const REMOTE_CONTROL_STATUS_KEY = ['streaming/remoteControlStatus'];

/** This PC's remote control service, read from the desktop app; `supported` is false off Windows. */
export const useRemoteControlStatus = () =>
  useClientDataSWR<RemoteControlStatus>(REMOTE_CONTROL_STATUS_KEY, () =>
    electronStreamingService.getRemoteControlStatus(),
  );

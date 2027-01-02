import { isDesktop } from '@lobechat/const';
import { isMacOS } from '@lobechat/utils/platform';

import { useClientDataSWR } from '@/libs/swr';
import { electronStreamingService } from '@/services/electron/streaming';

const REMOTE_APP_STATUS_KEY = ['streaming/remoteAppStatus'];

/**
 * Whether this desktop app ships LobeHub Remote (macOS only). A desktop shell older than this page
 * has no such call: it answers as not shipped, so the entry stays hidden instead of failing.
 */
export const useRemoteAppAvailable = (): boolean => {
  const { data } = useClientDataSWR(isDesktop && isMacOS() ? REMOTE_APP_STATUS_KEY : null, () =>
    electronStreamingService.getRemoteAppStatus().catch(() => ({ available: false })),
  );
  return !!data?.available;
};

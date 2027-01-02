import useSWR from 'swr';

import { deviceKeyService } from '@/services/deviceKey';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

/** The account's master key, encrypted for each device that has it, and the ways to recover it. */
export const useMasterKeyShares = (enabled = true) => {
  const userId = useUserStore(userProfileSelectors.userId);
  return useSWR(
    userId && enabled ? ['advanced-security-master-key', userId] : null,
    deviceKeyService.getMasterKey,
    { shouldRetryOnError: false },
  );
};

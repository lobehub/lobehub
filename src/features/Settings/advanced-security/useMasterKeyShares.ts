import useSWR from 'swr';

import { deviceKeyService } from '@/services/deviceKey';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

/** The account's master key, encrypted for each device that has it. */
export const useMasterKeyShares = () => {
  const userId = useUserStore(userProfileSelectors.userId);
  return useSWR(
    userId ? ['advanced-security-master-key', userId] : null,
    deviceKeyService.getMasterKey,
    { shouldRetryOnError: false },
  );
};

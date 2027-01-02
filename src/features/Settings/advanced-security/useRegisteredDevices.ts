import useSWR from 'swr';

import { deviceKeyService } from '@/services/deviceKey';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

/** The devices registered with the account. Refetched on focus: other devices change them. */
export const useRegisteredDevices = () => {
  const userId = useUserStore(userProfileSelectors.userId);
  return useSWR(
    userId ? ['advanced-security-registered-devices', userId] : null,
    deviceKeyService.list,
    { shouldRetryOnError: false },
  );
};

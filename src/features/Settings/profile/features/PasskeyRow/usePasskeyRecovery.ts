import { useAdvancedSecurityFeature } from '@/features/Settings/advanced-security/useAdvancedSecurityFeature';
import { useMasterKeyShares } from '@/features/Settings/advanced-security/useMasterKeyShares';
import { deviceKeyService } from '@/services/deviceKey';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

/** Which passkeys can recover the master key of advanced security. None where that is not used. */
export const usePasskeyRecovery = () => {
  const { enabled } = useAdvancedSecurityFeature();
  const available = useServerConfigStore(serverConfigSelectors.enableGoApi);
  const active = enabled && available;
  const { data, mutate } = useMasterKeyShares(active);

  return {
    has: (credentialId: string) =>
      !!data?.recoveryMethods.some(({ id, kind }) => kind === 'passkey' && id === credentialId),
    remove: async (credentialId: string) => {
      if (!active) return;
      // Without looking at the list, which may not have loaded.
      await deviceKeyService.removeRecovery('passkey', credentialId);
      await mutate();
    },
  };
};

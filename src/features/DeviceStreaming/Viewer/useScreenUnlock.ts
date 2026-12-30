import { toast } from '@lobehub/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deviceUnlockVault } from '@/services/deviceUnlockVault';

import type { UnlockOutcome, ViewerClient, ViewerSnapshot } from './client/ViewerClient';
import { isDesktopValue } from './client/viewerState';

export type UnlockFailure = Extract<UnlockOutcome, 'not_allowed' | 'still_locked'>;

interface ScreenUnlockOptions {
  deviceId?: string;
  deviceName: string;
  snapshot: ViewerSnapshot;
  viewer: ViewerClient;
}

export const useScreenUnlock = ({
  deviceId,
  deviceName,
  snapshot,
  viewer,
}: ScreenUnlockOptions) => {
  const { t } = useTranslation('device');
  const locked =
    snapshot.screenLocked && isDesktopValue(snapshot.streaming) && snapshot.connection !== 'ended';
  const [usingVault, setUsingVault] = useState(false);
  const [vaultStale, setVaultStale] = useState(false);
  const [failure, setFailure] = useState<UnlockFailure>();
  // One try with the saved password per time the Mac locks; a wrong one is not retried.
  const vaultTried = useRef(false);

  useEffect(() => {
    if (!locked) {
      vaultTried.current = false;
      setVaultStale(false);
      setFailure(undefined);
      return;
    }
    if (!deviceId || vaultTried.current) return;
    vaultTried.current = true;
    setUsingVault(true);
    void (async () => {
      const password = await deviceUnlockVault.read(deviceId).catch(() => undefined);
      const outcome = password ? await viewer.unlock(password) : undefined;
      setUsingVault(false);
      if (outcome === 'still_locked') setVaultStale(true);
      if (outcome === 'not_allowed') setFailure('not_allowed');
    })();
  }, [deviceId, locked, viewer]);

  const submit = async (password: string, remember: boolean) => {
    setFailure(undefined);
    const outcome = await viewer.unlock(password);
    if (outcome === 'still_locked' || outcome === 'not_allowed') {
      setFailure(outcome);
      return false;
    }
    if (outcome !== 'unlocked' || !remember || !deviceId) return outcome === 'unlocked';
    try {
      await deviceUnlockVault.save(
        deviceId,
        t('streaming.unlock.vaultName', { name: deviceName }),
        password,
      );
      toast.success(t('streaming.unlock.saved'));
    } catch {
      toast.error(t('streaming.unlock.saveFailed'));
    }
    return true;
  };

  return { failure, locked, submit, usingVault, vaultStale };
};

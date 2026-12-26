import { useCallback, useState } from 'react';

/**
 * Tracks whether the remote icon for `key` failed to load. Keyed so a reused
 * component (a virtualized row showing another file) tries the remote icon again.
 */
export const useIconLoadFallback = (key: string) => {
  const [failedKey, setFailedKey] = useState<string>();
  const onError = useCallback(() => setFailedKey(key), [key]);

  return { failed: failedKey === key, onError };
};

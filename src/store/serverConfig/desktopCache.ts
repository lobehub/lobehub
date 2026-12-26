import { isRecord } from '@lobechat/utils/object';

import { AppLocalStorage } from '@/libs/replica/storage';
import { type GlobalRuntimeConfig } from '@/types/serverConfig';

/**
 * The runtime config (`getGlobalConfig`) desktop's last launch fetched, so the
 * next one opens the app from it while the request runs; the response replaces
 * it. Keyed by user because feature flags are evaluated per user. The web needs
 * none of this: its server renders the config into the page.
 */
const storage = new AppLocalStorage<GlobalRuntimeConfig>({
  namespace: 'lobehub:runtime-config:v1',
});
const rowKey = (userId: string) => ({ queryKey: 'runtime', scope: userId });

export const readCachedRuntimeConfig = (
  userId: string | undefined,
): GlobalRuntimeConfig | undefined => {
  if (!userId) return undefined;

  const data: unknown = storage.getSync(rowKey(userId))?.data;
  return isRecord(data) && isRecord(data.serverConfig) && isRecord(data.serverFeatureFlags)
    ? (data as unknown as GlobalRuntimeConfig)
    : undefined;
};

/** Best-effort: a failed write only costs the next launch its head start. */
export const writeCachedRuntimeConfig = async (
  userId: string | undefined,
  data: GlobalRuntimeConfig,
): Promise<void> => {
  if (!userId) return;
  await storage.set(rowKey(userId), { data, updatedAt: Date.now() }).catch((error) => {
    console.error('[runtimeConfigCache] failed to persist the runtime config', error);
  });
};

export const clearCachedRuntimeConfig = async (userId: string | undefined): Promise<void> => {
  if (!userId) return;
  await storage.remove(rowKey(userId)).catch((error) => {
    console.error('[runtimeConfigCache] failed to clear the runtime config', error);
  });
};

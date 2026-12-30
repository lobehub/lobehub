import { isDesktop } from '@lobechat/const';
import { type SWRResponse } from 'swr';

import { useOnlyFetchOnceSWR } from '@/libs/swr';
import { serverConfigKeys } from '@/libs/swr/keys';
import { globalService } from '@/services/global';
import { type StoreSetter } from '@/store/types';
import { type GlobalRuntimeConfig } from '@/types/serverConfig';

import { writeCachedRuntimeConfig } from './desktopCache';
import { type ServerConfigStore } from './store';

const CLOUD_DESKTOP_BUSINESS_FEATURES_FLAG = '__LOBECLOUD_DESKTOP_BUSINESS_FEATURES__';

const setDesktopBusinessFeaturesFlag = (enableBusinessFeatures: boolean | undefined) => {
  (globalThis as unknown as Record<string, boolean | undefined>)[
    CLOUD_DESKTOP_BUSINESS_FEATURES_FLAG
  ] = Boolean(enableBusinessFeatures);
};

/**
 * The store fields a runtime config answers (also the initial state when the
 * server rendered it into the page); records the desktop business flag too.
 */
export const applyRuntimeConfig = (data: GlobalRuntimeConfig): Partial<ServerConfigStore> => {
  setDesktopBusinessFeaturesFlag(data.serverConfig.enableBusinessFeatures);

  return {
    billboard: data.billboard ?? null,
    canAccessDevDock: data.serverFeatureFlags.enableDevDock === true,
    featureFlags: data.serverFeatureFlags,
    serverConfig: data.serverConfig,
    serverConfigInit: true,
    serverConfigLoaded: true,
  };
};

type Setter = StoreSetter<ServerConfigStore>;
export const createServerConfigSlice = (
  set: Setter,
  get: () => ServerConfigStore,
  _api?: unknown,
) => new ServerConfigActionImpl(set, get, _api);

export class ServerConfigActionImpl {
  readonly #set: Setter;

  constructor(set: Setter, get: () => ServerConfigStore, _api?: unknown) {
    void _api;
    this.#set = set;
    void get;
  }

  /**
   * @param userId The signed-in user the config is fetched for. Desktop caches
   * the response under it for the next launch (`readCachedRuntimeConfig`).
   */
  useInitServerConfig = (userId?: string): SWRResponse<GlobalRuntimeConfig> => {
    return useOnlyFetchOnceSWR<GlobalRuntimeConfig>(
      serverConfigKeys.get,
      () => globalService.getGlobalConfig(),
      {
        onError: () => {
          setDesktopBusinessFeaturesFlag(false);
          this.#set({ serverConfigInit: true }, false, 'initServerConfigFallback');
        },
        onSuccess: (data) => {
          this.#set(applyRuntimeConfig(data), false, 'initServerConfig');
          if (isDesktop) void writeCachedRuntimeConfig(userId, data);
        },
      },
    );
  };
}

export type ServerConfigAction = Pick<ServerConfigActionImpl, keyof ServerConfigActionImpl>;

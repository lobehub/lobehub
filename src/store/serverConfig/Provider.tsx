'use client';

import { type ReactNode } from 'react';
import { memo } from 'react';

import { type IFeatureFlags } from '@/config/featureFlags';
import { mapFeatureFlagsEnvToState } from '@/config/featureFlags';
import { type GlobalRuntimeConfig, type GlobalServerConfig } from '@/types/serverConfig';

import { applyRuntimeConfig } from './action';
import { createServerConfigStore, Provider } from './store';

interface GlobalStoreProviderProps {
  children: ReactNode;
  featureFlags?: Partial<IFeatureFlags>;
  isMobile?: boolean;
  /**
   * The signed-in user's runtime config rendered into the page: the store
   * starts initialized with it instead of waiting for `getGlobalConfig()`.
   */
  runtimeConfig?: GlobalRuntimeConfig;
  segmentVariants?: string;
  serverConfig?: GlobalServerConfig;
}

export const ServerConfigStoreProvider = memo<GlobalStoreProviderProps>(
  ({ children, featureFlags, serverConfig, isMobile, runtimeConfig, segmentVariants }) => {
    const mappedFeatureFlags = featureFlags ? mapFeatureFlagsEnvToState(featureFlags) : undefined;

    return (
      <Provider
        createStore={() =>
          createServerConfigStore({
            canAccessDevDock: mappedFeatureFlags?.enableDevDock === true,
            featureFlags: mappedFeatureFlags,
            isMobile,
            segmentVariants,
            serverConfig,
            ...(runtimeConfig && applyRuntimeConfig(runtimeConfig)),
          })
        }
      >
        {children}
      </Provider>
    );
  },
);

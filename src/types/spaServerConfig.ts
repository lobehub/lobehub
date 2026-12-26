import type { IFeatureFlags } from '@/config/featureFlags';
import type { GlobalRuntimeConfig, GlobalServerConfig } from '@/types/serverConfig';
import type { UserInitializationState } from '@/types/user';

export interface AnalyticsConfig {
  clarity?: { projectId: string };
  desktop?: { baseUrl: string; projectId: string };
  google?: { measurementId: string };
  plausible?: { domain: string; scriptBaseUrl: string };
  posthog?: { debug: boolean; host: string; key: string };
  reactScan?: { apiKey: string };
  umami?: { scriptUrl: string; websiteId: string };
  xAds?: {
    eventIds?: Record<string, string | undefined>;
    pixelId: string;
    purchaseEventId?: string;
  };
}

export interface SPAClientEnv {
  marketBaseUrl?: string;
  marketSkillInstallBaseUrl?: string;
  pyodideIndexUrl?: string;
  pyodidePipIndexUrl?: string;
  s3FilePath?: string;
}

export interface AuthSPAServerConfig {
  analyticsConfig: AnalyticsConfig;
  config: GlobalServerConfig;
  enableOIDC: boolean;
  featureFlags: Partial<IFeatureFlags>;
  globalCDN?: boolean;
}

export interface SPAServerConfig {
  analyticsConfig: AnalyticsConfig;
  clientEnv: SPAClientEnv;
  config: GlobalServerConfig;
  featureFlags: Partial<IFeatureFlags>;
  isMobile: boolean;
}

export type MainSPAConfig = Omit<SPAServerConfig, 'isMobile'>;

/**
 * Signed-in user's data rendered into the main SPA shell, so the first render
 * does not wait for the session check, `getUserState()` and `getGlobalConfig()`.
 */
export interface SPABootstrap {
  globalConfig: GlobalRuntimeConfig;
  userState: UserInitializationState & { userId: string };
}

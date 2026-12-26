import { getServerFeatureFlagsValue } from '@/config/featureFlags';
import { appEnv } from '@/envs/app';
import { fileEnv } from '@/envs/file';
import { pythonEnv } from '@/envs/python';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { type MainSPAConfig, type SPAClientEnv } from '@/types/spaServerConfig';

import { buildAnalyticsConfig } from './analytics';

export const buildSpaClientEnv = (): SPAClientEnv => ({
  marketBaseUrl: appEnv.MARKET_BASE_URL,
  marketSkillInstallBaseUrl: appEnv.MARKET_SKILL_INSTALL_BASE_URL,
  pyodideIndexUrl: pythonEnv.NEXT_PUBLIC_PYODIDE_INDEX_URL,
  pyodidePipIndexUrl: pythonEnv.NEXT_PUBLIC_PYODIDE_PIP_INDEX_URL,
  s3FilePath: fileEnv.NEXT_PUBLIC_S3_FILE_PATH,
});

export const buildMainSpaConfig = async (): Promise<MainSPAConfig> => ({
  analyticsConfig: buildAnalyticsConfig({ desktop: true }),
  clientEnv: buildSpaClientEnv(),
  config: await getServerGlobalConfig(),
  featureFlags: getServerFeatureFlagsValue(),
});

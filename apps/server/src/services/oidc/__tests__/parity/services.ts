import { exportJWK, generateKeyPair } from 'jose';

import { TOKEN_TYPES } from '@/libs/oidc-provider/issueToken';

import { openDatabase } from './database';
import { buildGoService, freePort, startGoService } from './goService';
import { startMainService } from './mainService';

export const APP_URL = 'https://lobehub.test';
/** The domain of the OIDC service itself. */
export const DIRECT_URL = 'https://id.test';

export const SERVICE_TOKEN = 'main-service-credential-of-32-characters';
const HOST_TOKEN = 'oidc-service-credential-of-32-characters';

/** Starts the Go service, and the main service that uses it, on a database of their own. */
export const startServices = async (
  serverUrl: string,
  name: string,
  extra: Record<string, string> = {},
  /** Which build of the Go service to start, and settings that only this one gets. */
  { goEnv, goModule }: { goEnv?: Record<string, string>; goModule?: string } = {},
) => {
  const database = await openDatabase(serverUrl, `oidc_parity_${name.replaceAll(/\W+/g, '_')}`);
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), alg: 'RS256', kid: 'key-1', use: 'sig' };
  const env = {
    APP_URL,
    AUTH_SECRET: 'x'.repeat(32),
    JWKS_KEY: JSON.stringify({ keys: [jwk] }),
    KEY_VAULTS_SECRET: Buffer.alloc(32, 7).toString('base64'),
    OIDC_ENABLE_API_SCOPES: '1',
    OIDC_ENABLE_CLIENT_CREDENTIALS: '1',
    OIDC_ENABLE_DYNAMIC_REGISTRATION: '1',
    ...extra,
  };
  const port = await freePort();
  const main = await startMainService(database.db, {
    ...env,
    OIDC_SERVICE_HOST_TOKEN: HOST_TOKEN,
    OIDC_SERVICE_TOKEN: SERVICE_TOKEN,
    OIDC_SERVICE_TOKEN_TYPES: Object.keys(TOKEN_TYPES).join(','),
    OIDC_SERVICE_URL: `http://127.0.0.1:${port}`,
  });
  const publicPort = await freePort();
  const go = await startGoService(buildGoService(goModule), port, {
    ...env,
    DATABASE_URL: database.serviceUrl,
    OIDC_HOST_TOKEN: HOST_TOKEN,
    OIDC_HOST_URL: `${main.origin}/api/oidc-host`,
    OIDC_PUBLIC_ADDR: `127.0.0.1:${publicPort}`,
    OIDC_PUBLIC_URL: DIRECT_URL,
    OIDC_SERVICE_TOKENS: `lobehub=${SERVICE_TOKEN}`,
    ...goEnv,
  });

  return {
    database,
    /** The settings that both implementations share. */
    env,
    go: { ...go, publicOrigin: `http://127.0.0.1:${publicPort}` },
    main,
    stop: async () => {
      await go.stop();
      await main.close();
      await database.close();
    },
  };
};

export type Services = Awaited<ReturnType<typeof startServices>>;
